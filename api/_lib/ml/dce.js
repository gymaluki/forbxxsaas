// Emissão da DC-e (Declaração de Conteúdo eletrônica) de uma venda no Mercado
// Livre. Porte do _shared/emitirDce.ts da FORNEXA.
//
// Sem ela o envio fica parado em invoice_pending: não há etiqueta e, em 3 dias
// corridos, o Mercado Livre cancela. API confirmada pela FORNEXA:
//   POST /mlb/order/{ml_order_id}/dce/emission   -> 201
//   GET  /mlb/order/{ml_order_id}/dce/info       -> documentos DCE e CTE
// Vale para pessoa física e PJ não contribuinte de ICMS. Fora disso o Mercado
// Livre recusa — e é ele quem decide: tentar e ouvir "não" é mais confiável que
// adivinhar as regras fiscais aqui. Recusa vira log, nunca erro da importação.

import { db, umaLinha, registrar, ML_API } from "./base.js";

const idsDoPedido = (mlOrderId) => `orders?marketplace=eq.mercado_livre&or=(external_order_id.eq.${mlOrderId},external_order_id.like.${mlOrderId}-*)`;

/** POST de emissão. Devolve { ok, status, corpo }. */
export async function chamarEmissao(token, mlOrderId) {
  const r = await fetch(`${ML_API}/mlb/order/${encodeURIComponent(mlOrderId)}/dce/emission`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  });
  return { ok: r.ok, status: r.status, corpo: (await r.text().catch(() => "")).slice(0, 1000) };
}

/** Marca todas as linhas da venda (pedido com vários itens vira "<venda>-<n>"). */
export async function marcarEmitida(mlOrderId, peloSistema) {
  await db(idsDoPedido(mlOrderId), {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ dce_emitida_em: new Date().toISOString(), dce_emitida_pelo_sistema: peloSistema }),
  });
}

/**
 * Emite a DC-e da venda se ela precisar e o vendedor não tiver desligado.
 * Nunca lança: roda no meio da importação, e a venda já entrou.
 */
export async function emitirDceSePreciso(token, mlOrderId) {
  try {
    const linha = await umaLinha(`${idsDoPedido(mlOrderId)}&select=id,user_id,dce_emitida_em,status,external_shipment_id&limit=1`);
    if (!linha) return { emitiu: false, motivo: "pedido não está no Forboox" };
    if (linha.dce_emitida_em) return { emitiu: false, motivo: "já emitida" };
    if (linha.status !== "novo" || !linha.external_shipment_id) return { emitiu: false, motivo: "sem envio a declarar" };
    const perfil = await umaLinha(`profiles?id=eq.${linha.user_id}&select=dce_automatica`);
    // Só não emite quando o vendedor desligou de propósito.
    if (perfil?.dce_automatica === false) return { emitiu: false, motivo: "vendedor emite na mão" };

    const r = await chamarEmissao(token, mlOrderId);
    if (!r.ok) {
      await registrar("ml-dce", `Mercado Livre recusou a emissão da DC-e (${r.status})`, { venda: mlOrderId, user_id: linha.user_id, resposta: r.corpo });
      return { emitiu: false, motivo: `Mercado Livre recusou (${r.status})` };
    }
    await marcarEmitida(mlOrderId, true);
    await registrar("ml-dce", "DC-e emitida automaticamente", { venda: mlOrderId, user_id: linha.user_id, resposta: r.corpo.slice(0, 300) });
    return { emitiu: true };
  } catch (erro) {
    await registrar("ml-dce", "Falha ao emitir a DC-e automaticamente", { venda: mlOrderId, erro: String(erro) }).catch(() => {});
    return { emitiu: false, motivo: String(erro) };
  }
}
