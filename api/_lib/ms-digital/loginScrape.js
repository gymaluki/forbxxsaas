// Caminho 1 (preferido): loga na loja e usa a API interna dela para pegar
// TODOS os produtos com o preco real de dropship.
//
// O navegador (puppeteer-core + @sparticuz/chromium, que roda em ambiente
// serverless tipo Vercel) e usado SOMENTE para o login e pegar o cookie de
// sessao. A paginacao dos produtos e feita com fetch() puro, em paralelo,
// pra caber no tempo limite de uma funcao serverless.

import { htmlParaTexto, extrairCamposTexto, extrairDescricaoBreve, normalizarPeso } from "./parse.js";
import { mapComLimite } from "./concurrency.js";

// Qual CD da MS Digital ler: "sp" (padrão) ou "rj". Em dez/2026 o CD SP entrou
// de férias e a loja dele passou a listar só 3 produtos; MSDIGITAL_CD=rj na Vercel
// faz a sincronização ler o CD RJ enquanto isso.
const CD = (process.env.MSDIGITAL_CD || "sp").toLowerCase() === "rj" ? "rj" : "sp";
// A loja do CD RJ tem um id no caminho (dropshippingrj/21968149888); a de SP
// é só o slug. Por isso o caminho é mapeado, não montado só com o CD.
const CAMINHO_LOJA = CD === "rj" ? "dropshippingrj/21968149888" : "dropshippingsp";
const URL_LOJA = `https://msdigitaldrop.com.br/c/${CAMINHO_LOJA}`;
// Testado localmente: a loja parece serializar requisicoes da mesma sessao
// (provavel lock de sessao do CodeIgniter no servidor) -- mais concorrencia
// nao acelera e chegou a piorar. Mantido baixo so para nao desperdicar
// conexoes; o gargalo real e no servidor, nao aqui.
const CONCORRENCIA_PAGINACAO = 4;
const MAX_PAGINAS = 200;

async function clicarPorTexto(page, seletorTag, texto, timeout = 15000) {
  await page.waitForFunction(
    (tag, alvo) => {
      const els = Array.from(document.querySelectorAll(tag));
      return els.some((el) => el.textContent && el.textContent.includes(alvo));
    },
    { timeout },
    seletorTag,
    texto
  );
  await page.evaluate(
    (tag, alvo) => {
      const els = Array.from(document.querySelectorAll(tag));
      const el = els.find((e) => e.textContent && e.textContent.includes(alvo));
      if (el) el.click();
    },
    seletorTag,
    texto
  );
}

async function lancarNavegador() {
  // 'puppeteer-core' + '@sparticuz/chromium' so sao importados aqui dentro
  // (nao no topo do arquivo) para o pacote pesado do chromium nunca ser
  // carregado nos caminhos que nao precisam de navegador.
  const [{ default: puppeteer }, { default: chromium }] = await Promise.all([
    import("puppeteer-core"),
    import("@sparticuz/chromium"),
  ]);
  // O chromium v131 so extraia as bibliotecas de sistema do Chrome (libnss3 e
  // companhia) em Node 20 e 22. Este projeto roda em Node 24, entao o Chrome
  // nunca abria na Vercel -- "Failed to launch the browser process" -- e toda
  // rodada caia no feed publico, sem preco de custo. A v153 reconhece Node 20+.
  //
  // Da v132 em diante 'chromium.defaultViewport' e 'chromium.headless' nao
  // existem mais: o modo passa a ser a string "shell", e o viewport ja e
  // definido logo abaixo com page.setViewport.
  return puppeteer.launch({
    args: await puppeteer.defaultArgs({ args: chromium.args, headless: "shell" }),
    executablePath: await chromium.executablePath(),
    headless: "shell",
  });
}

const AGENTE = "Mozilla/5.0";

/**
 * Login sem navegador nenhum.
 *
 * A tela de login da loja é uma aplicação Vue: não há formulário HTML que o
 * navegador precise preencher. O que ela faz, ao clicar em entrar, é um POST
 * de formulário comum para um endereço de ação que vem escrito na própria
 * página -- e isso o fetch() faz sozinho.
 *
 * POR QUE ISTO EXISTE
 *
 * Subir o Chromium, abrir a página, digitar e esperar a navegação custava
 * mais do que os 40s de orçamento do login. O resultado é que o caminho com
 * login falhava SEMPRE, há 45 dias, e a sincronização caía no feed público --
 * que não tem preço de custo. Os preços do catálogo congelaram aí.
 *
 * O endereço de ação é lido da página a cada rodada, e não fixado aqui: ele
 * tem cara de coisa que muda (hoje é um número de telefone no caminho), e
 * fixá-lo trocaria uma quebra barulhenta por uma silenciosa.
 */
function juntarCookies(pote) {
  return Object.entries(pote)
    .map(([nome, valor]) => `${nome}=${valor}`)
    .join("; ");
}

function guardarCookies(pote, resposta) {
  const linhas =
    typeof resposta.headers.getSetCookie === "function"
      ? resposta.headers.getSetCookie()
      : [resposta.headers.get("set-cookie")].filter(Boolean);

  for (const linha of linhas) {
    const [par] = String(linha).split(";");
    const corte = par.indexOf("=");
    if (corte > 0) pote[par.slice(0, corte).trim()] = par.slice(corte + 1).trim();
  }
}

async function logarPorHttp(email, senha) {
  const pote = {};

  const pagina = await fetch(`${URL_LOJA}/login`, {
    headers: { "User-Agent": AGENTE },
    redirect: "follow",
  });
  guardarCookies(pote, pagina);

  const html = await pagina.text();
  const achado = html.match(/"acao"\s*:\s*"(https:\/\/[^"]+)"/);

  if (!achado) {
    throw new Error("endereco de acao do login nao encontrado na pagina");
  }

  const urlAcao = achado[1];

  const postar = async (dados) => {
    const resposta = await fetch(urlAcao, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "User-Agent": AGENTE,
        "X-Requested-With": "XMLHttpRequest",
        Cookie: juntarCookies(pote),
      },
      body: new URLSearchParams(dados),
    });

    guardarCookies(pote, resposta);

    const texto = await resposta.text();

    try {
      return JSON.parse(texto);
    } catch {
      throw new Error(`login respondeu algo que nao e json (${resposta.status})`);
    }
  };

  // A tela faz esta chamada antes de pedir a senha. Vai junto porque é o que
  // o servidor espera ver na sessão antes do login.
  await postar({ acao: "valida_cliente_login", tipo_login: "email", cliente_email: email });

  const entrada = await postar({
    acao: "cliente_login",
    tipo_login: "email",
    cliente_email: email,
    senha_login: senha,
    codigo_login: senha,
  });

  if (entrada && entrada.sucesso === false) {
    throw new Error(entrada.erro || "login recusado pela loja");
  }

  if (!pote.ci_session) {
    throw new Error("login por http nao devolveu cookie de sessao");
  }

  return pote;
}

async function logarEObterCookies(email, senha) {
  const browser = await lancarNavegador();
  try {
    const page = await browser.newPage();
    // forca layout desktop -- em viewport estreito o site troca pro menu
    // mobile e os links de login mudam de lugar
    await page.setViewport({ width: 1366, height: 900 });
    await page.goto(URL_LOJA, { waitUntil: "networkidle2", timeout: 30000 });
    await new Promise((r) => setTimeout(r, 800));

    try {
      await clicarPorTexto(page, "button", "Compreendo!", 4000);
    } catch {
      // aviso de cookies pode nao aparecer -- nao e um erro
    }

    // "Fazer login" as vezes nao aparece como link separado (varia com o layout) --
    // "Minha Conta" e o ponto de entrada confiavel e leva ao mesmo fluxo de login
    // quando a sessao nao esta autenticada.
    try {
      await clicarPorTexto(page, "a", "Fazer login", 6000);
    } catch {
      await clicarPorTexto(page, "a", "Minha Conta");
    }
    await new Promise((r) => setTimeout(r, 1200));

    await clicarPorTexto(page, "button", "E-mail");
    await new Promise((r) => setTimeout(r, 1200));

    const campoEmail = await page.waitForSelector('input[type="email"], input[placeholder*="mail" i]', {
      timeout: 10000,
    });
    await campoEmail.type(email, { delay: 15 });

    await clicarPorTexto(page, "button", "Continuar com e-mail");
    await new Promise((r) => setTimeout(r, 1200));

    const campoSenha = await page.waitForSelector('input[type="password"]', { timeout: 10000 });
    await campoSenha.type(senha, { delay: 15 });
    await campoSenha.press("Enter");
    await new Promise((r) => setTimeout(r, 2000));

    const cookiesBrutos = await page.cookies();
    const cookies = {};
    for (const c of cookiesBrutos) {
      if (c.domain.includes("msdigitaldrop")) cookies[c.name] = c.value;
    }
    if (!cookies.ci_session) {
      throw new Error("login nao confirmado: cookie de sessao (ci_session) nao encontrado");
    }
    return cookies;
  } finally {
    await browser.close();
  }
}

function cabecalhoCookie(cookies) {
  return Object.entries(cookies)
    .map(([nome, valor]) => `${nome}=${valor}`)
    .join("; ");
}

async function descobrirTokenDaLoja(headersCookie) {
  const resposta = await fetch(URL_LOJA, { headers: { Cookie: headersCookie, "User-Agent": "Mozilla/5.0" } });
  const texto = await resposta.text();
  const m = texto.match(/carregar_produtos\/\d+\/[^/]+\/(\d+)/);
  if (!m) throw new Error("token interno da loja nao encontrado na pagina inicial");
  return m[1];
}

async function buscarPaginaDeProdutos(pagina, token, headersCookie) {
  const url = `${URL_LOJA}/carregar_produtos/${pagina}/todas/${token}`;
  const resposta = await fetch(url, {
    method: "POST",
    headers: { Cookie: headersCookie, "User-Agent": "Mozilla/5.0", "X-Requested-With": "XMLHttpRequest" },
  });
  if (!resposta.ok) return [];
  const dados = await resposta.json();
  return dados.produtos || [];
}

function transformarProdutoLogado(bruto) {
  const produtoId = bruto.id != null ? String(bruto.id) : null;

  let precoDropship = null;
  if (typeof bruto.preco === "number") {
    precoDropship = `R$ ${bruto.preco.toFixed(2).replace(".", ",")}`;
  }

  const descricaoTexto = htmlParaTexto(bruto.descricao);
  const campos = extrairCamposTexto(descricaoTexto);

  const { altura, largura, comprimento } = bruto;
  let dimensoes = altura && largura && comprimento ? `${altura}x${largura}x${comprimento} cm` : null;
  dimensoes = dimensoes || campos.dimensoes;

  let peso = bruto.peso ? normalizarPeso(`${bruto.peso} g`) : null;
  peso = peso || campos.peso;

  const codigoBarras = bruto.cod_barras || campos.codigo_barras || null;
  const descricaoBreve = extrairDescricaoBreve(campos.descricao || descricaoTexto);

  // a API devolve uma lista de caminhos relativos ("produtos/xxx.webp"); monta URLs
  // completas via o CDN de imagens da FacilZap, ja pedindo um tamanho de miniatura
  const imagens = (bruto.imagens || []).map(
    (caminho) => `https://arquivos-cdn.facilzap.app.br/${caminho}?width=600&height=600&quality=85&format=webp`
  );

  // total_estoque e um numero direto na API -- usado pra manter o estoque no Supabase
  // em dia. Quando nao vem (undefined/null), fica null e quem grava no banco sabe
  // que deve deixar o valor que ja estava la, em vez de zerar por engano.
  const estoque = typeof bruto.total_estoque === "number" ? bruto.total_estoque : null;

  // O mesmo par que o feed publico devolve (ver extrairDisponibilidade em
  // publicScrape.js), para os dois caminhos gravarem do mesmo jeito. Aqui a
  // conta e direta: zero unidades e produto que o fornecedor nao tem.
  const disponivel = estoque === null ? null : estoque > 0;

  return {
    id: produtoId,
    nome: bruto.nome || null,
    preco: null,
    preco_dropship: precoDropship,
    categoria: bruto.categoria_nome || null,
    marca: campos.marca,
    modelo: campos.modelo,
    codigo_barras: codigoBarras,
    dimensoes,
    peso,
    descricao: descricaoBreve,
    imagem: imagens[0] || null,
    imagens,
    estoque,
    disponivel,
    url: produtoId ? `${URL_LOJA}/produto/${produtoId}` : null,
    fonte: "login",
  };
}

// Ponto de entrada do caminho 1. Levanta um erro se qualquer etapa falhar
// (login, token, ou nenhum produto encontrado) -- quem chama decide o que
// fazer nesse caso (cair para o caminho 2).
export async function extrairViaLogin(email, senha) {
  if (!email || !senha) {
    throw new Error("MSDIGITAL_EMAIL / MSDIGITAL_SENHA nao configurados");
  }
  /**
   * Tenta sem navegador; se não der, sobe o Chromium como antes.
   *
   * A validação é o token da loja: ele só aparece na página inicial para quem
   * está logado. Um cookie de sessão que não autentica passaria pelo login e
   * só quebraria lá na frente -- aqui ele é pego antes de desistir do
   * navegador.
   */
  const entrar = async () => {
    try {
      const cookies = await logarPorHttp(email, senha);
      const headers = cabecalhoCookie(cookies);
      return { headersCookie: headers, token: await descobrirTokenDaLoja(headers) };
    } catch {
      const cookies = await logarEObterCookies(email, senha);
      const headers = cabecalhoCookie(cookies);
      return { headersCookie: headers, token: await descobrirTokenDaLoja(headers) };
    }
  };

  const { headersCookie, token } = await entrar();

  const produtosBrutos = [];
  let pagina = 1;
  while (pagina <= MAX_PAGINAS) {
    const loteDePaginasParaTestar = Array.from({ length: CONCORRENCIA_PAGINACAO }, (_, i) => pagina + i);
    const lotes = await mapComLimite(loteDePaginasParaTestar, CONCORRENCIA_PAGINACAO, (p) =>
      buscarPaginaDeProdutos(p, token, headersCookie)
    );
    let algumVazio = false;
    for (const lote of lotes) {
      if (lote.length === 0) {
        algumVazio = true;
        break;
      }
      produtosBrutos.push(...lote);
    }
    pagina += CONCORRENCIA_PAGINACAO;
    if (algumVazio) break;
  }

  if (produtosBrutos.length === 0) {
    throw new Error("login funcionou mas nenhum produto foi retornado pela API interna");
  }

  return produtosBrutos.map(transformarProdutoLogado);
}
