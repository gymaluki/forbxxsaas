// Cron da Vercel: tenta pôr de volta as contas do Mercado Livre marcadas como
// desconectadas. Porte do ml-renovar-caidas da FORNEXA.
//
// POR QUE
// A renovação do token só rodava quando o vendedor fazia alguma coisa. Quem não
// entra fica caído, e conta caída não recebe pedido nem deixa pausar anúncio sem
// estoque. Na FORNEXA, 85 de 112 contas caídas ainda tinham refresh token e
// poderiam voltar sozinhas. tokenDaConta já renova, trata a corrida e volta a
// conta para 'ativa' quando dá certo.

import { db, registrar, responder } from "../base.js";
import { tokenDaConta } from "../token.js";

const TETO = 80;

function autorizado(req) {
  const segredo = process.env.CRON_SECRET;
  if (segredo) return req.headers.authorization === `Bearer ${segredo}`;
  return req.headers["x-vercel-cron"] != null;
}

export default async function handler(req, res) {
  if (!autorizado(req)) return responder(res, 401, { erro: "nao autorizado" });
  const caidas = (await db(`marketplace_accounts?status=eq.desconectada&marketplace=eq.mercado_livre&select=id&order=connected_at.desc&limit=${TETO}`)) || [];
  let voltaram = 0;
  for (const c of caidas) {
    const tem = (await db(`marketplace_tokens?account_id=eq.${c.id}&refresh_token=not.is.null&select=account_id`))?.[0];
    if (!tem) continue;
    const t = await tokenDaConta(c.id);
    if (t.ok) voltaram++;
  }
  if (caidas.length) await registrar("ml-renovar-caidas", `${voltaram} de ${caidas.length} contas voltaram`, { voltaram, tentadas: caidas.length });
  return responder(res, 200, { ok: true, tentadas: caidas.length, voltaram });
}
