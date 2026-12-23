// Webhook da ApplyFy: quando alguém compra na landing page, cria (ou renova)
// o acesso do comprador ao painel.
//
//   POST /api/webhooks/applyfy?token=<APPLYFY_WEBHOOK_SECRET>
//
// Formato confirmado com um evento de teste real da ApplyFy em 05/12/2026:
// { event: "TRANSACTION_PAID", client: { email }, transaction: { id, status },
//   orderItems: [{ product: { name } }] }
// O plano sai do nome do produto: em venda real "subscription" vem null.
// Só processa o evento TRANSACTION_PAID; os outros (chargeback, reembolso
// etc., que também chegam nessa mesma URL) são só confirmados, sem ação.
//
// Essa mesma URL recebe o webhook de qualquer conta ApplyFy que venda acesso
// a este painel (ex.: a loja própria em forboox.com.br e a de um parceiro em
// outro domínio), desde que configurada com o mesmo APPLYFY_WEBHOOK_SECRET.

import { db, responder, registrar } from "../_lib/ml/base.js";
import { chaveSecreta, urlDoProjeto } from "../_lib/chavesSupabase.js";

const SENHA_PADRAO = "12345678";

async function authAdmin(caminho, opcoes = {}) {
  const chave = chaveSecreta();
  const r = await fetch(`${urlDoProjeto()}/auth/v1/admin/${caminho}`, {
    ...opcoes,
    headers: { apikey: chave, Authorization: `Bearer ${chave}`, "Content-Type": "application/json", ...opcoes.headers },
  });
  const texto = await r.text();
  let dados = null;
  try { dados = texto ? JSON.parse(texto) : null; } catch { dados = null; }
  return { ok: r.ok, status: r.status, dados };
}

async function buscarUsuarioPorEmail(email) {
  const r = await authAdmin(`users?email=${encodeURIComponent(email)}`);
  const lista = Array.isArray(r.dados?.users) ? r.dados.users : Array.isArray(r.dados) ? r.dados : [];
  return lista.find((u) => (u.email || "").toLowerCase() === email.toLowerCase()) || null;
}

export default async function handler(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });

  const segredoRecebido = req.headers["x-webhook-secret"] || req.query?.secret || req.query?.token;
  if (!process.env.APPLYFY_WEBHOOK_SECRET || segredoRecebido !== process.env.APPLYFY_WEBHOOK_SECRET) {
    return responder(res, 401, { erro: "Assinatura inválida." });
  }

  const corpo = req.body || {};
  const idEvento = String(corpo.transaction?.id || corpo.orderId || "");
  if (!idEvento) return responder(res, 400, { erro: "Faltou o id da transação no payload (pra evitar duplicar)." });

  // Os eventos de uma mesma venda (criada, paga, reembolsada) têm o mesmo id de
  // transação. O pagamento usa o id puro; os outros levam o nome do evento, para
  // um não fazer o outro ser descartado como repetido.
  const chave = corpo.event === "TRANSACTION_PAID" ? idEvento : `${corpo.event}:${idEvento}`;
  const jaProcessado = await db(`webhook_events?marketplace=eq.applyfy&idempotency_key=eq.${encodeURIComponent(chave)}&select=id`);
  if (Array.isArray(jaProcessado) && jaProcessado.length) {
    return responder(res, 200, { ok: true, repetido: true });
  }
  await db("webhook_events", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ marketplace: "applyfy", topic: corpo.event || null, external_user_id: corpo.client?.email || null, idempotency_key: chave, payload: corpo }),
  });

  // Só concede/renova acesso em pagamento confirmado; os outros eventos
  // (chargeback, reembolso...) só ficam registrados em webhook_events acima.
  if (corpo.event !== "TRANSACTION_PAID") {
    return responder(res, 200, { ok: true, ignorado: true });
  }

  // A mesma conta ApplyFy vende Site IA, order bumps etc.; só os planos do Forboox dão acesso aqui.
  const planos = (Array.isArray(corpo.orderItems) ? corpo.orderItems : [])
    .map((i) => String(i?.product?.name || ""))
    .filter((nome) => /forboox/i.test(nome) && !/extra/i.test(nome));
  if (!planos.length) return responder(res, 200, { ok: true, ignorado: true });

  const email = String(corpo.client?.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return responder(res, 400, { erro: "E-mail inválido no payload." });

  const anual = planos.some((nome) => /anual/i.test(nome));
  const plano = anual ? "anual" : "mensal";
  const dias = anual ? 365 : 30;

  let usuario = await buscarUsuarioPorEmail(email);
  let criado = false;
  if (!usuario) {
    const r = await authAdmin("users", {
      method: "POST",
      body: JSON.stringify({ email, password: SENHA_PADRAO, email_confirm: true }),
    });
    if (!r.ok) {
      await registrar("webhook-applyfy", "Falha ao criar login", { email, resposta: r.dados });
      return responder(res, 502, { erro: "Não foi possível criar o login." });
    }
    usuario = r.dados;
    criado = true;
  }

  const id = usuario.id;

  // Renovação soma a partir de hoje ou do vencimento atual, o que for maior
  // (quem renova antes de vencer não perde os dias que ainda tinha).
  const atual = await db(`profiles?id=eq.${id}&select=acesso_expira_em`);
  const expiraAtual = atual?.[0]?.acesso_expira_em ? new Date(atual[0].acesso_expira_em) : null;
  const base = expiraAtual && expiraAtual > new Date() ? expiraAtual : new Date();
  const novaData = new Date(base.getTime() + dias * 24 * 60 * 60 * 1000).toISOString();

  await db(`profiles?id=eq.${id}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ plano, acesso_expira_em: novaData }),
  });

  await registrar("webhook-applyfy", criado ? "Acesso criado" : "Acesso renovado", { email, plano, ate: novaData });
  return responder(res, 200, { ok: true, criado, acesso_expira_em: novaData });
}
