// POST /api/ml/envios  (fornecedor ou admin)
//
// Pergunta ao Mercado Livre em que pé estão os envios ainda não despachados e
// guarda em cada pedido. Porte do supplier-atualizar-envios da FORNEXA.
//
// POR QUE
// O pedido dizia "pronto" e a recusa só aparecia depois do clique em Etiqueta:
// DC-e faltando, ML segurando o envio até uma data (buffered). Com o substatus
// guardado, a lista mostra o selo certo antes do clique — e quando o ML está
// segurando, até que horas.
//
// Limites (uma chamada ao ML por pedido; não há consulta em lista): só pedidos
// que ainda não saíram, só os não consultados nos últimos 10 minutos, e no
// máximo 30 por vez. O token é o do vendedor dono de cada pedido.

import { db, umaLinha, usuarioLogado, responder, ml } from "../base.js";
import { tokenDaConta } from "../token.js";

const TETO = 30;
const MINUTOS = 10;

export default async function handler(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  const usuario = await usuarioLogado(req);
  if (!usuario) return responder(res, 401, { erro: "Entre no painel de novo." });
  const perfil = await umaLinha(`profiles?id=eq.${usuario.id}&select=role`);
  if (!perfil || !["supplier", "admin"].includes(perfil.role)) return responder(res, 403, { erro: "Só o fornecedor consulta os envios." });

  const limite = new Date(Date.now() - MINUTOS * 60000).toISOString();
  const pedidos = (await db(
    `orders?marketplace=eq.mercado_livre&external_shipment_id=not.is.null&account_id=not.is.null&status=in.(novo,em_separacao,despachado)` +
      `&or=${encodeURIComponent(`(ml_visto_em.is.null,ml_visto_em.lt."${limite}")`)}&select=id,account_id,external_shipment_id,tracking_code,status&order=created_at.desc&limit=${TETO}`
  )) || [];

  const tokens = new Map();
  const tokenDe = async (id) => {
    if (!tokens.has(id)) { const t = await tokenDaConta(id); tokens.set(id, t.ok ? t.token : null); }
    return tokens.get(id);
  };

  let conferidos = 0;
  for (const p of pedidos) {
    const token = await tokenDe(p.account_id);
    if (!token) continue;
    try {
      const r = await ml(`/shipments/${encodeURIComponent(p.external_shipment_id)}`, token);
      if (!r.ok) continue;
      const e = r.dados || {};
      // A data em que o ML solta um envio represado vem em shipping_option.buffering.
      const buffering = e.shipping_option?.buffering ?? e.buffering;
      const campos = {
        ml_substatus: e.status === "cancelled" ? "cancelled" : e.substatus ? String(e.substatus) : e.status ? String(e.status) : null,
        ml_visto_em: new Date().toISOString(),
        ml_liberacao_em: typeof buffering?.date === "string" ? buffering.date : null,
      };
      if (!p.tracking_code && e.tracking_number) campos.tracking_code = String(e.tracking_number);
      if (e.logistic_type) campos.ml_logistic_type = String(e.logistic_type);
      // Entregue pelo Mercado Livre: o pedido vai para o Histórico sozinho.
      const entregue = e.status === "delivered" && p.status === "despachado";
      if (entregue) campos.status = "entregue";
      await db(`orders?id=eq.${p.id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(campos) });
      if (entregue) {
        await db("order_events", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ order_id: p.id, type: "entregue", payload: { origem: "mercado_livre" } }) });
      }
      conferidos++;
    } catch {
      // Um envio que falha não deixa os outros desatualizados.
    }
  }
  return responder(res, 200, { ok: true, conferidos });
}
