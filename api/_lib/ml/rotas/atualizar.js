// POST /api/ml/atualizar  { listing_id, price, title, images, description }
//
// Edita no Mercado Livre um anúncio que o Forboox já publicou: preço, fotos,
// descrição e título. Cada parte vai numa chamada separada, porque o Mercado
// Livre recusa umas e aceita outras (o título, por exemplo, fica travado depois
// da primeira venda e em categorias do modelo novo). O que passou é gravado no
// banco; o que foi recusado volta na resposta em "recusados", em português.

import { db, umaLinha, usuarioLogado, responder, ml, registrar } from "../base.js";
import { tokenDaConta } from "../token.js";

const textoPuro = (t) =>
  String(t || "").replace(/<[^>]+>/g, " ").replace(/[^\S\n]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, 49000);

export default async function handler(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  const usuario = await usuarioLogado(req);
  if (!usuario) return responder(res, 401, { erro: "Entre no painel de novo." });

  const corpo = req.body || {};
  const listingId = Number(corpo.listing_id);
  if (!Number.isInteger(listingId) || listingId <= 0) return responder(res, 400, { erro: "Anúncio inválido." });

  const anuncio = await umaLinha(`listings?id=eq.${listingId}&user_id=eq.${usuario.id}&select=*`);
  if (!anuncio || !anuncio.external_item_id) return responder(res, 404, { erro: "Anúncio não encontrado no Mercado Livre." });
  if (!["publicado", "pausado"].includes(anuncio.status)) return responder(res, 409, { erro: "Só dá para editar anúncio publicado ou pausado." });

  const preco = corpo.price == null ? null : Math.round(Number(corpo.price) * 100) / 100;
  if (preco != null && !(preco > 0)) return responder(res, 400, { erro: "Preço inválido." });
  const titulo = corpo.title == null ? null : String(corpo.title).replace(/\s+/g, " ").trim().slice(0, 60);
  if (titulo != null && titulo.length < 10) return responder(res, 400, { erro: "Título muito curto." });
  const fotos = Array.isArray(corpo.images)
    ? [...new Set(corpo.images.map(String).filter((u) => /^https:\/\//i.test(u)))].slice(0, 10)
    : null;
  if (fotos && !fotos.length) return responder(res, 400, { erro: "O anúncio precisa de pelo menos uma foto." });
  const descricao = corpo.description == null ? null : textoPuro(corpo.description);

  // Preço abaixo do custo não passa (mesma regra da tela).
  if (preco != null) {
    // Kit: o custo é a soma dos produtos, na quantidade de cada um.
    const kit = Array.isArray(anuncio.kit_itens) && anuncio.kit_itens.length ? anuncio.kit_itens : Array.isArray(anuncio.atributos?._kit) && anuncio.atributos._kit.length ? anuncio.atributos._kit : null;
    let custo = null;
    if (kit) {
      const linhas = (await db(`supplier_products?id=in.(${kit.map((k) => Number(k.product_id)).filter(Number.isInteger).join(",")})&select=id,cost`)) || [];
      custo = kit.reduce((a, k) => a + Number(linhas.find((l) => l.id === Number(k.product_id))?.cost || 0) * Math.max(1, Number(k.qty) || 1), 0);
    } else {
      const produto = await umaLinha(`supplier_products?id=eq.${anuncio.product_id}&select=cost`);
      custo = produto ? Number(produto.cost) : null;
    }
    if (custo != null && preco <= custo) return responder(res, 400, { erro: "Esse preço não cobre nem o custo do produto." });
  }

  const conta = anuncio.account_id ? await umaLinha(`marketplace_accounts?id=eq.${anuncio.account_id}&user_id=eq.${usuario.id}&select=id`) : null;
  if (!conta) return responder(res, 422, { erro: "A conta do Mercado Livre deste anúncio não está mais ligada." });
  const t = await tokenDaConta(conta.id);
  if (!t.ok) return responder(res, 422, { erro: "A conexão com o Mercado Livre caiu. Reconecte a conta em Integrações." });

  const item = anuncio.external_item_id;
  const mudou = {};
  const recusados = [];
  const tentar = async (nome, caminho, metodo, body) => {
    const r = await ml(caminho, t.token, { method: metodo, body: JSON.stringify(body) });
    if (!r.ok) {
      recusados.push(nome);
      await registrar("ml-atualizar", `${nome} recusado em ${item}`, { listing: listingId, resposta: r.dados });
    }
    return r.ok;
  };

  if (preco != null && preco !== Number(anuncio.price)) {
    if (await tentar("preço", `/items/${item}`, "PUT", { price: preco })) mudou.price = preco;
  }
  if (fotos && JSON.stringify(fotos) !== JSON.stringify(anuncio.images || [])) {
    if (await tentar("fotos", `/items/${item}`, "PUT", { pictures: fotos.map((source) => ({ source })) })) mudou.images = fotos;
  }
  if (descricao != null && descricao !== textoPuro(anuncio.description)) {
    if (await tentar("descrição", `/items/${item}/description?api_version=2`, "PUT", { plain_text: descricao })) mudou.description = descricao;
  }
  if (titulo != null && titulo !== anuncio.title) {
    if (await tentar("título", `/items/${item}`, "PUT", { title: titulo })) mudou.title = titulo;
  }

  if (Object.keys(mudou).length) {
    await db(`listings?id=eq.${listingId}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ ...mudou, updated_at: new Date().toISOString() }),
    });
  }

  const nomes = { price: "preço", images: "fotos", description: "descrição", title: "título" };
  return responder(res, 200, {
    ok: true,
    alterados: Object.keys(mudou).map((k) => nomes[k]),
    recusados,
    aviso: recusados.includes("título")
      ? "O Mercado Livre não deixa trocar o título deste anúncio (acontece depois da primeira venda ou em algumas categorias)."
      : null,
  });
}
