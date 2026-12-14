// Order bumps comprados: lê as compras pagas que a ApplyFy mandou pelo webhook
// (webhook_events) e devolve o que o e-mail do usuário logado já comprou. O painel
// usa isso para liberar ou mostrar "comprar" em cada bump.
//
//   POST /api/admin/meus-bumps        -> { ok, produtos:[ids], nomes:[nomes], suporte }
//   POST /api/admin/suporte-pedido    { telefone }  quem comprou o Suporte Exclusivo
//                                      manda o WhatsApp; fica em webhook_events
//                                      (topic SUPORTE_PEDIDO) para o admin ver
//   POST /api/admin/suportes          (admin) lista os pedidos de suporte
//   POST /api/admin/suporte-atendido  (admin) { id } marca como atendido

import { db, umaLinha, usuarioLogado, responder } from "../ml/base.js";

const SUPORTE = /suporte exclusivo/i;

async function comprados(email) {
  const e = encodeURIComponent(String(email).toLowerCase());
  const linhas = (await db(
    `webhook_events?marketplace=eq.applyfy&topic=eq.TRANSACTION_PAID&payload->client->>email=ilike.${e}&select=payload->orderItems&limit=50`
  )) || [];
  const itens = [];
  for (const l of linhas) for (const it of (Array.isArray(l.orderItems) ? l.orderItems : [])) {
    if (it?.product) itens.push({ id: String(it.product.id || ""), nome: String(it.product.name || "") });
  }
  return itens;
}

async function ultimoPedido(userId) {
  return umaLinha(`webhook_events?marketplace=eq.forboox&topic=eq.SUPORTE_PEDIDO&external_user_id=eq.${userId}&select=id,payload,received_at,processed_at&order=received_at.desc&limit=1`);
}

export async function meusBumps(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  const u = await usuarioLogado(req);
  if (!u?.email) return responder(res, 401, { erro: "Entre no painel de novo." });
  const itens = await comprados(u.email);
  const p = await ultimoPedido(u.id);
  return responder(res, 200, {
    ok: true,
    produtos: [...new Set(itens.map((i) => i.id))],
    nomes: [...new Set(itens.map((i) => i.nome))],
    suporte: p ? { telefone: p.payload?.telefone || "", enviado_em: p.received_at, atendido: !!p.processed_at } : null,
  });
}

export async function suportePedido(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  const u = await usuarioLogado(req);
  if (!u?.email) return responder(res, 401, { erro: "Entre no painel de novo." });
  const tel = String(req.body?.telefone || "").replace(/\D/g, "");
  if (tel.length < 10 || tel.length > 13) return responder(res, 400, { erro: "Digite o WhatsApp com DDD, só números." });
  const itens = await comprados(u.email);
  if (!itens.some((i) => SUPORTE.test(i.nome))) return responder(res, 403, { erro: "Esse bônus ainda não foi comprado nesta conta." });
  const perfil = await umaLinha(`profiles?id=eq.${u.id}&select=nome`);
  await db("webhook_events", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({
      marketplace: "forboox", topic: "SUPORTE_PEDIDO", resource: "order-bump",
      external_user_id: u.id, idempotency_key: `suporte:${u.id}:${Date.now()}`,
      payload: { email: u.email, nome: perfil?.nome || "", telefone: tel },
    }),
  });
  return responder(res, 200, { ok: true });
}

async function soAdmin(req, res) {
  const u = await usuarioLogado(req);
  if (!u) { responder(res, 401, { erro: "Entre no painel de novo." }); return null; }
  const p = await umaLinha(`profiles?id=eq.${u.id}&select=role`);
  if (p?.role !== "admin") { responder(res, 403, { erro: "Só o administrador." }); return null; }
  return u;
}

export async function suportes(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  if (!(await soAdmin(req, res))) return;
  const l = (await db("webhook_events?marketplace=eq.forboox&topic=eq.SUPORTE_PEDIDO&select=id,payload,received_at,processed_at&order=received_at.desc&limit=200")) || [];
  return responder(res, 200, { ok: true, pedidos: l.map((x) => ({ id: x.id, ...x.payload, enviado_em: x.received_at, atendido: !!x.processed_at })) });
}

export async function suporteAtendido(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  if (!(await soAdmin(req, res))) return;
  const id = Number(req.body?.id);
  if (!id) return responder(res, 400, { erro: "Pedido inválido." });
  await db(`webhook_events?id=eq.${id}&topic=eq.SUPORTE_PEDIDO`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ processed_at: new Date().toISOString() }) });
  return responder(res, 200, { ok: true });
}
