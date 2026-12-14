// Order bumps comprados: lê as compras pagas que a ApplyFy mandou pelo webhook
// (webhook_events) e devolve os ids de produto que o e-mail do usuário logado já
// comprou. O painel usa isso para liberar ou mostrar "comprar" em cada bump.
//
//   POST /api/admin/meus-bumps   -> { ok, produtos: ["<id do produto na ApplyFy>", ...] }

import { db, usuarioLogado, responder } from "../ml/base.js";

export async function meusBumps(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  const u = await usuarioLogado(req);
  if (!u?.email) return responder(res, 401, { erro: "Entre no painel de novo." });
  const email = encodeURIComponent(String(u.email).toLowerCase());
  const linhas = (await db(
    `webhook_events?marketplace=eq.applyfy&topic=eq.TRANSACTION_PAID&payload->client->>email=ilike.${email}&select=payload->orderItems&limit=50`
  )) || [];
  const produtos = new Set();
  for (const l of linhas) {
    const itens = Array.isArray(l.orderItems) ? l.orderItems : [];
    for (const it of itens) if (it?.product?.id) produtos.add(String(it.product.id));
  }
  return responder(res, 200, { ok: true, produtos: [...produtos] });
}
