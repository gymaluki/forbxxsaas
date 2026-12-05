// Cron da Vercel (vercel.json), 10 minutos depois da sincronização do catálogo.
//
// Pausa no Mercado Livre os anúncios cujo produto acabou na MS Digital e
// reativa os que ela mesma pausou quando o estoque volta. Sem isso, quem já
// publicou continua vendendo o que não existe, e a punição do Mercado Livre
// cai sobre o vendedor. Baseado no ml-pausar-sem-estoque da FORNEXA.
//
// Nunca reativa anúncio que o vendedor pausou: só os marcados com
// pausado_sem_estoque_em.

import { db, rpc, registrar, responder, ml } from "../base.js";
import { tokenDaConta } from "../token.js";

const TETO_PAUSAR = 150;
const TETO_REATIVAR = 100;

function autorizado(req) {
  const segredo = process.env.CRON_SECRET;
  if (segredo) return req.headers.authorization === `Bearer ${segredo}`;
  return req.headers["x-vercel-cron"] != null;
}

export default async function handler(req, res) {
  if (!autorizado(req)) return responder(res, 401, { erro: "nao autorizado" });

  const tokens = new Map();
  const tokenDe = async (contaId) => {
    if (!tokens.has(contaId)) {
      const t = await tokenDaConta(contaId);
      tokens.set(contaId, t.ok ? t.token : null);
    }
    return tokens.get(contaId);
  };

  const agora = () => new Date().toISOString();
  const marcar = (id, campos) =>
    db(`listings?id=eq.${id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(campos) });

  let pausados = 0, reativados = 0, falhas = 0;

  for (const a of (await rpc("anuncios_para_pausar", { p_limite: TETO_PAUSAR })) || []) {
    const token = await tokenDe(a.account_id);
    const r = token
      ? await ml(`/items/${encodeURIComponent(a.external_item_id)}`, token, { method: "PUT", body: JSON.stringify({ status: "paused" }) })
      : { ok: false, dados: { message: "conta do Mercado Livre desconectada" } };
    if (r.ok) {
      pausados++;
      await marcar(a.id, { status: "pausado", pausado_sem_estoque_em: agora(), pausa_tentada_em: null, pausa_falha: null });
    } else {
      falhas++;
      await marcar(a.id, { pausa_tentada_em: agora(), pausa_falha: JSON.stringify(r.dados).slice(0, 400) });
    }
  }

  for (const a of (await rpc("anuncios_para_reativar", { p_limite: TETO_REATIVAR })) || []) {
    const token = await tokenDe(a.account_id);
    const corpo = { status: "active", ...(a.quantidade > 0 ? { available_quantity: a.quantidade } : {}) };
    let r = token
      ? await ml(`/items/${encodeURIComponent(a.external_item_id)}`, token, { method: "PUT", body: JSON.stringify(corpo) })
      : { ok: false, dados: { message: "conta do Mercado Livre desconectada" } };
    // Item no modelo novo pode recusar a quantidade junto: tenta só o status.
    if (!r.ok && token && corpo.available_quantity) {
      r = await ml(`/items/${encodeURIComponent(a.external_item_id)}`, token, { method: "PUT", body: JSON.stringify({ status: "active" }) });
    }
    if (r.ok) {
      reativados++;
      await marcar(a.id, { status: "publicado", pausado_sem_estoque_em: null, pausa_tentada_em: null, pausa_falha: null });
    } else {
      falhas++;
      await marcar(a.id, { pausa_tentada_em: agora(), pausa_falha: JSON.stringify(r.dados).slice(0, 400) });
    }
  }

  if (pausados || reativados || falhas) {
    await registrar("ml-estoque-anuncios", `Pausados ${pausados}, reativados ${reativados}, falhas ${falhas}`, { pausados, reativados, falhas });
  }
  return responder(res, 200, { ok: true, pausados, reativados, falhas });
}
