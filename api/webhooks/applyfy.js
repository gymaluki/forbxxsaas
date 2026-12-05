// Webhook da ApplyFy: quando alguém compra na landing page, cria (ou renova)
// o acesso do comprador ao painel.
//
//   POST /api/webhooks/applyfy
//
// ATENÇÃO: ajuste os nomes "email", "plano"/"plan" e "id"/"transaction_id"/
// "order_id" abaixo para os campos que a ApplyFy REALMENTE manda no payload
// — não tenho a documentação dela pra confirmar os nomes exatos, isso é um
// esqueleto a validar com um envio de teste.

import { db, responder, registrar } from "../_lib/ml/base.js";
import { chaveSecreta, urlDoProjeto } from "../_lib/chavesSupabase.js";

const SENHA_PADRAO = "12345678";
const DIAS = { mensal: 30, anual: 365 };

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
  // TEMPORÁRIO: só pra descobrir o formato real do envio da ApplyFy. Remover depois.
  console.log("[applyfy] método:", req.method, "query:", JSON.stringify(req.query), "corpo:", JSON.stringify(req.body));

  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });

  const segredoRecebido = req.headers["x-webhook-secret"] || req.query?.secret || req.query?.token;
  if (!process.env.APPLYFY_WEBHOOK_SECRET || segredoRecebido !== process.env.APPLYFY_WEBHOOK_SECRET) {
    console.log("[applyfy] segredo recebido não bateu:", segredoRecebido);
    return responder(res, 401, { erro: "Assinatura inválida." });
  }

  const corpo = req.body || {};
  const email = String(corpo.email || "").trim().toLowerCase();
  const planoRecebido = String(corpo.plano || corpo.plan || "mensal").toLowerCase();
  const plano = planoRecebido.includes("anual") || planoRecebido.includes("annual") ? "anual" : "mensal";
  const idEvento = String(corpo.id || corpo.transaction_id || corpo.order_id || "");

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return responder(res, 400, { erro: "E-mail inválido no payload." });
  if (!idEvento) return responder(res, 400, { erro: "Faltou o id do evento no payload (pra evitar duplicar)." });

  const jaProcessado = await db(`webhook_events?marketplace=eq.applyfy&idempotency_key=eq.${idEvento}&select=id`);
  if (Array.isArray(jaProcessado) && jaProcessado.length) {
    return responder(res, 200, { ok: true, repetido: true });
  }
  await db("webhook_events", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ marketplace: "applyfy", topic: "compra", external_user_id: email, idempotency_key: idEvento, payload: corpo }),
  });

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
  const dias = DIAS[plano];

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
