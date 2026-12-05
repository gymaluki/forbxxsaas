// POST /api/ml/taxas  { preco, product_id, tipo }  (painel, com o token da sessão)
//
// A comissão e o custo de envio EXATOS que o Mercado Livre vai cobrar deste
// vendedor, neste produto, neste preço. Porte das funções ml-taxa-do-anuncio e
// ml-custo-de-envio da FORNEXA, numa chamada só.
//
// POR QUE
// A calculadora da tela Preparar anúncio parte de tabelas medidas em vendas
// reais, mas o próprio Mercado Livre responde o valor certo:
//   - comissão: /sites/MLB/listing_prices (muda por categoria e preço);
//   - envio: /users/{id}/shipping_options/free, com as medidas da embalagem e a
//     reputação do vendedor. O envio é cobrado em TODA venda por Coleta/Agência,
//     mesmo abaixo de R$ 79; abaixo de R$ 79 o "frete grátis rápido" é opcional e
//     bem mais caro, então devolvemos os dois valores.
// O endereço parece público e não é (403 sem token), por isso passa por aqui.

import { umaLinha, usuarioLogado, responder, ml } from "../base.js";
import { tokenDaConta } from "../token.js";

const corDaReputacao = (levelId) => String(levelId ?? "").split("_").slice(1).join("_") || null;

export default async function handler(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  const usuario = await usuarioLogado(req);
  if (!usuario) return responder(res, 401, { erro: "Entre no painel de novo." });

  const preco = Math.round(Number(req.body?.preco) * 100) / 100;
  if (!(preco > 0) || preco > 1e6) return responder(res, 400, { erro: "Informe o preço." });
  const produtoId = Number(req.body?.product_id);
  const tipo = req.body?.tipo === "premium" ? "gold_pro" : "gold_special";

  const conta = await umaLinha(
    `marketplace_accounts?user_id=eq.${usuario.id}&marketplace=eq.mercado_livre&status=eq.ativa&order=connected_at.desc&limit=1&select=id,external_user_id`
  );
  if (!conta) return responder(res, 409, { erro: "Conecte sua conta do Mercado Livre para ver a taxa exata." });
  const t = await tokenDaConta(conta.id);
  if (!t.ok) return responder(res, 409, { erro: "Sua conexão com o Mercado Livre caiu." });

  // A categoria refina a comissão. Se alguém já publicou este produto, usamos a mesma.
  let categoria = null;
  let produto = null;
  if (Number.isInteger(produtoId) && produtoId > 0) {
    produto = await umaLinha(`supplier_products?id=eq.${produtoId}&select=altura_cm,largura_cm,comprimento_cm,peso_g`);
    const irmao = await umaLinha(`listings?product_id=eq.${produtoId}&category_id=not.is.null&select=category_id&limit=1`);
    categoria = irmao?.category_id || null;
  }

  const perguntarTaxa = async () => {
    const q = new URLSearchParams({ price: String(preco) });
    if (categoria) q.set("category_id", categoria);
    const r = await ml(`/sites/MLB/listing_prices?${q}`, t.token);
    if (!r.ok) return null;
    const lista = Array.isArray(r.dados) ? r.dados : [r.dados];
    const taxa = (id) => {
      const x = lista.find((i) => i?.listing_type_id === id);
      const v = Number(x?.sale_fee_amount);
      return Number.isFinite(v) ? v : null;
    };
    return { classico: taxa("gold_special"), premium: taxa("gold_pro") };
  };

  const medidas = produto ? [produto.altura_cm, produto.largura_cm, produto.comprimento_cm, produto.peso_g].map(Number) : [];
  const temMedidas = medidas.length === 4 && medidas.every((n) => n > 0);
  const perguntarEnvio = async (freteGratis) => {
    if (!temMedidas) return null;
    const q = new URLSearchParams({
      dimensions: `${medidas[0]}x${medidas[1]}x${medidas[2]},${Math.round(medidas[3])}`,
      item_price: String(preco),
      listing_type_id: tipo,
      mode: "me2",
      condition: "new",
      logistic_type: "drop_off",
      verbose: "true",
      free_shipping: freteGratis ? "true" : "false",
    });
    const r = await ml(`/users/${conta.external_user_id}/shipping_options/free?${q}`, t.token);
    const v = Number(r.dados?.coverage?.all_country?.list_cost);
    return r.ok && Number.isFinite(v) ? v : null;
  };

  const [taxas, envio, envioRapido, quem] = await Promise.all([
    perguntarTaxa(),
    perguntarEnvio(preco >= 79),
    preco < 79 ? perguntarEnvio(true) : Promise.resolve(null),
    ml(`/users/${conta.external_user_id}`, t.token),
  ]);

  return responder(res, 200, {
    ok: true,
    preco,
    taxas,
    envio: envio == null ? null : { custo: envio, rapido: envioRapido },
    sem_medidas: !temMedidas,
    reputacao: corDaReputacao(quem.dados?.seller_reputation?.level_id),
  });
}
