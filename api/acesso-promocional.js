// Login com código promocional: quando alguém digita, na tela de login, um
// e-mail sem conta + uma senha que é um código promocional válido (com vaga),
// esta rota cria a conta já confirmada (igual ao webhook da ApplyFy) e libera
// o acesso. O front chama isto ANTES de tentar o signInWithPassword normal.
//
//   POST /api/acesso-promocional  { email, codigo }

import { chaveSecreta, urlDoProjeto } from "./_lib/chavesSupabase.js";

function responder(res, status, corpo) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(corpo));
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
  return { ok: r.ok, status: r.status, dados };
}

async function rpc(funcao, args) {
  const chave = chaveSecreta();
  const r = await fetch(`${urlDoProjeto()}/rest/v1/rpc/${funcao}`, {
    method: "POST",
    headers: { apikey: chave, Authorization: `Bearer ${chave}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const texto = await r.text();
  return { ok: r.ok, dados: texto ? JSON.parse(texto) : null };
}

export default async function handler(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });

  const email = String(req.body?.email || "").trim().toLowerCase();
  const codigo = String(req.body?.codigo || "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !codigo) {
    return responder(res, 400, { ok: false, erro: "E-mail ou código inválido." });
  }

  const existente = await authAdmin(`users?email=${encodeURIComponent(email)}`);
  const lista = Array.isArray(existente.dados?.users) ? existente.dados.users : [];
  if (lista.some((u) => (u.email || "").toLowerCase() === email)) {
    return responder(res, 400, { ok: false, erro: "Este e-mail já tem conta." });
  }

  const criado = await authAdmin("users", {
    method: "POST",
    body: JSON.stringify({ email, password: codigo, email_confirm: true }),
  });
  if (!criado.ok) {
    const msg = criado.dados?.msg || criado.dados?.message || criado.dados?.error_description;
    return responder(res, 502, { ok: false, erro: msg ? `Não foi possível criar o login: ${msg}` : "Não foi possível criar o login." });
  }

  const ativ = await rpc("ativar_codigo_promocional_para", { p_codigo: codigo, p_user_id: criado.dados.id });
  if (!ativ.ok || !ativ.dados?.ok) {
    await authAdmin(`users/${criado.dados.id}`, { method: "DELETE" });
    return responder(res, 400, { ok: false, erro: ativ.dados?.erro || "código inválido ou esgotado" });
  }

  return responder(res, 200, { ok: true });
}
