// POST /api/ml/pendencias  (painel, vendedor)
//
// Vendas do Mercado Livre que chegaram e NÃO viraram pedido, já explicadas.
// Porte do ml-pending-issues da FORNEXA.
//
// Junta duas fontes: notificações (webhook) que falharam ao importar, das
// contas deste vendedor, e as falhas registradas pelo botão "Buscar pedidos".
// O que já entrou depois (pedido existe) some da lista: sem isso o aviso
// vermelho ficava lá mandando tentar de novo algo que já deu certo.

import { db, usuarioLogado, responder } from "../base.js";

export function traduzirMotivo(m) {
  const t = String(m || "");
  if (/sem token|refresh token|respondeu 401|respondeu 403/i.test(t)) return "A conexão com o Mercado Livre caiu. Reconecte a conta em Integrações e busque os pedidos de novo.";
  if (/respondeu 404/i.test(t)) return "O Mercado Livre não encontrou este pedido. Pode ter sido apagado ou ser de outra conta.";
  if (/respondeu 5\d\d|is not valid JSON|Unexpected token/i.test(t)) return "Instabilidade do lado do Mercado Livre. Busque os pedidos de novo em alguns minutos.";
  if (/não ligada a ninguém/i.test(t)) return "Esta conta do Mercado Livre não está ligada a nenhum vendedor do Forboox.";
  if (/Falha ao gravar o pedido/i.test(t)) return "O pedido chegou, mas não foi possível gravá-lo. Busque os pedidos de novo; se continuar, fale com o suporte.";
  return t || "Erro não especificado.";
}

export default async function handler(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  const usuario = await usuarioLogado(req);
  if (!usuario) return responder(res, 401, { erro: "Entre no painel de novo." });

  const contas = (await db(`marketplace_accounts?user_id=eq.${usuario.id}&marketplace=eq.mercado_livre&status=neq.removida&select=external_user_id`)) || [];
  const itens = [];

  const ids = contas.map((c) => String(c.external_user_id)).filter((x) => /^\d+$/.test(x));
  if (ids.length) {
    const ev = (await db(`webhook_events?marketplace=eq.mercado_livre&external_user_id=in.(${ids.join(",")})&error=not.is.null&topic=ilike.*order*&select=resource,error,received_at&order=received_at.desc&limit=30`)) || [];
    for (const e of ev) {
      const pedido = String(e.resource || "").split("/").filter(Boolean).pop() || null;
      itens.push({ origem: "notificacao", ml_order_id: pedido, motivo: traduzirMotivo(e.error), data: e.received_at });
    }
  }
  const logs = (await db(`sync_runs?contexto=eq.ml-sincronizar-falhas&detalhes->>user_id=eq.${usuario.id}&select=detalhes,created_at&order=created_at.desc&limit=20`)) || [];
  for (const l of logs) {
    for (const e of l.detalhes?.erros || []) {
      itens.push({ origem: "busca", ml_order_id: String(e.order_id || "").split("-")[0] || null, motivo: traduzirMotivo(e.motivo), data: l.created_at });
    }
  }

  // Mais recente de cada pedido.
  const unicos = new Map();
  for (const i of itens.sort((a, b) => new Date(b.data) - new Date(a.data))) {
    const k = i.ml_order_id || `${i.origem}-${i.data}`;
    if (!unicos.has(k)) unicos.set(k, i);
  }
  let pendentes = [...unicos.values()];

  // Some o que já entrou.
  const conferir = pendentes.map((i) => i.ml_order_id).filter((x) => /^\d+$/.test(x || ""));
  if (conferir.length) {
    const filtro = conferir.flatMap((id) => [`external_order_id.eq.${id}`, `external_order_id.like.${id}-*`]).join(",");
    const ja = (await db(`orders?user_id=eq.${usuario.id}&or=(${encodeURIComponent(filtro)})&select=external_order_id`)) || [];
    const feitos = new Set(ja.map((o) => String(o.external_order_id).split("-")[0]));
    pendentes = pendentes.filter((i) => !feitos.has(i.ml_order_id));
  }
  return responder(res, 200, { ok: true, pendencias: pendentes.slice(0, 30) });
}
