// Grava os produtos coletados da MS Digital na tabela supplier_products do
// Forboox (migration 20261204000004_catalogo_ms_digital.sql).
//
// Casamento produto do site <-> linha do banco:
//   1. pelo id do produto no site (fornecedor_produto_id), que não muda quando
//      a MS Digital renomeia o produto;
//   2. se não achar, pelo nome normalizado, e aproveita para gravar o id --
//      assim cada produto só passa pelo nome uma vez.
//
// Regras:
//   - Nunca mexe em 'active': ativar ou pausar um produto é decisão do dono ou
//     do fornecedor no painel, não da coleta.
//   - Só grava o que a coleta realmente trouxe. Campo que ela não apurou
//     (estoque sem número, custo que a loja não mostrou) fica de fora, e o
//     banco mantém o valor que já estava lá.
//   - Produto que sumiu do site não é apagado, só marcado como
//     indisponivel_no_fornecedor (pedidos e anúncios antigos apontam para ele).
//   - Só escreve linha que mudou de verdade, para a rodada caber no tempo da
//     função da Vercel.
//   - Produto novo sem preço de custo entra pausado (active = false), para não
//     ir para a vitrine do vendedor com um custo que ninguém apurou.

import { mapComLimite } from "./concurrency.js";
import { chaveSecreta, urlDoProjeto } from "../chavesSupabase.js";

const FORNECEDOR = "MS Digital";
const TABELA = "supplier_products";
const CONCORRENCIA_GRAVACAO = 15;

// O que é comparado para decidir se vale gravar. 'updated_at' fica de fora
// porque o próprio banco atualiza.
const CAMPOS_COMPARADOS = [
  "name",
  "description",
  "category",
  "image_url",
  "images",
  "cost",
  "stock",
  "indisponivel_no_fornecedor",
  "altura_cm",
  "largura_cm",
  "comprimento_cm",
  "peso_g",
];

/** Dois nomes contam como o mesmo produto se só mudar caixa, acento ou espaço. */
function chaveDoNome(nome) {
  return String(nome || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** "20x15x10 cm" -> altura, largura, comprimento. Medida meio lida vira null. */
function dimensoesParaNumeros(texto) {
  if (!texto) return null;
  const partes = String(texto)
    .replace(/cm/gi, "")
    .split(/\s*[x×]\s*/i)
    .map((parte) => parseFloat(parte.trim().replace(",", ".")));
  if (partes.length !== 3 || partes.some((n) => !Number.isFinite(n) || n <= 0)) return null;
  return { altura_cm: partes[0], largura_cm: partes[1], comprimento_cm: partes[2] };
}

/** "1.170 kg" -> 1170; "70 g" -> 70. */
function pesoParaGramas(texto) {
  if (!texto) return null;
  const m = String(texto).match(/(\d[\d.,]*)\s*(kg|g)\b/i);
  if (!m) return null;
  const numero = parseFloat(m[1].replace(",", "."));
  if (!Number.isFinite(numero) || numero <= 0) return null;
  return Math.round(m[2].toLowerCase() === "kg" ? numero * 1000 : numero);
}

function precoParaNumero(precoTexto) {
  if (!precoTexto) return null;
  const numero = parseFloat(String(precoTexto).replace("R$", "").trim().replace(/\./g, "").replace(",", "."));
  return Number.isNaN(numero) ? null : numero;
}

/**
 * Só o preço de custo (dropship). O preço de varejo do catálogo público é o do
 * consumidor final: gravá-lo como custo faz o vendedor calcular a margem em
 * cima de um custo inflado. Sem custo confiável, devolve null e o campo não é
 * tocado.
 */
function precoDeCusto(produto) {
  return precoParaNumero(produto.preco_dropship || produto.preco);
}

async function chamarSupabase(url, chave, caminho, opcoes = {}) {
  const resposta = await fetch(`${url}/rest/v1/${caminho}`, {
    ...opcoes,
    headers: {
      apikey: chave,
      Authorization: `Bearer ${chave}`,
      "Content-Type": "application/json",
      ...opcoes.headers,
    },
  });
  const corpoTexto = await resposta.text();
  if (!resposta.ok) {
    throw new Error(`Supabase respondeu ${resposta.status} em ${caminho}: ${corpoTexto.slice(0, 300)}`);
  }
  // "Prefer: return=minimal" responde sem corpo
  if (!corpoTexto) return null;
  return JSON.parse(corpoTexto);
}

/** Os campos que a coleta de hoje tem autoridade para escrever. */
function montarCamposAtuais(produto) {
  const campos = {
    name: produto.nome,
    description: produto.descricao || "",
    category: produto.categoria || "Diversos",
    image_url: produto.imagem || "",
    images: produto.imagens && produto.imagens.length ? produto.imagens : produto.imagem ? [produto.imagem] : [],
  };

  const custo = precoDeCusto(produto);
  if (custo !== null) campos.cost = custo;

  const dimensoes = dimensoesParaNumeros(produto.dimensoes);
  if (dimensoes) Object.assign(campos, dimensoes);

  const pesoEmGramas = pesoParaGramas(produto.peso);
  if (pesoEmGramas !== null) campos.peso_g = pesoEmGramas;

  if (typeof produto.estoque === "number") campos.stock = Math.max(0, produto.estoque);

  // 'disponivel' null quer dizer "a loja não disse": não afirma nada.
  if (produto.disponivel === true) {
    campos.indisponivel_no_fornecedor = false;
  } else if (produto.disponivel === false) {
    campos.indisponivel_no_fornecedor = true;
    // "Indisponível no momento" não vem com número; sem zerar, o produto
    // ficaria com a quantidade da última vez em que teve estoque.
    campos.stock = 0;
  }

  return campos;
}

/** Igualdade tolerante ao que o Postgres devolve (null vs "", "12.50" vs 12.5). */
function mesmoValor(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
  if (typeof a === "number" || typeof b === "number") {
    if (a == null || b == null) return false;
    return Number(a) === Number(b);
  }
  if (typeof a === "boolean" || typeof b === "boolean") return Boolean(a) === Boolean(b);
  return (a ?? "") === (b ?? "");
}

function apenasMudancas(campos, existente) {
  const diferencas = {};
  let mudou = false;
  for (const chave of CAMPOS_COMPARADOS) {
    if (!(chave in campos)) continue;
    if (mesmoValor(campos[chave], existente[chave])) continue;
    diferencas[chave] = campos[chave];
    mudou = true;
  }
  return mudou ? diferencas : null;
}

/** Registra o fim da rodada. Nunca derruba a sincronização. */
export async function registrarRodada(mensagem, detalhes, registroId = null) {
  const url = urlDoProjeto();
  const chave = chaveSecreta();
  if (!url || !chave) return;
  try {
    if (registroId) {
      await chamarSupabase(url, chave, `sync_runs?id=eq.${registroId}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ mensagem, detalhes }),
      });
      return;
    }
    await chamarSupabase(url, chave, "sync_runs", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ contexto: "ms-digital-sync", mensagem, detalhes }),
    });
  } catch {
    // sem registro é ruim, mas o catálogo já foi gravado
  }
}

/**
 * Marca que a rodada começou, antes do trabalho pesado. Se a função estourar o
 * tempo no meio, essa linha parada em "começou" mostra que o cron disparou e
 * não terminou (diferente de nem ter disparado).
 */
export async function registrarInicio() {
  const url = urlDoProjeto();
  const chave = chaveSecreta();
  if (!url || !chave) return null;
  try {
    const linhas = await chamarSupabase(url, chave, "sync_runs", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        contexto: "ms-digital-sync",
        mensagem: "Sincronização começou",
        detalhes: { comecou_em: new Date().toISOString() },
      }),
    });
    return linhas?.[0]?.id ?? null;
  } catch {
    return null;
  }
}

export async function salvarNoSupabase(produtos, opcoes = {}) {
  // Só desligue em teste com amostra pequena: numa amostra, todo produto fora
  // dela seria marcado como indisponível por engano.
  const marcarIndisponiveis = opcoes.marcarIndisponiveis !== false;
  const url = urlDoProjeto();
  const chave = chaveSecreta();
  if (!url || !chave) {
    return { gravado: false, motivo: "SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY não configurados" };
  }

  const existentes = await chamarSupabase(
    url,
    chave,
    `${TABELA}?fornecedor=eq.${encodeURIComponent(FORNECEDOR)}` +
      "&select=id,name,fornecedor_produto_id,indisponivel_no_fornecedor,description,category,image_url,images,cost,stock,altura_cm,largura_cm,comprimento_cm,peso_g,estoque_manual,custo_manual,entregue_por"
  );

  const mapaPorId = new Map();
  const mapaPorNome = new Map();
  for (const linha of existentes) {
    if (linha.fornecedor_produto_id) mapaPorId.set(String(linha.fornecedor_produto_id), linha);
    mapaPorNome.set(chaveDoNome(linha.name), linha);
  }

  const idsHoje = new Set();
  const nomesHoje = new Set();
  const novos = [];
  const atualizacoes = [];
  const jaUsadas = new Set();
  let semMudanca = 0;
  let novosSemCusto = 0;

  for (const produto of produtos) {
    if (!produto.nome) continue;

    const produtoId = produto.id != null ? String(produto.id) : null;
    if (produtoId) idsHoje.add(produtoId);
    nomesHoje.add(chaveDoNome(produto.nome));

    let existente = (produtoId && mapaPorId.get(produtoId)) || mapaPorNome.get(chaveDoNome(produto.nome));
    // Se o nome casou com uma linha que já é de OUTRO id do site, são produtos
    // diferentes com o mesmo nome: trata como novo.
    if (existente && produtoId && existente.fornecedor_produto_id && existente.fornecedor_produto_id !== produtoId) {
      existente = null;
    }
    // Duas entradas da coleta nunca atualizam a mesma linha.
    if (existente && jaUsadas.has(existente.id)) existente = null;

    // Produto de entrega propria: a loja da MS Digital nao manda mais nele.
    if (existente && existente.entregue_por && existente.entregue_por !== "MS Digital") {
      jaUsadas.add(existente.id);
      continue;
    }

    const campos = montarCamposAtuais(produto);
    // O fornecedor ajustou à mão no Portal: a loja não manda mais nesse campo
    // até ele clicar em "Voltar a seguir a MS Digital".
    if (existente?.estoque_manual) {
      delete campos.stock;
      delete campos.indisponivel_no_fornecedor;
    }
    if (existente?.custo_manual) delete campos.cost;

    if (existente) {
      jaUsadas.add(existente.id);
      const diferencas = apenasMudancas(campos, existente);
      const precisaGravarId = produtoId && !existente.fornecedor_produto_id;
      if (!diferencas && !precisaGravarId) {
        semMudanca += 1;
        continue;
      }
      const payload = { ...(diferencas ?? {}) };
      if (precisaGravarId) payload.fornecedor_produto_id = produtoId;
      atualizacoes.push({ id: existente.id, campos: payload });
      continue;
    }

    const custo = precoDeCusto(produto);
    if (custo === null) novosSemCusto += 1;

    novos.push({
      fornecedor: FORNECEDOR,
      fornecedor_produto_id: produtoId,
      stock: 0,
      cost: 0,
      indisponivel_no_fornecedor: produto.disponivel === false,
      ...campos,
      // depois de 'campos' de propósito: produto novo sem custo nunca entra ativo
      active: custo !== null,
    });
  }

  // A mesma página da loja pode listar um produto duas vezes: o índice único
  // (fornecedor, fornecedor_produto_id) recusaria o lote inteiro.
  const vistos = new Set();
  const novosUnicos = novos.filter((n) => {
    if (!n.fornecedor_produto_id) return true;
    if (vistos.has(n.fornecedor_produto_id)) return false;
    vistos.add(n.fornecedor_produto_id);
    return true;
  });

  let criados = 0;
  if (novosUnicos.length) {
    // As linhas novas não têm todas as mesmas colunas (medida que a coleta não
    // leu fica de fora). 'columns' com a união + 'missing=default' faz o banco
    // usar o padrão da coluna em vez de gravar null onde faltou.
    const colunas = [...new Set(novosUnicos.flatMap((n) => Object.keys(n)))];
    await chamarSupabase(url, chave, `${TABELA}?columns=${colunas.join(",")}`, {
      method: "POST",
      headers: { Prefer: "return=minimal,missing=default" },
      body: JSON.stringify(novosUnicos),
    });
    criados = novosUnicos.length;
  }

  let erroAtualizacao = 0;
  await mapComLimite(atualizacoes, CONCORRENCIA_GRAVACAO, async ({ id, campos }) => {
    try {
      await chamarSupabase(url, chave, `${TABELA}?id=eq.${id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify(campos),
      });
    } catch {
      erroAtualizacao++;
    }
  });

  let sumiram = [];
  let erroSumidos = 0;
  // Trava: se a leitura do site do fornecedor veio incompleta (menos da metade
  // dos produtos que já estão no banco), não marca nada como indisponível.
  // Em 18/12/2026 a leitura trouxe só 3 produtos e escondeu 470 do catálogo.
  const leituraIncompleta = existentes.length >= 20 && produtos.length < existentes.length * 0.5;
  if (marcarIndisponiveis && !leituraIncompleta) {
    sumiram = existentes.filter((p) => {
      if (p.entregue_por && p.entregue_por !== "MS Digital") return false;
      if (p.indisponivel_no_fornecedor) return false;
      if (p.estoque_manual) return false;
      if (p.fornecedor_produto_id && idsHoje.has(String(p.fornecedor_produto_id))) return false;
      if (p.fornecedor_produto_id) return true;
      return !nomesHoje.has(chaveDoNome(p.name));
    });
    await mapComLimite(sumiram, CONCORRENCIA_GRAVACAO, async (p) => {
      try {
        await chamarSupabase(url, chave, `${TABELA}?id=eq.${p.id}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ indisponivel_no_fornecedor: true }),
        });
      } catch {
        erroSumidos++;
      }
    });
  }

  return {
    gravado: true,
    no_banco_antes: existentes.length,
    criados,
    criados_sem_preco_de_custo: novosSemCusto,
    atualizados: atualizacoes.length - erroAtualizacao,
    sem_mudanca: semMudanca,
    marcados_indisponiveis: sumiram.length - erroSumidos,
    ...(leituraIncompleta ? { trava_leitura_incompleta: `vieram ${produtos.length} de ${existentes.length}; nada foi marcado como indisponível` } : {}),
    erros: erroAtualizacao + erroSumidos,
  };
}
