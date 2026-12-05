import { createClient } from '@supabase/supabase-js';

/**
 * Cliente do Portal do Fornecedor no Forboox.
 *
 * As telas deste portal são as da FORNEXA, copiadas sem redesenho: o
 * fornecedor é o mesmo nos dois sistemas e já sabe usar. Elas pedem dados com
 * os nomes da FORNEXA; este arquivo é a ponte para o Forboox.
 *
 *  - Tabelas e visões: `pedidos_do_fornecedor`, `suppliers` e
 *    `mensagens_do_fornecedor` viram as visões fx_* (migration 19).
 *  - Funções do banco: as que só existem na FORNEXA foram criadas no Forboox
 *    com a mesma assinatura; as que existem nos dois lados com nome de
 *    parâmetro diferente são acertadas aqui (RENOMEIA).
 *  - Funções do servidor (`functions.invoke`): a FORNEXA usa Edge Functions;
 *    o Forboox, as rotas /api/ml. Aqui uma vira a outra, devolvendo no mesmo
 *    formato (PDF como Blob; erro com context.json() → { error }).
 *
 * Mesmo projeto Supabase e mesma chave do painel: a sessão do login do painel
 * vale aqui também.
 */

const SUPABASE_URL = 'https://hspyoxfncawdjbitfqgc.supabase.co';
const SUPABASE_KEY = 'sb_publishable_fGgcHbjajjI5jq_Sp6b9ow_PEyT1fOt';

const real = createClient(SUPABASE_URL, SUPABASE_KEY);

const TABELAS: Record<string, string> = {
  pedidos_do_fornecedor: 'fx_pedidos_do_fornecedor',
  suppliers: 'fx_suppliers',
  mensagens_do_fornecedor: 'fx_mensagens_do_fornecedor',
};

type Args = Record<string, unknown> | undefined;

const RENOMEIA: Record<string, (a: Record<string, unknown>) => Record<string, unknown>> = {
  fornecedor_relata_problema: ({ p_pedido_id, ...r }) => ({ ...r, p_order_id: p_pedido_id }),
  fornecedor_libera_remetente: ({ p_pedido_id }) => ({ p_order_id: p_pedido_id }),
  fornecedor_define_preco: ({ p_produto_id, ...r }) => ({ ...r, p_produto: p_produto_id }),
  fornecedor_cadastra_produto: ({ p_imagem, ...r }) => ({ ...r, p_foto: p_imagem ?? null }),
  fornecedor_confirma_recebimento: ({ p_order_id }) => ({ p_order_id }),
};

const STATUS: Record<string, string> = {
  novo: 'pending',
  em_separacao: 'separating',
  despachado: 'shipped',
  entregue: 'delivered',
  devolvido: 'delivered',
  cancelado: 'cancelled',
};

function erroComCorpo(mensagem: string, corpo: unknown = { error: mensagem }) {
  return {
    name: 'FunctionsHttpError',
    message: mensagem,
    context: { json: async () => corpo, text: async () => JSON.stringify(corpo) },
  };
}

async function rpc(nome: string, args?: Args) {
  // No Forboox confirmar o recebimento não tem volta: é o que libera a etiqueta.
  if (nome === 'fornecedor_confirma_recebimento' && args && args.p_confirmado === false) {
    return {
      data: { ok: false, erro: 'Recebimento confirmado não pode ser desfeito.' },
      error: { message: 'Recebimento confirmado não pode ser desfeito.' },
    };
  }

  const traduzidos = args && RENOMEIA[nome] ? RENOMEIA[nome](args) : args;
  const resposta = await real.rpc(nome, traduzidos);

  // A busca de venda devolve o status do Forboox; o portal entende o da FORNEXA.
  if (nome === 'fornecedor_busca_venda' && Array.isArray(resposta.data)) {
    resposta.data = resposta.data.map((linha: { status?: string }) => ({
      ...linha,
      status: STATUS[linha.status ?? ''] ?? linha.status,
    }));
  }

  // Funções do Forboox avisam recusa com { ok: false, erro }. Em parte das
  // telas da FORNEXA a função equivalente não devolvia nada e o portal só
  // olha o erro — então a recusa vira erro também.
  const d = resposta.data as { ok?: boolean; erro?: string } | null;
  if (!resposta.error && d && typeof d === 'object' && !Array.isArray(d) && d.ok === false) {
    return { ...resposta, error: { message: d.erro || 'Não foi possível concluir.' } };
  }

  return resposta;
}

async function token() {
  const { data } = await real.auth.getSession();
  return data.session?.access_token ?? '';
}

async function chamarApi(caminho: string, corpo: unknown) {
  const resposta = await fetch(caminho, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await token()}` },
    body: JSON.stringify(corpo ?? {}),
  });
  return resposta;
}

async function emPdf(caminho: string, corpo: unknown) {
  const resposta = await chamarApi(caminho, corpo);
  if (!resposta.ok) {
    const j = await resposta.json().catch(() => ({}));
    const mensagem = (j as { erro?: string }).erro || `Falha (${resposta.status})`;
    return { data: null, error: erroComCorpo(mensagem) };
  }
  return { data: await resposta.blob(), error: null };
}

async function invoke(nome: string, opcoes?: { body?: Record<string, unknown> }) {
  const body = opcoes?.body ?? {};

  switch (nome) {
    case 'supplier-order-label':
      return emPdf('/api/ml/etiqueta', { order_id: body.pedido_id });

    case 'supplier-order-dace':
      return emPdf('/api/ml/dace', { order_id: body.pedido_id });

    case 'supplier-labels-lote':
      return emPdf('/api/ml/etiquetas-lote', { order_ids: body.pedidos });

    case 'supplier-atualizar-envios': {
      const r = await chamarApi('/api/ml/envios', {});
      const j = await r.json().catch(() => ({}));
      return r.ok ? { data: j, error: null } : { data: null, error: erroComCorpo((j as { erro?: string }).erro || 'Falha') };
    }

    case 'comprovante-link': {
      // O arquivo fica no bucket fechado `comprovantes`; o caminho vem da
      // própria lista de pedidos, que só o mostra depois do pagamento.
      const { data: linha } = await real
        .from('fx_pedidos_do_fornecedor')
        .select('comprovante_path')
        .eq('id', body.order_id as number)
        .maybeSingle<{ comprovante_path: string | null }>();
      if (!linha?.comprovante_path) return { data: null, error: erroComCorpo('Sem comprovante.') };
      const { data, error } = await real.storage
        .from('comprovantes')
        .createSignedUrl(linha.comprovante_path, 300);
      return error || !data ? { data: null, error: erroComCorpo('Sem comprovante.') } : { data: { url: data.signedUrl }, error: null };
    }

    default:
      return { data: null, error: erroComCorpo(`Função ${nome} não existe no Forboox.`) };
  }
}

export const supabase = new Proxy(real, {
  get(alvo, prop, receptor) {
    if (prop === 'from') return (tabela: string) => alvo.from(TABELAS[tabela] ?? tabela);
    if (prop === 'rpc') return rpc;
    if (prop === 'functions') return { invoke };
    return Reflect.get(alvo, prop, receptor);
  },
}) as unknown as typeof real;
