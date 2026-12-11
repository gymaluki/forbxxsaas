// POST /api/ml/publicar  { listing_id }  (painel, com o token da sessão)
//
// Publica no Mercado Livre um anúncio que o vendedor deixou em rascunho
// (tabela listings). Baseado no ml-publish-product da FORNEXA:
//   1. trava o rascunho em 'publicando' (dois cliques não viram dois anúncios);
//   2. acha a categoria: de outro anúncio do mesmo produto, depois pela busca
//      de domínio do Mercado Livre, depois pela categoria mais comum entre os
//      anúncios parecidos;
//   3. confere o tipo de anúncio disponível (clássico/premium);
//   4. preenche os atributos obrigatórios (marca e modelo genéricos, primeira
//      opção genérica das listas, medidas da embalagem vindas do catálogo);
//   5. cria o item, envia a descrição e grava o resultado no rascunho.
// Qualquer recusa volta para o rascunho como 'erro' com a mensagem, para o
// vendedor corrigir e tentar de novo.

import { db, umaLinha, usuarioLogado, responder, ml, registrar } from "../base.js";
import { tokenDaConta } from "../token.js";

const TIPO_ML = { classico: "gold_special", premium: "gold_pro" };
const GENERICO = /gen[eé]ric|outro|n[aã]o especificado|other/i;

function textoPuro(texto) {
  return String(texto || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/[^\S\n]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 49000);
}

async function acharCategoria(token, produto) {
  // 1. Mesmo produto já publicado por alguém: mesma categoria.
  const irmao = await umaLinha(
    `listings?product_id=eq.${produto.id}&category_id=not.is.null&select=category_id&order=published_at.desc.nullslast&limit=1`
  );
  if (irmao?.category_id) return { id: irmao.category_id, origem: "anuncio_do_mesmo_produto" };

  // 2. Busca de domínio pelo nome do produto (inteiro, depois as 5 primeiras palavras).
  const nome = String(produto.name || "").trim();
  for (const termo of [nome, nome.split(/\s+/).slice(0, 5).join(" ")]) {
    if (!termo) continue;
    const r = await ml(`/sites/MLB/domain_discovery/search?q=${encodeURIComponent(termo)}&limit=1`, token);
    const id = Array.isArray(r.dados) ? r.dados[0]?.category_id : null;
    if (id) return { id, origem: "domain_discovery" };
  }

  // 3. A categoria mais comum entre os anúncios parecidos.
  const busca = await ml(`/sites/MLB/search?q=${encodeURIComponent(nome)}&limit=20`, token);
  const votos = new Map();
  for (const a of busca.dados?.results || []) {
    if (a?.category_id) votos.set(a.category_id, (votos.get(a.category_id) || 0) + 1);
  }
  const vencedora = [...votos.entries()].sort((a, b) => b[1] - a[1])[0];
  if (vencedora) return { id: vencedora[0], origem: "busca" };
  return null;
}

function traduzirRecusa(dados) {
  const causas = (Array.isArray(dados?.cause) ? dados.cause : []).map((c) => `${c.code || ""} ${c.message || ""}`).join(" | ");
  const tudo = `${dados?.message || ""} ${causas}`;
  if (/seller_package/i.test(tudo)) return "O Mercado Livre pediu as medidas da embalagem deste produto.";
  if (/price/i.test(tudo) && /(minimum|maximum|invalid)/i.test(tudo)) return "O Mercado Livre não aceitou o preço deste anúncio. Ajuste o preço.";
  if (/pictures?/i.test(tudo)) return "O Mercado Livre recusou as fotos do produto.";
  if (/title/i.test(tudo)) return "O Mercado Livre recusou o título. Tente um título mais simples, sem símbolos.";
  if (/listing_type/i.test(tudo)) return "Este tipo de anúncio não está disponível na sua conta para esta categoria.";
  return causas ? `O Mercado Livre recusou: ${causas.slice(0, 300)}` : "O Mercado Livre recusou o anúncio.";
}

export default async function handler(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  const usuario = await usuarioLogado(req);
  if (!usuario) return responder(res, 401, { erro: "Entre no painel de novo." });

  const listingId = Number(req.body?.listing_id);
  if (!Number.isInteger(listingId) || listingId <= 0) return responder(res, 400, { erro: "Anúncio inválido." });

  // 1. Trava: só passa quem estava em rascunho/erro e é do vendedor logado.
  const travados = await db(
    `listings?id=eq.${listingId}&user_id=eq.${usuario.id}&status=in.(rascunho,erro)&marketplace=eq.mercado_livre`,
    { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ status: "publicando", last_error: null }) }
  );
  const anuncio = travados?.[0];
  if (!anuncio) return responder(res, 409, { erro: "Este anúncio não está em rascunho (ou já está sendo publicado)." });

  // extra.categoria fica gravada no rascunho: na próxima tentativa não precisa achar de novo.
  const falhar = async (status, mensagem, detalhes, extra = {}) => {
    await db(`listings?id=eq.${listingId}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ status: "erro", last_error: mensagem, ...(extra.categoria ? { category_id: extra.categoria } : {}) }),
    });
    if (detalhes) await registrar("ml-publicar", mensagem, { listing: listingId, ...detalhes });
    return responder(res, status, { erro: mensagem, ...(extra.faltando ? { faltando: extra.faltando } : {}) });
  };

  try {
    const produto = await umaLinha(`supplier_products?id=eq.${anuncio.product_id}&select=*`);
    if (!produto || !produto.active || produto.indisponivel_no_fornecedor || produto.stock < 1) {
      return falhar(422, "Este produto está sem estoque ou indisponível no fornecedor.");
    }

    // Kit: todos os produtos precisam estar disponíveis na quantidade do kit.
    // O anúncio sai com quantos kits completos dá para montar.
    let componentes = null;
    const kitItens = Array.isArray(anuncio.kit_itens) && anuncio.kit_itens.length ? anuncio.kit_itens : anuncio.atributos?._kit;
    if (Array.isArray(kitItens) && kitItens.length) {
      const itens = kitItens.map((k) => ({ id: Number(k.product_id), qty: Math.min(10, Math.max(1, Number(k.qty) || 1)) }));
      if (itens.length < 2 || itens.length > 6 || itens.some((k) => !Number.isInteger(k.id))) return falhar(422, "O kit precisa ter de 2 a 6 produtos.");
      const linhas = (await db(`supplier_products?id=in.(${itens.map((k) => k.id).join(",")})&select=id,name,stock,active,indisponivel_no_fornecedor,peso_g,altura_cm,largura_cm,comprimento_cm`)) || [];
      componentes = itens.map((k) => ({ ...linhas.find((l) => l.id === k.id), qty: k.qty }));
      const ruim = componentes.find((c) => !c.name || !c.active || c.indisponivel_no_fornecedor || c.stock < c.qty);
      if (ruim) return falhar(422, `Um produto do kit está sem estoque ou indisponível no fornecedor${ruim.name ? `: ${ruim.name}` : ""}.`);
    }

    const conta = anuncio.account_id
      ? await umaLinha(`marketplace_accounts?id=eq.${anuncio.account_id}&user_id=eq.${usuario.id}&select=*`)
      : await umaLinha(`marketplace_accounts?user_id=eq.${usuario.id}&marketplace=eq.mercado_livre&status=neq.removida&order=connected_at.desc&limit=1&select=*`);
    if (!conta) return falhar(422, "Conecte uma conta do Mercado Livre em Integrações.");

    const t = await tokenDaConta(conta.id);
    if (!t.ok) return falhar(422, "A conexão com o Mercado Livre caiu. Reconecte a conta em Integrações.");
    const token = t.token;

    // 2. Categoria
    const categoria = anuncio.category_id ? { id: anuncio.category_id, origem: "rascunho" } : await acharCategoria(token, produto);
    if (!categoria) return falhar(422, "Não foi possível descobrir a categoria do Mercado Livre para este produto.", { produto: produto.id });

    // 3. Tipo de anúncio
    const tipos = await ml(`/users/${conta.external_user_id}/available_listing_types?category_id=${categoria.id}`, token);
    const disponiveis = (tipos.dados?.available || []).map((x) => x.id);
    const desejado = TIPO_ML[anuncio.listing_type] || "gold_special";
    const tipo = disponiveis.includes(desejado) ? desejado : null;
    if (!tipo) {
      return falhar(422, `O tipo ${anuncio.listing_type === "premium" ? "Premium" : "Clássico"} não está disponível na sua conta para esta categoria.`, {
        categoria: categoria.id,
        disponiveis,
      });
    }

    // 4. Atributos obrigatórios. O que o vendedor preencheu na tela (anuncio.atributos)
    //    vale primeiro; o resto a gente completa com valores genéricos. O que não dá
    //    para inventar volta em "faltando" para a tela pedir ao vendedor.
    const doVendedor = anuncio.atributos && typeof anuncio.atributos === "object" ? anuncio.atributos : {};
    const informado = (id) => String(doVendedor[id] ?? "").trim().slice(0, 255);
    const atributos = [];
    const faltando = [];
    const doc = await ml(`/categories/${categoria.id}/attributes`, token);
    for (const a of Array.isArray(doc.dados) ? doc.dados : []) {
      if (a?.tags?.required !== true || String(a.id).startsWith("SELLER_PACKAGE_")) continue;
      if (informado(a.id)) { atributos.push({ id: a.id, value_name: informado(a.id) }); continue; }
      if (a.id === "BRAND") { atributos.push({ id: a.id, value_name: "Genérica" }); continue; }
      if (a.id === "MODEL") { atributos.push({ id: a.id, value_name: "Não especificado" }); continue; }
      if (Array.isArray(a.values) && a.values.length) {
        const v = a.values.find((x) => GENERICO.test(x?.name || "")) || a.values[0];
        atributos.push({ id: a.id, value_id: v.id, value_name: v.name });
        continue;
      }
      if (["string", "list"].includes(String(a.value_type || "string"))) {
        atributos.push({ id: a.id, value_name: "Não especificado" });
        continue;
      }
      faltando.push({
        id: a.id,
        nome: a.name || a.id,
        tipo: String(a.value_type || "string"),
        unidades: (a.allowed_units || []).map((u) => u.name || u.id).filter(Boolean),
      });
    }

    // Medidas da embalagem: do vendedor, senão do catálogo do fornecedor, senão pede
    // (com a medida típica da categoria já sugerida).
    const MEDIDAS = [
      { id: "SELLER_PACKAGE_HEIGHT", nome: "Altura da embalagem", un: "cm", campo: "altura_cm", chave: "height" },
      { id: "SELLER_PACKAGE_WIDTH", nome: "Largura da embalagem", un: "cm", campo: "largura_cm", chave: "width" },
      { id: "SELLER_PACKAGE_LENGTH", nome: "Comprimento da embalagem", un: "cm", campo: "comprimento_cm", chave: "length" },
      { id: "SELLER_PACKAGE_WEIGHT", nome: "Peso da embalagem", un: "g", campo: "peso_g", chave: "weight" },
    ];
    const numero = (v) => { const n = parseFloat(String(v ?? "").replace(",", ".")); return Number.isFinite(n) && n > 0 ? n : null; };
    const doUsuario = MEDIDAS.map((m) => numero(informado(m.id)));
    // Kit: as medidas de um produto só não servem para a caixa do kit. O vendedor
    // confirma; a sugestão é o maior de cada lado e a soma dos pesos.
    const doCatalogo = componentes ? MEDIDAS.map(() => null) : MEDIDAS.map((m) => numero(produto[m.campo]));
    const sugestaoKit = componentes
      ? MEDIDAS.map((m) => {
          const v = componentes.map((c) => numero(c[m.campo]));
          if (v.some((x) => !x)) return null;
          return m.campo === "peso_g" ? Math.round(componentes.reduce((a, c, i) => a + v[i] * c.qty, 0)) : Math.max(...v);
        })
      : null;
    const medidas = doUsuario.every(Boolean) ? doUsuario : doCatalogo.every(Boolean) ? doCatalogo : null;
    if (medidas) {
      MEDIDAS.forEach((m, i) => atributos.push({ id: m.id, value_name: `${medidas[i]} ${m.un}` }));
    } else {
      let tipicas = {};
      const sp = await ml(`/categories/${categoria.id}/shipping_preferences`, token);
      if (sp.ok) tipicas = sp.dados?.dimensions || {};
      MEDIDAS.forEach((m, i) => {
        const tipica = Number(tipicas[m.chave]);
        const ja = doUsuario[i] || doCatalogo[i] || (sugestaoKit && sugestaoKit[i]);
        faltando.push({
          id: m.id, nome: m.nome, tipo: "number_unit", unidades: [m.un],
          ...(ja ? { sugestao: String(ja) } : Number.isFinite(tipica) && tipica > 0 ? { sugestao: String(Math.round(tipica)) } : {}),
        });
      });
    }
    if (faltando.length) {
      const nomes = faltando.map((f) => f.nome);
      return falhar(422, `Faltam dados que o Mercado Livre pede: ${nomes.join(", ")}.`, { categoria: categoria.id, faltando: nomes }, { faltando, categoria: categoria.id });
    }

    // 5. Criar o item
    // Fotos e descrição: as que o vendedor escolheu no anúncio; se não escolheu, as do fornecedor.
    const fotos = (anuncio.images?.length ? anuncio.images : produto.images?.length ? produto.images : [produto.image_url])
      .filter((u) => /^https:\/\//i.test(String(u || "")))
      .slice(0, 10)
      .map((source) => ({ source }));
    if (!fotos.length) return falhar(422, "O anúncio precisa de pelo menos uma foto.");
    const titulo = String(anuncio.title || produto.name).replace(/\s+/g, " ").trim().slice(0, 60);
    const base = {
      category_id: categoria.id,
      price: Math.round(Number(anuncio.price) * 100) / 100,
      currency_id: "BRL",
      available_quantity: Math.max(1, Math.min(anuncio.quantity || 10, componentes ? Math.min(...componentes.map((c) => Math.floor(c.stock / c.qty))) : produto.stock, 999)),
      buying_mode: "buy_it_now",
      listing_type_id: tipo,
      condition: "new",
      pictures: fotos,
      attributes: atributos,
    };

    // Categorias no modelo novo ("User Product") querem o nome em family_name;
    // as antigas, em title. Tenta uma e, se a recusa for pelo nome, a outra.
    let criado = await ml("/items", token, { method: "POST", body: JSON.stringify({ family_name: titulo, ...base }) });
    if (!criado.ok && /family_name|title/i.test(JSON.stringify(criado.dados || {}))) {
      criado = await ml("/items", token, { method: "POST", body: JSON.stringify({ title: titulo, ...base }) });
    }
    if (!criado.ok) return falhar(422, traduzirRecusa(criado.dados), { categoria: categoria.id, resposta: criado.dados });

    const item = criado.dados;

    // Abaixo de R$ 79 o frete grátis rápido é opcional e quem paga é o vendedor.
    // Sem isto o anúncio herda a preferência da conta (na FORNEXA, 123 vendas de
    // produto barato pagaram R$ 12,90+ de frete assim). Fica como a tela mostrou.
    if (Number(base.price) < 79) {
      const querGratis = anuncio.frete_rapido === true;
      if (Boolean(item.shipping?.free_shipping) !== querGratis) {
        const f = await ml(`/items/${item.id}`, token, { method: "PUT", body: JSON.stringify({ shipping: { free_shipping: querGratis } }) });
        if (!f.ok) await registrar("ml-publicar", `Anúncio ${item.id}: ML recusou ajustar o frete grátis rápido`, { querGratis, resposta: f.dados });
      }
    }
    const descricao = textoPuro(anuncio.description != null ? anuncio.description : produto.description);
    if (descricao) {
      const d = await ml(`/items/${item.id}/description?api_version=2`, token, { method: "POST", body: JSON.stringify({ plain_text: descricao }) });
      if (!d.ok) await registrar("ml-publicar", `Anúncio ${item.id} criado sem descrição`, { resposta: d.dados });
    }

    await db(`listings?id=eq.${listingId}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        status: "publicado",
        external_item_id: item.id,
        permalink: item.permalink || null,
        category_id: categoria.id,
        account_id: conta.id,
        title: titulo,
        published_at: new Date().toISOString(),
        last_error: null,
      }),
    });

    return responder(res, 200, { ok: true, item_id: item.id, permalink: item.permalink || null, categoria: categoria.origem });
  } catch (erro) {
    return falhar(500, "Erro inesperado ao publicar. Tente de novo.", { erro: String(erro?.message || erro) });
  }
}
