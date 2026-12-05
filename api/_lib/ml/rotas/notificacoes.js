// POST /api/ml/notificacoes  (chamado pelo Mercado Livre)
//
// O Mercado Livre avisa aqui cada pedido novo ou alterado (tópico orders_v2).
// Ele reenvia quando não recebe resposta rápida, então:
//   - toda notificação é gravada em webhook_events com uma chave única, e a
//     repetida é descartada logo na entrada;
//   - a resposta é sempre 200, mesmo quando o processamento falha: o erro fica
//     registrado e a sincronização pega o pedido depois.

import { db, umaLinha, registrar, responder } from "../base.js";
import { tokenDaConta } from "../token.js";
import { importarPedido } from "../pedidos.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return responder(res, 200, { ok: true });

  const n = req.body || {};
  const topico = String(n.topic || "");
  const recurso = String(n.resource || "");
  const mlUserId = n.user_id != null ? String(n.user_id) : "";

  if (!topico.startsWith("orders") || !recurso || !mlUserId) return responder(res, 200, { ok: true, ignorado: true });

  // Mesma notificação reenviada = mesma chave. O Mercado Livre manda um "_id"
  // que se mantém nos reenvios; "sent" e "attempts" mudam a cada envio.
  const chave = `ml:${n._id || `${topico}:${recurso}:${n.received || ""}`}`.slice(0, 300);
  let eventoId;
  try {
    const criado = await db("webhook_events?on_conflict=idempotency_key", {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
      body: JSON.stringify({
        marketplace: "mercado_livre",
        topic: topico,
        resource: recurso,
        external_user_id: mlUserId,
        idempotency_key: chave,
        payload: n,
      }),
    });
    if (!criado?.length) return responder(res, 200, { ok: true, repetida: true });
    eventoId = criado[0].id;
  } catch (erro) {
    await registrar("ml-notificacoes", "Não foi possível gravar a notificação", { erro: String(erro?.message || erro), n });
    return responder(res, 200, { ok: false });
  }

  let erro = null;
  try {
    const conta = await umaLinha(
      `marketplace_accounts?marketplace=eq.mercado_livre&external_user_id=eq.${encodeURIComponent(mlUserId)}&select=id`
    );
    if (!conta) {
      erro = "conta do Mercado Livre não ligada a ninguém no Forboox";
    } else {
      const t = await tokenDaConta(conta.id);
      if (!t.ok) {
        erro = `sem token: ${t.motivo}`;
      } else {
        const orderId = recurso.split("/").filter(Boolean).pop();
        const resultado = await importarPedido(t.token, orderId);
        const falha = resultado.find((r) => r && r.ok === false);
        if (falha) erro = falha.motivo || "falha ao importar";
      }
    }
  } catch (e) {
    erro = String(e?.message || e);
  }

  await db(`webhook_events?id=eq.${eventoId}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ processed_at: new Date().toISOString(), error: erro }),
  }).catch(() => {});

  return responder(res, 200, { ok: !erro });
}
