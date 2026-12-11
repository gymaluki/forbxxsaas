// O "state" do OAuth do Mercado Livre, assinado.
//
// O state leva o id do vendedor que pediu a conexão. Sem assinatura, alguém
// poderia montar a URL de autorização na mão com o id de outra pessoa, e o
// retorno ligaria a conta do Mercado Livre dele à conta da vítima. Com HMAC
// (chave = ML_CLIENT_SECRET, que só o servidor tem) e prazo de validade, só um
// state gerado por /api/ml/conectar é aceito.

import { createHmac, timingSafeEqual } from "node:crypto";

const VALIDADE_MS = 15 * 60 * 1000;

function assinar(texto) {
  return createHmac("sha256", process.env.ML_CLIENT_SECRET || "").update(texto).digest("hex");
}

// "volta" é o endereço do painel de onde o vendedor saiu (ex.: www.forboox.com),
// para o retorno devolvê-lo ao mesmo lugar, onde ele está logado. Vai assinado
// junto, então ninguém troca por outro site.
export function assinarEstado(vendedorId, volta = "") {
  const v = volta ? Buffer.from(volta).toString("base64url") : "";
  const payload = v
    ? `${vendedorId}.${Date.now() + VALIDADE_MS}.${v}`
    : `${vendedorId}.${Date.now() + VALIDADE_MS}`;
  return `${payload}.${assinar(payload)}`;
}

/** Como conferirEstado, mas devolve { vendedorId, volta } (volta pode ser ""). */
export function lerEstado(state) {
  const partes = String(state || "").split(".");
  if (partes.length !== 3 && partes.length !== 4) return null;
  const recebida = partes.pop();
  const [vendedorId, expiraEm, v] = partes;
  if (!vendedorId || !(Number(expiraEm) > Date.now())) return null;
  const esperada = Buffer.from(assinar(partes.join(".")));
  const dada = Buffer.from(recebida);
  if (esperada.length !== dada.length || !timingSafeEqual(esperada, dada)) return null;
  let volta = "";
  if (v) {
    try { volta = Buffer.from(v, "base64url").toString(); } catch { volta = ""; }
  }
  return { vendedorId, volta };
}

/** Devolve o id do vendedor, ou null se o state for inválido, vencido ou forjado. */
export function conferirEstado(state) {
  return lerEstado(state)?.vendedorId || null;
}
