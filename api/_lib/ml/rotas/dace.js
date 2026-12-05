// POST /api/ml/dace  { order_id }  (painel: fornecedor ou dono)
//
// PDF do DACE (versão impressa da Declaração de Conteúdo eletrônica) do
// pedido. Pelos Correios ele vai dobrado num saquinho do lado de fora da caixa,
// junto da etiqueta. Baseado no supplier-order-dace da FORNEXA.
//
// Só CONSULTA e baixa: emitir DC-e é ato fiscal em nome do vendedor, e quem
// emite é ele (no Mercado Livre). O caminho tem dois passos porque o número do
// documento não é previsível:
//   GET /mlb/order/{id}/dce/info                  acha o documento do tipo DCE
//   GET /mlb/order/{id}/dce/info/{key}?doctype=pdf   baixa

import { umaLinha, usuarioLogado, responder, registrar, ML_API } from "../base.js";
import { tokenDaConta } from "../token.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  const usuario = await usuarioLogado(req);
  if (!usuario) return responder(res, 401, { erro: "Entre no painel de novo." });

  const perfil = await umaLinha(`profiles?id=eq.${usuario.id}&select=role`);
  if (!perfil || !["supplier", "admin"].includes(perfil.role)) {
    return responder(res, 403, { erro: "Só o fornecedor baixa o DACE." });
  }

  const orderId = Number(req.body?.order_id);
  if (!Number.isInteger(orderId) || orderId <= 0) return responder(res, 400, { erro: "Pedido inválido." });

  const pedido = await umaLinha(`orders?id=eq.${orderId}&select=id,account_id,marketplace,external_order_id,status,recebimento_confirmado_em`);
  if (!pedido || pedido.marketplace !== "mercado_livre" || !pedido.account_id) {
    return responder(res, 404, { erro: "Pedido do Mercado Livre não encontrado." });
  }
  const cfg = await umaLinha("fornecedor_config?id=eq.1&select=exige_pagamento_antecipado");
  if (cfg?.exige_pagamento_antecipado && !pedido.recebimento_confirmado_em) {
    return responder(res, 409, { erro: "O DACE libera após o pagamento: confirme o recebimento primeiro." });
  }

  const t = await tokenDaConta(pedido.account_id);
  if (!t.ok) return responder(res, 409, { erro: "A conexão do vendedor com o Mercado Livre caiu. Peça para ele reconectar." });

  // Pedido com vários itens vira "<pedido>-<n>" no Forboox; o Mercado Livre só conhece o número do pedido.
  const mlOrderId = String(pedido.external_order_id).split("-")[0];
  const base = `${ML_API}/mlb/order/${encodeURIComponent(mlOrderId)}/dce/info`;

  const info = await fetch(base, { headers: { Authorization: `Bearer ${t.token}` } });
  if (!info.ok) {
    return responder(res, 409, { erro: "A Declaração de Conteúdo ainda não foi emitida para este pedido. Avise o vendedor: sem ela não há DACE nem etiqueta." });
  }
  const documentos = (await info.json().catch(() => ({})))?.documents || [];
  // Entre os documentos vem também o CT-e, que é do transporte e não vai na caixa.
  const dce = documentos.find((d) => String(d?.document_type || "").toUpperCase() === "DCE");
  if (!dce?.dce_key) return responder(res, 409, { erro: "Este pedido ainda não tem Declaração de Conteúdo emitida." });
  if (String(dce.status || "").toLowerCase() !== "authorized") {
    return responder(res, 409, { erro: "A Declaração de Conteúdo ainda está sendo autorizada. Tente de novo em alguns minutos." });
  }

  const pdf = await fetch(`${base}/${encodeURIComponent(dce.dce_key)}?doctype=pdf`, { headers: { Authorization: `Bearer ${t.token}` } });
  if (!pdf.ok) {
    await registrar("ml-dace", `Mercado Livre recusou o DACE (${pdf.status})`, { pedido: orderId, resposta: (await pdf.text()).slice(0, 1000) });
    return responder(res, 502, { erro: "O Mercado Livre não devolveu o DACE." });
  }

  res.status(200);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="dace-pedido-${orderId}.pdf"`);
  res.end(Buffer.from(await pdf.arrayBuffer()));
}
