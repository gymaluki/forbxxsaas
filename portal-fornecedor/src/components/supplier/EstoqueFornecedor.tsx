import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Boxes,
  Check,
  Loader2,
  PackageSearch,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';

interface ProdutoDoFornecedor {
  id: string;
  nome: string;
  imagem: string | null;
  preco: number;
  estoque: number;
  ativo: boolean;
  /** O fornecedor marcou que não tem este produto. */
  indisponivel: boolean;
}

/** Abaixo disto o produto ainda vende, mas já merece um aviso na tela. */
const ACABANDO = 5;

/**
 * O fornecedor conta o próprio estoque.
 *
 * O Forboox nunca soube quanto o fornecedor tem, e o vendedor só descobria que
 * um produto acabou quando o pedido já estava pago no Mercado Livre — com a
 * punição do marketplace caindo sobre ele. Quem sabe é o fornecedor, então é
 * ele quem conta.
 *
 * O vendedor continua sem ver número nenhum. A única coisa que muda do lado
 * dele é que produto zerado some do catálogo.
 */
export default function EstoqueFornecedor() {
  const [produtos, setProdutos] = useState<ProdutoDoFornecedor[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState('');

  const [controlaEstoque, setControlaEstoque] = useState(false);
  const [salvandoControle, setSalvandoControle] = useState(false);

  /** Id do produto sendo gravado, e o que acabou de ser gravado. */
  const [salvandoId, setSalvandoId] = useState<string | null>(null);
  const [salvoId, setSalvoId] = useState<string | null>(null);

  /**
   * O que está digitado em cada campo.
   *
   * Fica separado da lista porque enquanto a pessoa digita "1" para chegar em
   * "12" o valor é inválido, e escrever isso na lista faria a linha piscar
   * "fora do catálogo" no meio da digitação.
   */
  const [rascunho, setRascunho] = useState<Record<string, string>>({});

  /**
   * O preço em edição.
   *
   * Fica fechado até alguém clicar: a tela é de contagem de estoque, e um
   * campo de preço sempre aberto em toda linha convida ao erro de digitação
   * no produto errado.
   */
  const [editandoPreco, setEditandoPreco] = useState<string | null>(null);
  const [precoRascunho, setPrecoRascunho] = useState<Record<string, string>>({});

  /**
   * Busca por nome.
   *
   * Catálogo de fornecedor passa de cem itens rápido, e contar estoque é ir
   * atrás de UM produto de cada vez — com a caixa na mão, não rolando a tela.
   */
  const [busca, setBusca] = useState('');

  /** Mostrar só o que ainda não tem preço — a fila de trabalho dele. */
  const [soSemPreco, setSoSemPreco] = useState(false);

  /** Cadastro de produto novo, fechado até alguém pedir. */
  const [cadastrando, setCadastrando] = useState(false);
  const [salvandoNovo, setSalvandoNovo] = useState(false);
  const [novo, setNovo] = useState({
    nome: '',
    preco: '',
    estoque: '',
    categoria: '',
    descricao: '',
    imagem: '',
  });

  const cadastrar = async () => {
    setSalvandoNovo(true);
    setErro('');

    const { data, error } = await supabase.rpc('fornecedor_cadastra_produto', {
      p_nome: novo.nome,
      p_preco: Number(novo.preco.replace(',', '.')) || 0,
      p_estoque: Number(novo.estoque) || 0,
      p_categoria: novo.categoria || null,
      p_descricao: novo.descricao || null,
      p_imagem: novo.imagem || null,
    });

    setSalvandoNovo(false);

    const resposta = data as { ok?: boolean; erro?: string } | null;

    if (error || !resposta?.ok) {
      setErro(error?.message ?? resposta?.erro ?? 'Não foi possível cadastrar.');
      return;
    }

    setNovo({ nome: '', preco: '', estoque: '', categoria: '', descricao: '', imagem: '' });
    setCadastrando(false);
    carregar();
  };

  /**
   * A lista depois da busca.
   *
   * Sem acento e sem maiúscula: quem procura "lanterna" não deve depender de
   * ter digitado igual a quem cadastrou.
   */
  const simplificar = (texto: string) =>
    texto
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .trim();

  /**
   * Quantos ainda esperam preço.
   *
   * Enquanto o login na loja não volta, a sincronização traz nome, foto e
   * estoque — e nenhum preço. Produto assim fica fora do catálogo até alguém
   * digitar o valor, e achá-los no meio de novecentos é o trabalho que o
   * atalho abaixo elimina.
   */
  const semPreco = produtos.filter((produto) => Number(produto.preco) <= 0).length;

  const visiveis = produtos.filter((produto) => {
    if (soSemPreco && Number(produto.preco) > 0) {
      return false;
    }

    if (!busca.trim()) {
      return true;
    }

    return simplificar(produto.nome).includes(simplificar(busca));
  });

  const carregar = async () => {
    setCarregando(true);
    setErro('');

    const [produtosResposta, fornecedorResposta] = await Promise.all([
      supabase.rpc('fornecedor_meus_produtos'),
      supabase
        .from('suppliers')
        .select('controla_estoque')
        .eq('auth_user_id', (await supabase.auth.getUser()).data.user?.id ?? '')
        .maybeSingle<{ controla_estoque: boolean }>(),
    ]);

    setCarregando(false);

    if (produtosResposta.error) {
      setErro(`Não foi possível carregar seus produtos: ${produtosResposta.error.message}`);
      return;
    }

    const lista = (produtosResposta.data as ProdutoDoFornecedor[]) || [];

    setProdutos(lista);
    setControlaEstoque(Boolean(fornecedorResposta.data?.controla_estoque));

    const inicial: Record<string, string> = {};
    lista.forEach((produto) => {
      inicial[produto.id] = String(produto.estoque);
    });
    setRascunho(inicial);
  };

  useEffect(() => {
    carregar();
  }, []);

  const gravar = async (produto: ProdutoDoFornecedor, valor: string) => {
    const quantidade = Math.max(0, Math.floor(Number(valor)));

    if (!Number.isFinite(quantidade) || quantidade === produto.estoque) {
      // Nada mudou, ou o campo ficou vazio. Devolve o número que estava lá em
      // vez de gravar lixo.
      setRascunho((atual) => ({ ...atual, [produto.id]: String(produto.estoque) }));
      return;
    }

    setSalvandoId(produto.id);
    setErro('');

    const { data, error } = await supabase.rpc('fornecedor_ajusta_estoque', {
      p_produto: produto.id,
      p_quantidade: quantidade,
    });

    setSalvandoId(null);

    if (error) {
      setErro(`Não foi possível salvar: ${error.message}`);
      setRascunho((atual) => ({ ...atual, [produto.id]: String(produto.estoque) }));
      return;
    }

    const gravado = Number(data ?? quantidade);

    setProdutos((atuais) =>
      atuais.map((item) =>
        item.id === produto.id
          ? { ...item, estoque: gravado, indisponivel: gravado === 0 }
          : item
      )
    );
    setRascunho((atual) => ({ ...atual, [produto.id]: String(gravado) }));

    setSalvoId(produto.id);
    window.setTimeout(() => setSalvoId((atual) => (atual === produto.id ? null : atual)), 1600);
  };

  /**
   * O fornecedor corrige o próprio preço de custo.
   *
   * O preço vinha só da sincronização do catálogo, que depende de login na
   * loja da MS Digital — e esse login não sobe na Vercel. Resultado: produto
   * novo ficava "aguardando preço" e reajuste de produto antigo nunca chegava.
   * Quem sabe o preço é ele.
   */
  const gravarPreco = async (produto: ProdutoDoFornecedor, valor: string) => {
    const preco = Number(String(valor).replace(',', '.'));

    setEditandoPreco(null);

    if (!Number.isFinite(preco) || preco <= 0 || preco === Number(produto.preco)) {
      // Campo vazio, lixo digitado, ou o mesmo preço de antes.
      return;
    }

    setSalvandoId(produto.id);
    setErro('');

    const { data, error } = await supabase.rpc('fornecedor_define_preco', {
      p_produto_id: produto.id,
      p_preco: preco,
    });

    setSalvandoId(null);

    const resposta = data as { ok?: boolean; erro?: string } | null;

    if (error || !resposta?.ok) {
      setErro(error?.message ?? resposta?.erro ?? 'Não foi possível salvar o preço.');
      return;
    }

    // `voltou_ao_catalogo` só vem true quando o produto estava fora por não
    // ter preço. Produto que o admin desativou por outro motivo continua fora.
    const voltou = Boolean((resposta as { voltou_ao_catalogo?: boolean }).voltou_ao_catalogo);

    setProdutos((atuais) =>
      atuais.map((item) =>
        item.id === produto.id ? { ...item, preco, ativo: item.ativo || voltou } : item
      )
    );

    setSalvoId(produto.id);
    window.setTimeout(() => setSalvoId((atual) => (atual === produto.id ? null : atual)), 1600);
  };

  /**
   * "Esse eu não tenho" — um produto só, sem ligar o controle.
   *
   * É o caso mais comum: acabou um item e o fornecedor quer tirá-lo do
   * catálogo hoje, sem se comprometer a manter número de todos os outros.
   */
  const alternarDisponibilidade = async (produto: ProdutoDoFornecedor) => {
    const voltando = produto.indisponivel;

    setSalvandoId(produto.id);
    setErro('');

    const { error } = await supabase.rpc('fornecedor_define_disponibilidade', {
      p_produto: produto.id,
      p_disponivel: voltando,
    });

    setSalvandoId(null);

    if (error) {
      setErro(`Não foi possível salvar: ${error.message}`);
      return;
    }

    // Voltando ao catálogo, o banco garante ao menos uma unidade — senão o
    // produto sumiria de novo na hora para quem tem o controle ligado.
    const estoque = voltando ? Math.max(1, produto.estoque) : 0;

    setProdutos((atuais) =>
      atuais.map((item) =>
        item.id === produto.id ? { ...item, indisponivel: !voltando, estoque } : item
      )
    );
    setRascunho((atual) => ({ ...atual, [produto.id]: String(estoque) }));

    setSalvoId(produto.id);
    window.setTimeout(() => setSalvoId((atual) => (atual === produto.id ? null : atual)), 1600);
  };

  const alternarControle = async () => {
    setSalvandoControle(true);
    setErro('');

    const { error } = await supabase.rpc('fornecedor_define_controle_estoque', {
      p_ativo: !controlaEstoque,
    });

    setSalvandoControle(false);

    if (error) {
      setErro(`Não foi possível alterar: ${error.message}`);
      return;
    }

    setControlaEstoque((atual) => !atual);
  };

  const formatarPreco = (valor: number) =>
    new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
      Number(valor || 0)
    );

  const foraDoCatalogo = produtos.filter((produto) => produto.indisponivel).length;

  if (carregando) {
    return (
      <div className="py-20 text-center">
        <Loader2 className="w-8 h-8 text-slate-600 animate-spin mx-auto" />
        <p className="text-slate-400 mt-4">Carregando seus produtos...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {erro && (
        <div className="flex items-start gap-3 rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3">
          <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
          <p className="text-sm text-red-300">{erro}</p>
        </div>
      )}

      {/* A chave. Enquanto está desligada os números são só anotação — dá para
          contar tudo com calma antes de deixar a regra valer. */}
      <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-5">
        <div className="flex flex-col sm:flex-row sm:items-center gap-4 justify-between">
          <div className="min-w-0">
            <p className="font-semibold text-white flex items-center gap-2">
              <Boxes className="w-4 h-4 text-gold" aria-hidden="true" />
              Controle de estoque
            </p>

            <p className="text-sm text-slate-400 mt-1 leading-relaxed max-w-xl">
              {controlaEstoque
                ? 'Ligado. Produto zerado sai do catálogo e ninguém consegue anunciar. Volta sozinho quando você repõe.'
                : 'Desligado. As quantidades ficam só como anotação. Para tirar um produto do catálogo sem ligar isto, use "Não tenho" na linha dele.'}
            </p>
          </div>

          {/* No Forboox o estoque é sempre controlado: vem da MS Digital duas vezes por dia. Sem a chave de desligar. */}
        </div>

        {foraDoCatalogo > 0 && (
          <p className="text-sm text-amber-300/90 mt-4">
            {foraDoCatalogo} produto(s) estão fora do catálogo agora por falta de
            estoque.
          </p>
        )}
      </div>

      {/* Busca e cadastro andam juntos: quem não acha o produto costuma ser
          quem precisa cadastrá-lo. */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search
            className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />

          <input
            value={busca}
            onChange={(evento) => setBusca(evento.target.value)}
            onKeyDown={(evento) => {
              if (evento.key === 'Escape') setBusca('');
            }}
            placeholder="Buscar produto pelo nome"
            className="w-full rounded-xl border border-white/10 bg-white/[0.02] pl-9 pr-10 py-2.5 text-sm text-white placeholder:text-slate-500"
          />

          {/* Apagar letra por letra é o que ele estava fazendo entre uma busca
              e outra, e são dezenas por dia. */}
          {busca && (
            <button
              type="button"
              onClick={() => setBusca('')}
              aria-label="Limpar busca"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-white/5 hover:text-white"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* A fila de precificação, num clique. A lista já vem do mais novo
            para o mais antigo, então o que entrou hoje fica no topo dela. */}
        {semPreco > 0 && (
          <button
            type="button"
            onClick={() => setSoSemPreco((ligado) => !ligado)}
            aria-pressed={soSemPreco}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-colors ${
              soSemPreco
                ? 'bg-amber-400 text-navy-900'
                : 'border border-amber-400/30 text-amber-300 hover:bg-amber-400/10'
            }`}
          >
            {soSemPreco ? 'Mostrar todos' : `Aguardando preço (${semPreco})`}
          </button>
        )}

        <button
          type="button"
          onClick={() => setCadastrando((aberto) => !aberto)}
          className="inline-flex items-center gap-2 rounded-xl bg-gold px-4 py-2.5 text-sm font-semibold text-navy-900 transition-opacity hover:opacity-90"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          {cadastrando ? 'Cancelar' : 'Novo produto'}
        </button>
      </div>

      {cadastrando && (
        <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-5 space-y-3">
          <p className="font-semibold text-white">Cadastrar produto</p>

          <p className="text-sm text-slate-400 leading-relaxed">
            O preço é o seu, de custo — o de venda cada vendedor define ao
            publicar. Assim que salvar, o produto aparece no catálogo deles.
          </p>

          <input
            value={novo.nome}
            onChange={(evento) => setNovo({ ...novo, nome: evento.target.value })}
            placeholder="Nome do produto"
            className="w-full rounded-lg border border-white/10 bg-navy-900 px-3 py-2 text-sm text-white placeholder:text-slate-500"
          />

          <div className="grid gap-3 sm:grid-cols-3">
            <input
              value={novo.preco}
              onChange={(evento) => setNovo({ ...novo, preco: evento.target.value })}
              placeholder="Preço de custo"
              inputMode="decimal"
              className="rounded-lg border border-white/10 bg-navy-900 px-3 py-2 text-sm text-white placeholder:text-slate-500"
            />

            <input
              value={novo.estoque}
              onChange={(evento) => setNovo({ ...novo, estoque: evento.target.value })}
              placeholder="Quantidade"
              inputMode="numeric"
              className="rounded-lg border border-white/10 bg-navy-900 px-3 py-2 text-sm text-white placeholder:text-slate-500"
            />

            <input
              value={novo.categoria}
              onChange={(evento) => setNovo({ ...novo, categoria: evento.target.value })}
              placeholder="Categoria"
              className="rounded-lg border border-white/10 bg-navy-900 px-3 py-2 text-sm text-white placeholder:text-slate-500"
            />
          </div>

          <input
            value={novo.imagem}
            onChange={(evento) => setNovo({ ...novo, imagem: evento.target.value })}
            placeholder="Link da foto (opcional)"
            className="w-full rounded-lg border border-white/10 bg-navy-900 px-3 py-2 text-sm text-white placeholder:text-slate-500"
          />

          <textarea
            value={novo.descricao}
            onChange={(evento) => setNovo({ ...novo, descricao: evento.target.value })}
            placeholder="Descrição (opcional) — medidas, material, o que vem na caixa"
            rows={3}
            className="w-full rounded-lg border border-white/10 bg-navy-900 px-3 py-2 text-sm text-white placeholder:text-slate-500 leading-relaxed"
          />

          <button
            type="button"
            onClick={cadastrar}
            disabled={salvandoNovo || !novo.nome.trim() || !novo.preco.trim()}
            className="inline-flex items-center gap-2 rounded-xl bg-gold px-5 py-2.5 text-sm font-semibold text-navy-900 transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {salvandoNovo && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            {salvandoNovo ? 'Salvando...' : 'Cadastrar'}
          </button>
        </div>
      )}

      {visiveis.length === 0 ? (
        <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-12 text-center">
          <PackageSearch className="w-8 h-8 text-slate-600 mx-auto" aria-hidden="true" />

          <p className="text-slate-400 mt-4 max-w-md mx-auto leading-relaxed">
            {produtos.length === 0
              ? 'Nenhum produto seu está no catálogo do Forboox ainda. Cadastre pelo botão acima e ele aparece para os vendedores.'
              : `Nenhum produto com "${busca}". Confira o nome, ou cadastre como novo.`}
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {visiveis.map((produto) => {
            const fora = produto.indisponivel;
            const acabando = !fora && produto.estoque > 0 && produto.estoque <= ACABANDO;

            return (
              <li
                key={produto.id}
                className="rounded-2xl border border-white/10 bg-white/[0.02] p-4 flex flex-col sm:flex-row sm:items-center gap-4"
              >
                <div className="flex items-center gap-4 min-w-0 flex-1">
                  {produto.imagem ? (
                    <img
                      src={produto.imagem}
                      alt=""
                      className="w-12 h-12 rounded-xl object-cover bg-white/5 shrink-0"
                    />
                  ) : (
                    <div className="w-12 h-12 rounded-xl bg-white/5 shrink-0" />
                  )}

                  <div className="min-w-0">
                    <p className="text-white font-medium truncate">{produto.nome}</p>

                    <p className="text-sm text-slate-400 mt-0.5">
                      {/* Preço zero não é preço: é produto que entrou pela
                          sincronização do catálogo e ainda não foi precificado.
                          Mostrar "R$ 0,00" fazia o fornecedor ler como erro —
                          e ele reclamou disso em 22/09.

                          Clicar no preço abre o campo: é assim que ele corrige
                          um reajuste sem esperar a sincronização, que hoje não
                          traz preço nenhum. */}
                      {editandoPreco === produto.id ? (
                        <span className="inline-flex items-center gap-1.5">
                          <span className="text-slate-500">R$</span>

                          <label className="sr-only" htmlFor={`preco-${produto.id}`}>
                            Preço de custo de {produto.nome}
                          </label>

                          <input
                            id={`preco-${produto.id}`}
                            type="text"
                            inputMode="decimal"
                            autoFocus
                            value={precoRascunho[produto.id] ?? ''}
                            onChange={(evento) =>
                              setPrecoRascunho((atual) => ({
                                ...atual,
                                [produto.id]: evento.target.value,
                              }))
                            }
                            onBlur={(evento) => gravarPreco(produto, evento.target.value)}
                            onKeyDown={(evento) => {
                              if (evento.key === 'Enter') evento.currentTarget.blur();
                              if (evento.key === 'Escape') setEditandoPreco(null);
                            }}
                            className="w-24 rounded-lg border border-white/10 bg-navy-900/60 px-2.5 py-1 text-white font-mono tabular-nums focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/50"
                          />
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setEditandoPreco(produto.id);
                            setPrecoRascunho((atual) => ({
                              ...atual,
                              [produto.id]:
                                Number(produto.preco) > 0
                                  ? String(produto.preco).replace('.', ',')
                                  : '',
                            }));
                          }}
                          className="underline decoration-dotted underline-offset-4 transition-colors hover:text-white"
                        >
                          {Number(produto.preco) > 0 ? (
                            formatarPreco(produto.preco)
                          ) : (
                            <span className="text-amber-300/90">aguardando preço · informar</span>
                          )}
                        </button>
                      )}

                      {fora && <span className="ml-2 text-red-400">· fora do catálogo</span>}

                      {controlaEstoque && acabando && (
                        <span className="ml-2 text-amber-300/90">· acabando</span>
                      )}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <label className="sr-only" htmlFor={`estoque-${produto.id}`}>
                    Quantidade de {produto.nome}
                  </label>

                  <input
                    id={`estoque-${produto.id}`}
                    type="number"
                    min="0"
                    inputMode="numeric"
                    value={rascunho[produto.id] ?? ''}
                    onChange={(evento) =>
                      setRascunho((atual) => ({ ...atual, [produto.id]: evento.target.value }))
                    }
                    onBlur={(evento) => gravar(produto, evento.target.value)}
                    onKeyDown={(evento) => {
                      if (evento.key === 'Enter') {
                        evento.currentTarget.blur();
                      }
                    }}
                    disabled={salvandoId === produto.id}
                    className="w-24 rounded-xl border border-white/10 bg-navy-900/60 px-3 py-2.5 text-white text-center font-mono tabular-nums focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/50 disabled:opacity-50"
                  />

                  {/* Serve sozinho, sem o controle ligado: é o fornecedor
                      dizendo "esse eu não tenho" para um produto só. */}
                  <button
                    type="button"
                    onClick={() => alternarDisponibilidade(produto)}
                    disabled={salvandoId === produto.id}
                    className={`whitespace-nowrap rounded-xl px-3 py-2.5 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/50 disabled:opacity-40 ${
                      fora
                        ? 'bg-gold text-navy-900 hover:opacity-90'
                        : 'border border-white/10 text-slate-300 hover:bg-white/5 hover:text-white'
                    }`}
                  >
                    {fora ? 'Voltei a ter' : 'Não tenho'}
                  </button>

                  <span className="w-5 shrink-0" aria-live="polite">
                    {salvandoId === produto.id && (
                      <Loader2 className="w-4 h-4 text-slate-400 animate-spin" aria-hidden="true" />
                    )}

                    {salvoId === produto.id && salvandoId !== produto.id && (
                      <Check className="w-4 h-4 text-green-400" aria-label="Salvo" />
                    )}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
