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
//   POST /api/admin/bump-compradores  (admin) quem comprou bump, telefones e suporte
//   POST /api/admin/acesso-extra      { email, tipo:"anual"|"mensal" } quem comprou o
//                                      "+1 acesso anual/mensal extra" libera 1 ano ou
//                                      30 dias para outro e-mail (senha padrão 12345678
//                                      se a conta for nova). 1 por compra.

import { db, umaLinha, usuarioLogado, responder, registrar } from "../ml/base.js";
import { chaveSecreta, urlDoProjeto } from "../chavesSupabase.js";

const SUPORTE = /suporte exclusivo/i;
const EXTRAS = {
  anual: { re: /acesso anual extra/i, dias: 365, plano: "anual" },
  mensal: { re: /acesso mensal extra/i, dias: 30, plano: "mensal" },
};
const EXTRA = /extra/i;
const ANUAL = /forboox.*anual/i; // só o produto do Forboox (a mesma ApplyFy vende a Site IA)
const MENSAL = /forboox.*mensal/i;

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

async function extrasUsados(userId, tipo) {
  const l = (await db(`webhook_events?marketplace=eq.forboox&topic=eq.ACESSO_EXTRA&external_user_id=eq.${userId}&select=payload,received_at&order=received_at.asc`)) || [];
  return l.filter((x) => (x.payload?.tipo || "anual") === tipo);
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
    anual: itens.some((i) => ANUAL.test(i.nome) && !EXTRA.test(i.nome)),
    mensal: itens.some((i) => MENSAL.test(i.nome) && !EXTRA.test(i.nome)),
    extra: { comprados: itens.filter((i) => EXTRAS.anual.re.test(i.nome)).length, usados: (await extrasUsados(u.id, "anual")).map((x) => x.payload?.email) },
    extraMensal: { comprados: itens.filter((i) => EXTRAS.mensal.re.test(i.nome)).length, usados: (await extrasUsados(u.id, "mensal")).map((x) => x.payload?.email) },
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

// (admin) Quem comprou order bump: compras pagas na ApplyFy com algum bump do Forboox,
// com nome, e-mail e telefone da compra, o WhatsApp que a pessoa mandou no Suporte
// Exclusivo (se mandou) e os acessos extras que ela já liberou.
const BUMP_FORBOOX = /lista dos produtos mais vendidos|suporte exclusivo|grupo dos que mais faturam com o fornecedor|acesso (anual|mensal) extra/i;
export async function bumpCompradores(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  if (!(await soAdmin(req, res))) return;
  const compras = (await db("webhook_events?marketplace=eq.applyfy&topic=eq.TRANSACTION_PAID&select=received_at,payload->client,payload->orderItems&order=received_at.desc&limit=1000")) || [];
  const forboox = (await db("webhook_events?marketplace=eq.forboox&topic=in.(SUPORTE_PEDIDO,ACESSO_EXTRA)&select=id,topic,payload,received_at,processed_at&order=received_at.desc&limit=1000")) || [];
  const lista = [];
  for (const c of compras) {
    const itens = (Array.isArray(c.orderItems) ? c.orderItems : []).map((i) => String(i?.product?.name || "").trim());
    const bumps = itens.filter((n) => BUMP_FORBOOX.test(n));
    if (!bumps.length) continue;
    const email = String(c.client?.email || "").toLowerCase();
    const sup = forboox.find((f) => f.topic === "SUPORTE_PEDIDO" && String(f.payload?.email || "").toLowerCase() === email);
    const extras = forboox.filter((f) => f.topic === "ACESSO_EXTRA" && String(f.payload?.por || "").toLowerCase() === email).map((f) => ({ email: f.payload?.email, tipo: f.payload?.tipo, em: f.received_at }));
    lista.push({
      em: c.received_at, nome: c.client?.name || "", email, telefone: String(c.client?.phone || "").replace(/\D/g, ""),
      bumps, plano: itens.filter((n) => !BUMP_FORBOOX.test(n)),
      suporte: sup ? { id: sup.id, telefone: sup.payload?.telefone || "", em: sup.received_at, atendido: !!sup.processed_at } : null,
      extras,
    });
  }
  return responder(res, 200, { ok: true, compradores: lista });
}

async function authAdmin(caminho, opcoes = {}) {
  const chave = chaveSecreta();
  const r = await fetch(`${urlDoProjeto()}/auth/v1/admin/${caminho}`, {
    ...opcoes,
    headers: { apikey: chave, Authorization: `Bearer ${chave}`, "Content-Type": "application/json", ...opcoes.headers },
  });
  const texto = await r.text();
  let dados = null;
  try { dados = texto ? JSON.parse(texto) : null; } catch { dados = null; }
  return { ok: r.ok, dados };
}

export async function acessoExtra(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  const u = await usuarioLogado(req);
  if (!u?.email) return responder(res, 401, { erro: "Entre no painel de novo." });
  const email = String(req.body?.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return responder(res, 400, { erro: "Digite um e-mail válido." });
  if (email === String(u.email).toLowerCase()) return responder(res, 400, { erro: "O acesso extra é para outra pessoa, use outro e-mail." });
  const tipo = req.body?.tipo === "mensal" ? "mensal" : "anual";
  const cfg = EXTRAS[tipo];
  const qtd = (await comprados(u.email)).filter((i) => cfg.re.test(i.nome)).length;
  const usados = await extrasUsados(u.id, tipo);
  if (usados.length >= qtd) return responder(res, 403, { erro: qtd ? "Você já usou o seu acesso extra." : "Esse bônus ainda não foi comprado nesta conta." });

  const busca = await authAdmin(`users?email=${encodeURIComponent(email)}`);
  const lista = Array.isArray(busca.dados?.users) ? busca.dados.users : [];
  let alvo = lista.find((x) => (x.email || "").toLowerCase() === email) || null;
  let criado = false;
  if (!alvo) {
    const r = await authAdmin("users", { method: "POST", body: JSON.stringify({ email, password: "12345678", email_confirm: true }) });
    if (!r.ok) return responder(res, 502, { erro: "Não foi possível criar o acesso. Tente de novo." });
    alvo = r.dados; criado = true;
  }
  const atual = await umaLinha(`profiles?id=eq.${alvo.id}&select=acesso_expira_em`);
  const exp = atual?.acesso_expira_em ? new Date(atual.acesso_expira_em) : null;
  const base = exp && exp > new Date() ? exp : new Date();
  const ate = new Date(base.getTime() + cfg.dias * 864e5).toISOString();
  await db(`profiles?id=eq.${alvo.id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ plano: cfg.plano, acesso_expira_em: ate }) });
  await db("webhook_events", {
    method: "POST", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ marketplace: "forboox", topic: "ACESSO_EXTRA", resource: "order-bump", external_user_id: u.id, idempotency_key: `extra:${tipo}:${u.id}:${usados.length + 1}`, payload: { tipo, email, por: u.email, criado, ate } }),
  });
  await registrar("order-bump", "Acesso extra liberado", { tipo, por: u.email, email, criado });
  return responder(res, 200, { ok: true, email, criado, ate });
}
