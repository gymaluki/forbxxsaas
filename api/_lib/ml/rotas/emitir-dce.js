// POST /api/ml/emitir-dce  { order_id }  (painel: vendedor dono do pedido, ou admin)
//
// Botão "Emitir DC-e" do pedido, para quando a emissão automática estava
// desligada ou falhou. Porte do ml-dce da FORNEXA (acao "emitir"). É documento
// fiscal no nome do vendedor, então só ele (ou o admin, dando suporte) emite.

import { umaLinha, usuarioLogado, responder, registrar } from "../base.js";
import { tokenDaConta } from "../token.js";
import { chamarEmissao, marcarEmitida } from "../dce.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  const usuario = await usuarioLogado(req);
  if (!usuario) return responder(res, 401, { erro: "Entre no painel de novo." });

  const orderId = Number(req.body?.order_id);
  if (!Number.isInteger(orderId) || orderId <= 0) return responder(res, 400, { erro: "Pedido inválido." });

  const pedido = await umaLinha(`orders?id=eq.${orderId}&select=id,user_id,account_id,marketplace,external_order_id,status,dce_emitida_em`);
  if (!pedido || pedido.marketplace !== "mercado_livre") return responder(res, 404, { erro: "Pedido do Mercado Livre não encontrado." });
  if (pedido.user_id !== usuario.id) {
    const perfil = await umaLinha(`profiles?id=eq.${usuario.id}&select=role`);
    if (perfil?.role !== "admin") return responder(res, 403, { erro: "Este pedido não é seu." });
  }
  if (pedido.dce_emitida_em) return responder(res, 409, { erro: "A DC-e deste pedido já foi emitida." });
  if (pedido.status === "cancelado") return responder(res, 409, { erro: "Pedido cancelado não precisa de DC-e." });

  const t = await tokenDaConta(pedido.account_id);
  if (!t.ok) return responder(res, 409, { erro: "Sua conexão com o Mercado Livre caiu. Conecte de novo em Integrações." });

  const venda = String(pedido.external_order_id).split("-")[0];
  const r = await chamarEmissao(t.token, venda);
  // É documento fiscal: fica registrado quem mandou emitir e quando.
  await registrar("ml-dce", `Emissão manual de DC-e respondeu ${r.status}`, { venda, pedido: orderId, por: usuario.id, resposta: r.corpo });
  if (!r.ok) {
    let msg = "";
    try { msg = JSON.parse(r.corpo)?.message || ""; } catch {}
    return responder(res, 409, {
      erro: "O Mercado Livre não emitiu a DC-e." + (msg ? ` Ele disse: ${String(msg).slice(0, 200)}` : "") +
        " Se a sua conta é empresa contribuinte de ICMS, o envio vai com nota fiscal (NF-e), não DC-e.",
    });
  }
  await marcarEmitida(venda, false);
  return responder(res, 200, { ok: true });
}
