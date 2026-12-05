// Token do Mercado Livre de uma conta conectada, renovando quando preciso.
//
// O refresh token do Mercado Livre vale uma vez só: cada renovação devolve um
// novo e mata o anterior. Quando duas chamadas renovam ao mesmo tempo (o
// webhook chega repetido, por exemplo), a segunda é recusada. Antes de dar a
// conta como desconectada, relê o banco: se outra chamada acabou de renovar, o
// token bom já está lá. Mesma solução usada na FORNEXA.

import { db, umaLinha, registrar } from "./base.js";

const MARGEM_MS = 60 * 1000;
const valido = (expiraEm) => !!expiraEm && new Date(expiraEm).getTime() > Date.now() + MARGEM_MS;

async function renovar(refreshToken) {
  const resposta = await fetch("https://api.mercadolibre.com/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: process.env.ML_CLIENT_ID || "",
      client_secret: process.env.ML_CLIENT_SECRET || "",
      refresh_token: refreshToken,
    }),
  });
  const dados = await resposta.json().catch(() => ({}));
  return resposta.ok && dados?.access_token ? dados : null;
}

async function gravar(contaId, dados, refreshAnterior) {
  await db(`marketplace_tokens?account_id=eq.${contaId}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({
      access_token: dados.access_token,
      refresh_token: dados.refresh_token ?? refreshAnterior,
      expires_at: new Date(Date.now() + (dados.expires_in || 21600) * 1000).toISOString(),
      updated_at: new Date().toISOString(),
    }),
  });
  await db(`marketplace_accounts?id=eq.${contaId}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ status: "ativa" }),
  });
}

/**
 * { ok, token, conta } ou { ok:false, precisaReconectar, motivo }. Nunca lança
 * por falha do Mercado Livre: quem chama decide o que fazer.
 */
export async function tokenDaConta(contaId) {
  const conta = await umaLinha(`marketplace_accounts?id=eq.${contaId}&select=*`);
  const tokens = await umaLinha(`marketplace_tokens?account_id=eq.${contaId}&select=*`);
  if (!conta || !tokens) return { ok: false, precisaReconectar: true, motivo: "conta sem token" };
  if (conta.status === "removida") return { ok: false, precisaReconectar: true, motivo: "conta desconectada pelo vendedor" };

  if (valido(tokens.expires_at)) {
    if (conta.status !== "ativa") {
      await db(`marketplace_accounts?id=eq.${contaId}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: "ativa" }),
      });
    }
    return { ok: true, token: tokens.access_token, conta };
  }

  const novos = await renovar(tokens.refresh_token);
  if (novos) {
    await gravar(contaId, novos, tokens.refresh_token);
    return { ok: true, token: novos.access_token, conta };
  }

  // Recusado: quase sempre outra chamada renovou primeiro. Relê o banco.
  const atual = await umaLinha(`marketplace_tokens?account_id=eq.${contaId}&select=*`);
  if (atual && valido(atual.expires_at)) return { ok: true, token: atual.access_token, conta };
  if (atual && atual.refresh_token !== tokens.refresh_token) {
    const segunda = await renovar(atual.refresh_token);
    if (segunda) {
      await gravar(contaId, segunda, atual.refresh_token);
      return { ok: true, token: segunda.access_token, conta };
    }
  }

  // Ninguém renovou e o refresh token morreu: a tela precisa parar de dizer
  // "conectada". Só desconecta se o token não mudou nesse meio tempo.
  const aindaIgual = await umaLinha(
    `marketplace_tokens?account_id=eq.${contaId}&refresh_token=eq.${encodeURIComponent(tokens.refresh_token)}&select=account_id`
  );
  if (aindaIgual) {
    await db(`marketplace_accounts?id=eq.${contaId}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ status: "desconectada" }),
    });
  }
  await registrar("ml-token", "Conta do Mercado Livre marcada como desconectada", { conta: contaId });
  return { ok: false, precisaReconectar: true, motivo: "refresh token inválido" };
}
