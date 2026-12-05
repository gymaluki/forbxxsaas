// POST /api/ml/etiqueta  { order_id }  (painel: fornecedor ou dono)
//
// Devolve o PDF da etiqueta de envio do Mercado Livre de um pedido. Quem
// imprime é o fornecedor, mas quem tem acesso ao envio no Mercado Livre é a
// conta do vendedor: por isso a etiqueta sai pelo servidor, com o token do
// vendedor dono do pedido, e só para quem é fornecedor ou dono no Forboox.
//
// Aproveita para guardar o código de rastreio do envio no pedido, para o
// fornecedor não ter que digitar ao marcar como despachado.

import { db, umaLinha, usuarioLogado, responder, ml, ML_API } from "../base.js";
import { tokenDaConta } from "../token.js";

const semAcento = (v) => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const nomeDe = (v) => (v && typeof v === "object" ? v.name || v.id : v) || "";

/**
 * { origem, fornecedor } quando a cidade de origem do envio não é a do
 * fornecedor e o pedido está sob a regra; null quando passa. Endereço do
 * fornecedor pela metade (sem cidade ou CEP) não trava nada.
 */
export function remetenteErrado(envio, cfg, pedido) {
  if (!envio || !cfg?.cidade || !cfg?.cep) return null;
  const end = envio.sender_address || envio.origin?.shipping_address || {};
  const cidade = nomeDe(end.city);
  const estado = nomeDe(end.state);
  if (!cidade || semAcento(cidade) === semAcento(cfg.cidade)) return null;
  if (pedido.remetente_liberado_em) return null;
  if (cfg.trava_remetente_desde && pedido.created_at && new Date(pedido.created_at) < new Date(cfg.trava_remetente_desde)) return null;
  return {
    origem: [cidade, String(estado).replace(/^BR-/, "")].filter(Boolean).join("/"),
    fornecedor: [cfg.cidade, cfg.estado].filter(Boolean).join("/"),
  };
}

/** Só fornecedor ou admin imprime. Devolve o perfil ou null. */
export async function podeImprimir(usuario) {
  const perfil = await umaLinha(`profiles?id=eq.${usuario.id}&select=role`);
  return perfil && ["supplier", "admin"].includes(perfil.role) ? perfil : null;
}

/**
 * A etiqueta de um pedido: { ok:true, pdf } ou { ok:false, status, erro }.
 * A etiqueta avulsa e o lote passam pelas mesmas travas (como na FORNEXA, onde o
 * lote chama a função da etiqueta): regra nova vale nos dois no mesmo instante.
 */
export async function gerarEtiqueta(orderId) {
  const falha = (status, erro) => ({ ok: false, status, erro });
  const pedido = await umaLinha(`orders?id=eq.${orderId}&select=id,user_id,created_at,account_id,marketplace,external_shipment_id,tracking_code,status,ml_order_status,ml_logistic_type,recebimento_confirmado_em,remetente_barrado_em,remetente_liberado_em`);
  if (!pedido) return falha(404, "Pedido não encontrado.");
  if (pedido.marketplace !== "mercado_livre" || !pedido.external_shipment_id || !pedido.account_id) {
    return falha(422, "Este pedido não tem envio do Mercado Livre.");
  }
  if (pedido.status === "cancelado" || pedido.ml_order_status === "cancelled") return falha(422, "Pedido cancelado: não imprima a etiqueta.");
  // Quando o fornecedor exige pagamento antes de despachar, a etiqueta só sai
  // depois de ele confirmar que o dinheiro caiu (igual à FORNEXA).
  const cfg = await umaLinha("fornecedor_config?id=eq.1&select=exige_pagamento_antecipado,transportadora_nome,cidade,estado,cep,trava_remetente_desde");
  if (cfg?.exige_pagamento_antecipado && !pedido.recebimento_confirmado_em) {
    return falha(409, "Etiqueta libera após o pagamento: confirme o recebimento primeiro.");
  }

  // Flex pela transportadora do fornecedor: só com o cadastro do vendedor
  // conferido e aprovado pelo fornecedor (a transportadora recusa o pacote).
  const transportadora = (cfg?.transportadora_nome || "").trim();
  if (pedido.ml_logistic_type === "self_service" && transportadora) {
    const cad = await umaLinha(`cadastros_na_transportadora?user_id=eq.${pedido.user_id}&select=aprovado_em,recusado_em`);
    if (!cad?.aprovado_em) {
      const porque = !cad
        ? "o vendedor ainda não informou o cadastro dele"
        : cad.recusado_em
          ? "você não encontrou o cadastro do vendedor"
          : "falta você conferir o cadastro que o vendedor informou";
      return falha(409, `Flex pela ${transportadora}: ${porque}. A etiqueta sai depois que o cadastro dele for aprovado (Portal → Flex).`);
    }
  }

  const t = await tokenDaConta(pedido.account_id);
  if (!t.ok) return falha(422, "A conta do Mercado Livre do vendedor está desconectada. Peça para ele reconectar.");

  // O envio: rastreio e endereço de origem (se a leitura falhar, nada trava).
  const envio = await ml(`/shipments/${pedido.external_shipment_id}`, t.token, { headers: { "x-format-new": "true" } });
  const rastreio = envio.ok ? envio.dados?.tracking_number : null;
  if (rastreio && !pedido.tracking_code) {
    await db(`orders?id=eq.${orderId}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ tracking_code: String(rastreio) }),
    }).catch(() => {});
  }

  // Trava de remetente: a devolução volta para o endereço que está na etiqueta.
  const trava = remetenteErrado(envio.ok ? envio.dados : null, cfg, pedido);
  if (trava) {
    if (!pedido.remetente_barrado_em) {
      await db(`orders?id=eq.${orderId}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ remetente_barrado_em: new Date().toISOString(), remetente_origem: trava.origem }),
      }).catch(() => {});
    }
    return falha(
      409,
      `Este envio sairia com ${trava.origem} como remetente, e não ${trava.fornecedor}. ` +
        "A devolução voltaria para lá. A etiqueta fica barrada até o vendedor corrigir o endereço de origem " +
        "na conta dele do Mercado Livre (Meu perfil → Endereços) — ou até você liberar este pedido no Portal."
    );
  }

  const resposta = await fetch(
    `${ML_API}/shipment_labels?shipment_ids=${encodeURIComponent(pedido.external_shipment_id)}&response_type=pdf`,
    { headers: { Authorization: `Bearer ${t.token}` } }
  );
  if (!resposta.ok) {
    const corpo = await resposta.json().catch(() => ({}));
    const msg = JSON.stringify(corpo);
    if (/invoice|nota|dce/i.test(msg)) return falha(409, "Falta a Declaração de Conteúdo (DC-e) deste envio.");
    if (/buffer/i.test(msg)) return falha(409, "O Mercado Livre está segurando este envio; a etiqueta libera na data que ele marcou.");
    if (/not_ready|ready_to_print|pending|handling|not_printable/i.test(msg)) {
      return falha(409, "O Mercado Livre ainda não liberou a etiqueta deste pedido. Tente em alguns minutos.");
    }
    if (/shipped|delivered|printed/i.test(msg)) return falha(409, "Este envio já saiu: o Mercado Livre não gera mais a etiqueta.");
    return falha(502, "O Mercado Livre não devolveu a etiqueta.");
  }
  return { ok: true, pdf: Buffer.from(await resposta.arrayBuffer()) };
}

export default async function handler(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  const usuario = await usuarioLogado(req);
  if (!usuario) return responder(res, 401, { erro: "Entre no painel de novo." });
  if (!(await podeImprimir(usuario))) return responder(res, 403, { erro: "Só o fornecedor imprime etiquetas." });

  const orderId = Number(req.body?.order_id);
  if (!Number.isInteger(orderId) || orderId <= 0) return responder(res, 400, { erro: "Pedido inválido." });

  const r = await gerarEtiqueta(orderId);
  if (!r.ok) return responder(res, r.status, { erro: r.erro });
  res.status(200);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="etiqueta-pedido-${orderId}.pdf"`);
  res.end(r.pdf);
}
