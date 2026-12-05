// Traz um pedido do Mercado Livre para dentro do Forboox. Usado pelo webhook
// (pedido chegando na hora) e pela sincronização (pedidos que o webhook não
// entregou). A gravação de verdade é a função importar_pedido_ml do banco, que
// faz pedido + baixa de estoque + evento numa transação só e ignora repetido.

import { db, ml, rpc } from "./base.js";
import { emitirDceSePreciso } from "./dce.js";

// O que conta como venda para o fornecedor separar. 'paid' é o normal; os
// demais estados do Mercado Livre ainda não são venda (aguardando pagamento)
// ou já deixaram de ser (cancelado).
function statusForboox(statusMl) {
  if (statusMl === "cancelled" || statusMl === "invalid") return "cancelado";
  if (statusMl === "paid" || statusMl === "partially_paid" || statusMl === "partially_refunded") return "novo";
  return null;
}

/**
 * Importa um pedido. Pedido com mais de um item vira uma linha por item, cada
 * uma com o próprio id ("<pedido>-<n>"), porque cada item pode ser de um
 * produto diferente do catálogo.
 */
export async function importarPedido(token, orderId) {
  const r = await ml(`/orders/${encodeURIComponent(orderId)}`, token);
  if (!r.ok) return [{ ok: false, motivo: `Mercado Livre respondeu ${r.status}`, order_id: String(orderId) }];

  const pedido = r.dados;
  const status = statusForboox(pedido.status);
  if (!status) return [{ ok: true, acao: "aguardando_pagamento", order_id: String(orderId) }];

  const itens = Array.isArray(pedido.order_items) ? pedido.order_items : [];
  const comprador = [pedido.buyer?.first_name, pedido.buyer?.last_name].filter(Boolean).join(" ") || pedido.buyer?.nickname || "";

  const resultados = [];
  for (let i = 0; i < itens.length; i++) {
    const it = itens[i];
    const qtd = Number(it.quantity) || 1;
    const preco = Number(it.unit_price) || 0;
    // Uma falha no banco não derruba a sincronização inteira: vira falha deste item.
    let resultado;
    try {
      resultado = await rpc("importar_pedido_ml", {
        p: {
          seller_id: String(pedido.seller?.id ?? ""),
          order_id: itens.length > 1 ? `${pedido.id}-${i + 1}` : String(pedido.id),
          item_id: it.item?.id ?? null,
          qty: qtd,
          unit_price: preco,
          total: Math.round(preco * qtd * 100) / 100,
          sale_fee: Math.round((Number(it.sale_fee) || 0) * qtd * 100) / 100,
          buyer: comprador,
          shipment_id: pedido.shipping?.id ? String(pedido.shipping.id) : null,
          status,
          raw: { id: pedido.id, status: pedido.status, date_created: pedido.date_created, item: it.item, pack_id: pedido.pack_id },
        },
      });
    } catch (erro) {
      resultado = { ok: false, motivo: `Falha ao gravar o pedido: ${String(erro?.message || erro).slice(0, 200)}` };
    }
    resultados.push(resultado ? { order_id: String(pedido.id), ...resultado } : { ok: false, motivo: "Resposta vazia do banco", order_id: String(pedido.id) });
  }

  // O que o Portal do Fornecedor mostra no cartão (porte do ml-webhook-receiver
  // da FORNEXA): endereço, telefone e documento do comprador, como o envio sai
  // (Flex, Correios, coleta) e o status do lado do Mercado Livre — cancelamento
  // lá tira o pedido das abas de trabalho. Nunca derruba a importação.
  try {
    const gravados = resultados.filter((x) => x?.ok && ["criado", "ja_existia", "cancelado"].includes(x.acao));
    if (gravados.length) {
      const extra = { ml_order_status: pedido.status ? String(pedido.status) : null };
      const envioId = pedido.shipping?.id ? String(pedido.shipping.id) : null;
      if (!envioId) extra.sem_mercado_envios = true;
      if (envioId) {
        const e = await ml(`/shipments/${encodeURIComponent(envioId)}`, token);
        if (e.ok) {
          const end = e.dados?.receiver_address || {};
          const partes = [
            [end.street_name, end.street_number].filter(Boolean).join(", "),
            end.comment,
            end.neighborhood?.name,
            [end.city?.name, end.state?.id ? String(end.state.id).replace(/^BR-/, "") : end.state?.name].filter(Boolean).join("/"),
            end.zip_code ? `CEP ${end.zip_code}` : null,
          ].filter(Boolean);
          if (partes.length) extra.comprador_endereco = partes.join(" · ").slice(0, 400);
          if (end.receiver_phone && !/x{3,}/i.test(end.receiver_phone)) extra.comprador_telefone = String(end.receiver_phone).slice(0, 40);
          if (e.dados?.logistic_type) extra.ml_logistic_type = String(e.dados.logistic_type);
          if (e.dados?.substatus) extra.ml_substatus = String(e.dados.substatus);
        }
      }
      const b = await ml(`/orders/${encodeURIComponent(pedido.id)}/billing_info`, token);
      const info = b.ok ? (b.dados?.billing_info || b.dados?.buyer?.billing_info || null) : null;
      const doc = info?.doc_number || info?.identification?.number;
      const tipo = info?.doc_type || info?.identification?.type;
      if (doc) extra.comprador_documento = `${tipo ? tipo + " " : ""}${doc}`.slice(0, 40);

      const ids = itens.length > 1 ? itens.map((_, i) => `${pedido.id}-${i + 1}`) : [String(pedido.id)];
      await db(`orders?marketplace=eq.mercado_livre&external_order_id=in.(${ids.map(encodeURIComponent).join(",")})`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify(extra),
      });
    }
  } catch {
    // Dados do cartão são complemento: a venda já entrou.
  }

  // A DC-e, na chegada da venda: é aqui que o relógio de 3 dias começa.
  if (status === "novo" && resultados.some((x) => x?.ok && x.acao === "criado")) {
    await emitirDceSePreciso(token, String(pedido.id));
  }
  return resultados;
}
