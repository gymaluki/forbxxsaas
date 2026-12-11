// O que todas as funções do Mercado Livre usam: falar com o Supabase como
// servidor, descobrir quem está logado, registrar o que aconteceu e responder.

import { chaveSecreta, urlDoProjeto } from "../chavesSupabase.js";

export const ML_API = "https://api.mercadolibre.com";

/** Chamada à API REST do Supabase com a chave de servidor (passa por cima das regras de acesso). */
export async function db(caminho, opcoes = {}) {
  const url = urlDoProjeto();
  const chave = chaveSecreta();
  if (!url || !chave) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY não configurados");
  const resposta = await fetch(`${url}/rest/v1/${caminho}`, {
    ...opcoes,
    headers: {
      apikey: chave,
      Authorization: `Bearer ${chave}`,
      "Content-Type": "application/json",
      ...opcoes.headers,
    },
  });
  const texto = await resposta.text();
  if (!resposta.ok) throw new Error(`Supabase ${resposta.status} em ${caminho.split("?")[0]}: ${texto.slice(0, 300)}`);
  return texto ? JSON.parse(texto) : null;
}

/** Primeira linha de uma consulta, ou null. */
export async function umaLinha(caminho) {
  const linhas = await db(caminho);
  return Array.isArray(linhas) && linhas.length ? linhas[0] : null;
}

export async function rpc(funcao, args) {
  return db(`rpc/${funcao}`, { method: "POST", body: JSON.stringify(args) });
}

/**
 * Quem está chamando. O painel manda o token da sessão do Supabase no
 * Authorization; o Supabase confirma se ele é válido e de quem é.
 */
export async function usuarioLogado(req) {
  const cabecalho = req.headers.authorization || "";
  const token = cabecalho.startsWith("Bearer ") ? cabecalho.slice(7) : "";
  if (!token) return null;
  const resposta = await fetch(`${urlDoProjeto()}/auth/v1/user`, {
    headers: { apikey: chaveSecreta(), Authorization: `Bearer ${token}` },
  });
  if (!resposta.ok) return null;
  const usuario = await resposta.json();
  return usuario?.id ? usuario : null;
}

/** Registra na tabela sync_runs. Nunca derruba quem chamou. */
export async function registrar(contexto, mensagem, detalhes = null) {
  try {
    await db("sync_runs", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ contexto, mensagem, detalhes }),
    });
  } catch {
    // sem registro é ruim, mas não é motivo para falhar
  }
}

export function responder(res, status, corpo) {
  res.status(status).setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(corpo));
}

/**
 * Só estes endereços servem de volta depois do Mercado Livre: os domínios do
 * Forboox, o endereço da Vercel e o FRONTEND_URL. Qualquer outro é ignorado,
 * para ninguém usar o retorno como ponte para outro site.
 */
export function origemPermitida(origem) {
  let u;
  try { u = new URL(String(origem || "")); } catch { return ""; }
  if (u.protocol !== "https:") return "";
  const h = u.hostname.toLowerCase();
  const extra = (() => { try { return new URL(process.env.FRONTEND_URL || "").hostname.toLowerCase(); } catch { return ""; } })();
  const ok =
    h === "forboox.com" || h.endsWith(".forboox.com") ||
    h === "forboox.com.br" || h.endsWith(".forboox.com.br") ||
    h === "forbxxsaas-seven.vercel.app" || (extra && h === extra);
  return ok ? `https://${h}` : "";
}

/** Endereço público do painel, para onde o vendedor volta depois de conectar. */
export function enderecoDoPainel(req) {
  if (process.env.FRONTEND_URL) return process.env.FRONTEND_URL.replace(/\/$/, "");
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  return `https://${host}`;
}

/** Fetch na API do Mercado Livre que devolve { ok, status, dados } e nunca lança por corpo inválido. */
export async function ml(caminho, token, opcoes = {}) {
  const resposta = await fetch(caminho.startsWith("http") ? caminho : `${ML_API}${caminho}`, {
    ...opcoes,
    headers: {
      Accept: "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opcoes.body ? { "Content-Type": "application/json" } : {}),
      ...opcoes.headers,
    },
  });
  const texto = await resposta.text();
  let dados = null;
  try {
    dados = texto ? JSON.parse(texto) : null;
  } catch {
    dados = { bruto: texto.slice(0, 500) };
  }
  return { ok: resposta.ok, status: resposta.status, dados };
}
