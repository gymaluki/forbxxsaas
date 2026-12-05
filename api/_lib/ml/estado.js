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

export function assinarEstado(vendedorId) {
  const payload = `${vendedorId}.${Date.now() + VALIDADE_MS}`;
  return `${payload}.${assinar(payload)}`;
}

/** Devolve o id do vendedor, ou null se o state for inválido, vencido ou forjado. */
export function conferirEstado(state) {
  const partes = String(state || "").split(".");
  if (partes.length !== 3) return null;
  const [vendedorId, expiraEm, recebida] = partes;
  if (!vendedorId || !(Number(expiraEm) > Date.now())) return null;
  const esperada = Buffer.from(assinar(`${vendedorId}.${expiraEm}`));
  const dada = Buffer.from(recebida);
  if (esperada.length !== dada.length) return null;
  return timingSafeEqual(esperada, dada) ? vendedorId : null;
}
