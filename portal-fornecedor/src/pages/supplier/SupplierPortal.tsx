import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  CheckCircle,
  FileText,
  Loader2,
  LogOut,
  MapPin,
  MessageSquareWarning,
  PackageSearch,
  Phone,
  RefreshCw,
  Settings,
  Truck,
  User,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import EstoqueFornecedor from '../../components/supplier/EstoqueFornecedor';
import DevolucoesFornecedor from '../../components/supplier/DevolucoesFornecedor';
import RecebimentoFornecedor from '../../components/supplier/RecebimentoFornecedor';
import { fetchSupplierAccount, type SupplierAccount } from '../../lib/supplierAuth';
import MarketplaceBadge from '../../components/ui/marketplace-badge';
import { useTravaScrollDeFundo } from '../../lib/useTravaScrollDeFundo';

type OrderStatus =
  | 'pending'
  | 'sent_to_supplier'
  | 'separating'
  | 'shipped'
  | 'delivered'
  | 'cancelled';

/**
 * Só os campos que o fornecedor precisa para separar e despachar.
 * Preço de venda e lucro pertencem ao vendedor e não entram aqui.
 */
interface SupplierOrder {
  id: string;
  product_name: string;
  product_image_url: string | null;
  quantidade: number | null;
  customer_name: string;
  customer_phone: string | null;
  customer_address: string;
  comprador_documento: string | null;
  supplier_price: number;
  status: OrderStatus;
  tracking_code: string | null;
  etiqueta_url: string | null;
  etiqueta_disponivel: boolean;
  /**
   * O envio no Mercado Livre. Vários pedidos podem dividir o mesmo: é o
   * carrinho, em que o comprador leva mais de um produto na mesma caixa.
   */
  ml_shipment_id?: string | null;
  /** O código de separação que a equipe do fornecedor escreve. */
  codigo_interno?: string | null;
  /** O nome no endereço do vendedor no ML, impresso na etiqueta de devolução. */
  quem_recebe?: string | null;

  /** O código do anúncio no Mercado Livre. É por ele que se acha na prateleira. */
  sku?: string | null;

  /**
   * A devolução deste pedido, quando existe.
   *
   * Mora no card porque foi o que o fornecedor pediu: "no pedido". O pacote
   * que volta encontra o pedido que saiu, sem ninguém procurar.
   */
  devolucao_id?: string | null;
  devolucao_status?: string | null;
  devolucao_motivo?: string | null;
  devolucao_prazo?: string | null;
  devolucao_codigo?: string | null;
  devolucao_tentativas?: number | null;
  /** Como o Mercado Livre classifica o envio. `self_service` é o Flex. */
  ml_logistic_type?: string | null;
  /**
   * O código de autorização de hoje deste vendedor (coletas e devoluções).
   * O motorista da coleta só leva o pacote com ele; quem decide se a venda
   * sai por coleta ou agência é o Mercado Livre, e a etiqueta é a mesma.
   */
  codigo_do_dia_vendedor?: string | null;
  /** A trava de remetente barrou a última tentativa de baixar a etiqueta. */
  etiqueta_barrada?: boolean;
  /** Quando o fornecedor pôs este pedido na prateleira, por decisão dele. */
  reservado_em?: string | null;
  /** Quando ele devolveu ao vendedor o valor de um cancelado já pago. */
  reembolsado_em?: string | null;
  /**
   * Entrega no mesmo dia, pelo Flex do Mercado Livre.
   *
   * Exige cadastro prévio do vendedor na transportadora, e tem corte mais
   * cedo. Sem o selo, o pedido Flex só era descoberto na hora do despacho.
   */
  flex?: boolean;
  /** Flex esperando o vendedor confirmar cadastro na transportadora. */
  flex_sem_cadastro?: boolean;
  /** Quando o fornecedor aprovou o cadastro. É isto que libera a etiqueta. */
  flex_confirmado_em?: string | null;
  /** Declaração do vendedor esperando conferência. */
  flex_declarado_em?: string | null;
  /** Protocolo que o vendedor informou, quando informou. */
  flex_codigo?: string | null;
  vendedor_user_id?: string | null;
  transportadora_nome?: string | null;
  /**
   * Pago, separado e esperando uma etiqueta que não sai.
   *
   * Pedido nesse estado ficava em "Novos", junto com o que acabou de chegar:
   * o fornecedor separava, descobria que a etiqueta não saía, e o pacote
   * voltava para a fila no dia seguinte.
   */
  reservado?: boolean;
  /** Comprador cancelou no marketplace. Independe do andamento interno. */
  cancelado_no_marketplace: boolean;
  /** Já existe chamado aberto deste fornecedor para este pedido. */
  problema_relatado: boolean;
  /** Chamado mais recente do pedido, resolvido ou não. Null se nunca houve. */
  chamado_id: string | null;
  /** Respostas do vendedor posteriores à última vez que o fornecedor leu. */
  respostas_nao_lidas: number;
  /** Quando o vendedor declarou ter repassado o valor. Null = em aberto. */
  pago_em: string | null;
  /** Quando o próprio fornecedor confirmou que o dinheiro chegou. */
  recebimento_confirmado_em: string | null;
  taxa_embalagem: number | null;
  /** O lote de repasse a que este pedido pertence. Nulo em pedido antigo. */
  repasse_id: string | null;
  repasse_txid: string | null;
  repasse_valor: number | null;
  repasse_pedidos: number | null;
  /** Caminho do comprovante no bucket fechado. Nulo quando não há. */
  comprovante_path: string | null;
  /** Endereço e etiqueta estão trancados esperando o pagamento. */
  aguardando_pagamento: boolean;

  /** O que o Mercado Livre respondeu sobre o envio na última consulta. */
  ml_shipment_substatus: string | null;

  /** Quando ele libera a etiqueta, quando o envio está agendado. */
  ml_liberacao_em: string | null;

  /** O Mercado Livre confirmou que esta venda não tem envio. */
  sem_mercado_envios: boolean;
  /** Este fornecedor exige pagamento antes do despacho. */
  exige_pagamento_antecipado: boolean;
  /** Quem vendeu: empresa, ou o nome pessoal quando não houver empresa. */
  vendedor_nome: string | null;
  vendedor_responsavel: string | null;
  vendedor_whatsapp: string | null;
  vendedor_email: string | null;
  marketplace: string;
  created_at: string;
}

interface TicketMessage {
  id: string;
  autor: 'vendedor' | 'fornecedor';
  corpo: string;
  created_at: string;
}

interface Tab {
  id: string;
  label: string;
  /**
   * Decide se o pedido pertence à aba. É função, e não lista de status,
   * porque cancelamento não é um status interno: vem do marketplace e tem
   * precedência sobre onde o pedido estava.
   */
  match: (order: SupplierOrder) => boolean;
  emptyMessage: string;
}

/** Cancelado no marketplace sai de todas as abas de trabalho. */
const emAndamento = (order: SupplierOrder, ...statuses: OrderStatus[]) =>
  !order.cancelado_no_marketplace && statuses.includes(order.status);

/**
 * O que fazer com o pacote, em português.
 *
 * O Mercado Livre devolve `xd_drop_off`, `cross_docking` e companhia, e cada um
 * manda o pacote para um lugar diferente — agência, coleta na porta, ponto de
 * retirada. O fornecedor descobria isso lendo a etiqueta, depois de imprimir.
 */
/** Os motivos de devolução, como o vendedor escolheu ao abrir. */
const MOTIVO_DA_DEVOLUCAO: Record<string, string> = {
  arrependimento: 'arrependimento do comprador',
  nao_entregue: 'não entregue',
  defeito: 'defeito',
  produto_errado: 'produto errado',
  cancelado_flex: 'cancelado (Flex)',
};

const LOGISTICA: Record<string, string> = {
  self_service: 'Flex — entrega no mesmo dia',
  drop_off: 'Correios',
  xd_drop_off: 'Agência ou coleta do Mercado Livre (quem decide é o Mercado Livre)',
  cross_docking: 'O Mercado Livre coleta no seu endereço',
  fulfillment: 'Full — o estoque já está com o Mercado Livre',
};

/**
 * Pedido cancelado, pelas duas origens.
 *
 * No cartão de um cancelado os botões dão lugar ao aviso de cancelamento —
 * inclusive o "Ver conversa". O contador de mensagem não lida continuava
 * somando esses pedidos, e o número ficava aceso para sempre: chamava o
 * fornecedor para uma conversa que ele não tem como abrir.
 */
const foiCancelado = (order: SupplierOrder) =>
  order.cancelado_no_marketplace || order.status === 'cancelled';

/**
 * O que o Mercado Livre ainda não liberou, e o nome disso em português.
 *
 * A liberação tem dois donos. O Forboox responde pelo pagamento; o Mercado
 * Livre, por documento fiscal e janela de coleta.
 */
const TRAVADO_NO_ML: Record<string, string> = {
  invoice_pending: 'Falta a DC-e',
  waiting_for_carrier_authorization: 'Aguardando a transportadora',
  buffered: 'Mercado Livre segurando',
  stale: 'Envio parado no Mercado Livre',
  delivery_failed: 'Entrega falhou',
  fraudulent: 'Bloqueado por suspeita de fraude',
};

/**
 * Dá para despachar este agora?
 *
 * É a pergunta que o fornecedor faz ao correr a lista, e agora ela também
 * decide a ORDEM — por isso saiu de dentro do desenho do cartão e virou
 * função. Em dois lugares, a mesma conta precisa ser a mesma conta: selo
 * verde num cartão que a ordenação tratou como travado seria pior que a
 * bagunça que isto veio resolver.
 */
const prontoParaDespachar = (order: SupplierOrder) =>
  Boolean(order.etiqueta_disponivel) &&
  !order.cancelado_no_marketplace &&
  !(order.ml_shipment_substatus && TRAVADO_NO_ML[order.ml_shipment_substatus]);

/**
 * As abas que ficam na fileira de baixo, no fim da sequência.
 *
 * A fileira de baixo conta a vida do pedido em ordem: aguardando o vendedor,
 * conferir pagamento, confirmado, em separação, enviado. Ler da esquerda para
 * a direita é ler o caminho que o pedido percorre.
 *
 * Em cima ficam os recortes que não são etapa — cancelados, histórico,
 * estoque, devoluções.
 */
const ABAS_DE_ANDAMENTO = ['reservados', 'separacao', 'enviados'];

const tabs: Tab[] = [
  {
    id: 'novos',
    label: 'Novos',
    // `pending` entra aqui porque é o status com que a venda nasce ao vir do
    // Mercado Livre. Sem isso o pedido só apareceria depois de o vendedor
    // liberar um por um, que é justamente o passo manual a ser eliminado.
    // Reservado sai daqui de propósito: é pedido que já foi separado e está
    // esperando etiqueta. Misturado com o que acabou de chegar, ele era
    // separado de novo todo dia.
    match: (order) =>
      emAndamento(order, 'pending', 'sent_to_supplier') && !order.reservado,
    emptyMessage: 'Nenhum pedido novo agora. Assim que uma venda chegar, ela aparece aqui.',
  },
  {
    id: 'reservados',
    label: 'Reservados',
    // Separar tira da prateleira: quem já está sendo separado pertence à aba
    // seguinte, mesmo com a marca de reserva ainda posta. Sem isto o pedido
    // reservado some ao ser marcado como "estou separando" — fica preso aqui,
    // porque a aba de separação esconde o que está reservado.
    match: (order) => Boolean(order.reservado) && order.status !== 'separating',
    emptyMessage:
      'Nenhum pedido reservado. Reserve em Confirmados, depois de separar a mercadoria — nada entra aqui sozinho.',
  },
  {
    id: 'separacao',
    label: 'Em separação',
    match: (order) => emAndamento(order, 'separating'),
    emptyMessage: 'Nenhum pedido em separação.',
  },
  {
    id: 'enviados',
    label: 'Enviados',
    match: (order) => emAndamento(order, 'shipped'),
    emptyMessage: 'Nenhum pedido enviado ainda.',
  },
  {
    id: 'cancelados',
    label: 'Cancelados',
    // Duas origens: cancelamento no marketplace, e o status interno, que hoje
    // nenhuma tela grava mas continua previsto.
    //
    // Cancelado com devolução aparece aqui também, e não só em Devoluções.
    //
    // Tirá-lo daqui parecia organização: o pacote voltando tem aba própria,
    // com código de autorização e prazo. Mas o fornecedor procura pedido
    // cancelado em Cancelados — foi onde ele viu da última vez — e o pedido
    // simplesmente não estava em lugar nenhum que ele soubesse olhar.
    // Aparecer nas duas, com o aviso dizendo onde fica o resto, custa uma
    // linha repetida e evita um pedido "sumido".
    match: (order) => order.cancelado_no_marketplace || order.status === 'cancelled',
    emptyMessage: 'Nenhum pedido cancelado.',
  },
  {
    id: 'historico',
    label: 'Histórico',
    match: (order) => emAndamento(order, 'delivered'),
    emptyMessage: 'Nenhum pedido entregue ainda.',
  },
];

/**
 * De quanto em quanto tempo o portal procura pedido novo. Quarenta e cinco
 * segundos é curto o bastante para o fornecedor perceber a venda logo, e longo
 * o bastante para não pesar: é uma consulta a cada minuto por aba aberta.
 */
const INTERVALO_VERIFICACAO = 45000;

const formatCurrency = (value: number) =>
  `R$ ${Number(value || 0).toFixed(2).replace('.', ',')}`;

const formatDate = (value: string) =>
  new Date(value).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

/**
 * O código de autorização de hoje do vendedor deste pedido.
 *
 * Quem decide se a venda sai por coleta ou agência é o Mercado Livre, e a
 * etiqueta das duas é idêntica. Então o código fica à mão em todo pedido que
 * vai sair: na coleta, o motorista mostra um QR e pede o código; na agência,
 * ele só não é usado. Sem código, o aviso já traz o WhatsApp do vendedor.
 */
function ColetaDoPedido({ order }: { order: SupplierOrder }) {
  const vaiSair = ['pending', 'separating'].includes(order.status) && !order.cancelado_no_marketplace;

  if (!vaiSair) return null;

  if (order.codigo_do_dia_vendedor) {
    return (
      <button
        type="button"
        onClick={() => navigator.clipboard?.writeText(order.codigo_do_dia_vendedor ?? '')}
        title="Copiar o código de autorização de hoje"
        className="inline-flex items-center gap-1.5 text-xs font-semibold px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
      >
        Código de hoje (coleta)
        <span className="font-mono tracking-widest text-white">{order.codigo_do_dia_vendedor}</span>
      </button>
    );
  }

  const whatsapp = (order.vendedor_whatsapp ?? '').replace(/\D/g, '');
  const mensagem = encodeURIComponent(
    `Olá! Aqui é do fornecedor. Você tem pedido para sair hoje (${order.product_name}). ` +
      'Mande o "Código de autorização de hoje" do Mercado Livre — se for coleta, sem ele o motorista não leva o pacote. ' +
      'Pode colar direto em Pedidos no Forboox.'
  );

  return (
    <span className="inline-flex flex-wrap items-center gap-2 text-xs font-semibold px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
      Sem o código de hoje (precisa se for coleta)
      {whatsapp && (
        <a
          href={`https://wa.me/55${whatsapp}?text=${mensagem}`}
          target="_blank"
          rel="noreferrer"
          className="underline text-amber-200 hover:text-white"
        >
          cobrar no WhatsApp
        </a>
      )}
    </span>
  );
}

export default function SupplierPortal() {
  const navigate = useNavigate();

  const [supplier, setSupplier] = useState<SupplierAccount | null>(null);
  const [orders, setOrders] = useState<SupplierOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [activeTab, setActiveTab] = useState('novos');

  /**
   * Em que pé está o dinheiro de cada pedido.
   *
   * São três esperas diferentes, e só uma delas é do fornecedor:
   *
   *   aguardando o vendedor  — ele ainda não disse que pagou. Nada a fazer.
   *   conferir               — ele disse. É AQUI que o fornecedor trabalha.
   *   confirmados            — acabou; ficam à mão só para consulta.
   *
   * Misturadas numa lista só, a do meio se perde — e é a única que segura
   * mercadoria parada esperando um clique dele.
   */
  const [filtroPagamento, setFiltroPagamento] = useState<
    'todos' | 'aguardando' | 'conferir' | 'confirmados' | 'reembolsados'
  >('todos');

  const [actionId, setActionId] = useState<string | null>(null);
  const [confirmandoId, setConfirmandoId] = useState<string | null>(null);
  const [labelId, setLabelId] = useState<string | null>(null);

  /**
   * Pedidos marcados para imprimir de uma vez.
   *
   * Guardado por id, e nao por indice: a lista se reordena sozinha a cada
   * atualizacao, e indice guardado marcaria o pedido errado.
   */
  const [selecionados, setSelecionados] = useState<Set<string>>(new Set());
  const [baixandoLote, setBaixandoLote] = useState(false);

  /**
   * Cartões com o detalhe aberto.
   *
   * Fechado, o cartão responde "dá para despachar?"; aberto, mostra
   * pagamento, vendedor e endereço. Com o carrinho num cartão só, deixar tudo
   * aberto empilhava três blocos de recebimento e enterrava os botões.
   */
  const [detalhesAbertos, setDetalhesAbertos] = useState<Set<string>>(new Set());

  /** Quantos pedidos entraram desde a última vez que o fornecedor olhou. */
  const [pedidosNovos, setPedidosNovos] = useState(0);

  /** Pedido com o formulário de problema aberto, e o texto digitado. */
  const [problemaPedidoId, setProblemaPedidoId] = useState<string | null>(null);
  const [mensagemProblema, setMensagemProblema] = useState('');
  const [enviandoProblema, setEnviandoProblema] = useState(false);

  /** Troca de senha. O fornecedor tem conta no Auth, então muda direto. */
  const [contaAberta, setContaAberta] = useState(false);
  const [novaSenha, setNovaSenha] = useState('');
  const [confirmaSenha, setConfirmaSenha] = useState('');
  const [salvandoSenha, setSalvandoSenha] = useState(false);

  const trocarSenha = async () => {
    setErrorMessage('');

    if (novaSenha.length < 8) {
      setErrorMessage('A senha precisa ter pelo menos 8 caracteres.');
      return;
    }

    if (novaSenha !== confirmaSenha) {
      setErrorMessage('As duas senhas não são iguais.');
      return;
    }

    setSalvandoSenha(true);

    const { error } = await supabase.auth.updateUser({ password: novaSenha });

    setSalvandoSenha(false);

    if (error) {
      console.error('Erro ao trocar senha:', error);
      setErrorMessage(`Não foi possível trocar a senha: ${error.message}`);
      return;
    }

    setNovaSenha('');
    setConfirmaSenha('');
    setContaAberta(false);
    showSuccess('Senha alterada. Use a nova no próximo acesso.');
  };

  /** Conversa do chamado que o fornecedor abriu. */
  const [conversaPedido, setConversaPedido] = useState<SupplierOrder | null>(null);
  const [mensagens, setMensagens] = useState<TicketMessage[]>([]);
  const [carregandoConversa, setCarregandoConversa] = useState(false);
  const [resposta, setResposta] = useState('');
  const [enviandoResposta, setEnviandoResposta] = useState(false);

  /**
   * O fim da conversa, para onde a tela rola sozinha.
   *
   * Sem isto ela abria no topo: ele mandava a mensagem, a lista recarregava, e
   * a tela voltava para a mensagem mais antiga — tendo que rolar tudo de novo
   * para ver o que acabou de escrever. Foi a reclamação dele.
   */
  const fimDaConversa = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!conversaPedido || carregandoConversa) return;

    fimDaConversa.current?.scrollIntoView({ block: 'end' });
  }, [mensagens, conversaPedido, carregandoConversa]);

  /**
   * Pedido para onde a tela deve rolar assim que a aba abrir.
   *
   * O número vermelho na aba dizia que existe resposta nova, e não onde —
   * "tem q ficar correndo as venda para ver onde foi notificado". Clicar nele
   * agora leva ao pedido.
   */
  const [pedidoParaFocar, setPedidoParaFocar] = useState<string | null>(null);

  useEffect(() => {
    if (!pedidoParaFocar) return;

    const alvo = document.getElementById(`pedido-${pedidoParaFocar}`);

    if (alvo) {
      alvo.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setPedidoParaFocar(null);
    }
  }, [pedidoParaFocar, orders, activeTab]);

  const abrirConversa = async (order: SupplierOrder) => {
    if (!order.chamado_id) {
      return;
    }

    setConversaPedido(order);
    setMensagens([]);
    setResposta('');
    setCarregandoConversa(true);
    setErrorMessage('');

    // Lê da view, nunca de `ticket_messages`. Mesma regra de `orders`.
    const { data, error } = await supabase
      .from('mensagens_do_fornecedor')
      .select('id, autor, corpo, created_at')
      .eq('ticket_id', order.chamado_id)
      .order('created_at', { ascending: true });

    setCarregandoConversa(false);

    if (error) {
      console.error('Erro ao carregar a conversa:', error);
      setErrorMessage('Não foi possível carregar a conversa.');
      return;
    }

    setMensagens((data || []) as TicketMessage[]);

    // Abrir é o mesmo que ler. Some o marcador de resposta nova.
    await supabase.rpc('marcar_chamado_lido', { p_chamado_id: order.chamado_id });
    await loadOrders({ silencioso: true });
  };

  const responder = async () => {
    if (!conversaPedido?.chamado_id) {
      return;
    }

    setEnviandoResposta(true);
    setErrorMessage('');

    const { error } = await supabase.rpc('fornecedor_responde_chamado', {
      p_chamado_id: conversaPedido.chamado_id,
      p_mensagem: resposta,
    });

    setEnviandoResposta(false);

    if (error) {
      console.error('Erro ao responder:', error);
      setErrorMessage(error.message);
      return;
    }

    setResposta('');
    await abrirConversa(conversaPedido);
    await loadOrders();
  };

  /**
   * Ids já vistos. Fica em ref, e não em estado, porque serve só de comparação
   * — mudar isso não precisa redesenhar a tela. Começa nulo para a primeira
   * carga não anunciar todos os pedidos como novidade.
   */
  const idsConhecidos = useRef<Set<string> | null>(null);
  const [errorMessage, setErrorMessage] = useState('');

  /**
   * O erro de uma ação de pedido, no pedido que a causou.
   *
   * A faixa de erro fica no topo da página. Quem separa pedido trabalha no
   * fim de uma lista longa: clicava em "Baixar etiqueta", nada acontecia, e a
   * explicação estava a três rolagens de distância — invisível.
   *
   * Erro de ação pertence ao lugar onde a ação foi pedida. O topo continua
   * servindo ao que é da página inteira, como falha ao carregar os pedidos.
   */
  const [erroNoPedido, setErroNoPedido] = useState<{
    id: string;
    mensagem: string;
  } | null>(null);

  const avisarNoPedido = (id: string, mensagem: string) =>
    setErroNoPedido({ id, mensagem });
  const [successMessage, setSuccessMessage] = useState('');

  /**
   * @param silencioso usado pela verificação automática: uma falha de rede
   * momentânea não deve cobrir a tela com erro enquanto o fornecedor trabalha.
   */
  const loadOrders = useCallback(async ({ silencioso = false } = {}) => {
    // Lê da view, nunca de `orders`. A view já filtra pelo fornecedor logado e
    // não expõe preço de venda nem lucro do vendedor. O fornecedor não tem
    // permissão nenhuma na tabela.
    const { data, error } = await supabase
      .from('pedidos_do_fornecedor')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) {
      console.error('Erro ao carregar pedidos:', error);

      if (!silencioso) {
        setErrorMessage('Não foi possível carregar seus pedidos.');
      }

      return;
    }

    const novos = (data || []) as SupplierOrder[];

    // Descobre o que chegou desde a última verificação. Comparar ids, e não a
    // quantidade, evita falso alarme quando um pedido some (cancelado) e outro
    // entra no mesmo intervalo.
    const conhecidos = idsConhecidos.current;

    if (conhecidos) {
      const recemChegados = novos.filter((pedido) => !conhecidos.has(pedido.id));

      if (recemChegados.length > 0) {
        setPedidosNovos(recemChegados.length);
      }
    }

    idsConhecidos.current = new Set(novos.map((pedido) => pedido.id));

    setOrders(novos);
  }, []);

  useEffect(() => {
    let mounted = true;

    const load = async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        if (mounted) {
          navigate('/fornecedor/login', { replace: true });
        }
        return;
      }

      const account = await fetchSupplierAccount(user.id);

      if (!mounted) {
        return;
      }

      setSupplier(account);
      await loadOrders();

      if (mounted) {
        setLoading(false);
      }

      // Depois de mostrar a lista, e não antes: perguntar ao Mercado Livre
      // leva alguns segundos, e o fornecedor não deve esperar por isso para ver
      // os pedidos. Os selos acertam sozinhos quando a resposta chega.
      await supabase.functions
        .invoke('supplier-atualizar-envios')
        .catch((erro) => console.error('Não foi possível conferir os envios:', erro));

      if (mounted) {
        await loadOrders({ silencioso: true });
      }
    };

    load();

    return () => {
      mounted = false;
    };
  }, [navigate, loadOrders]);

  /**
   * Verifica pedidos novos de tempos em tempos.
   *
   * Não dá para usar o Realtime do Supabase aqui: ele respeita RLS, e o
   * fornecedor não tem permissão nenhuma em `orders` — é assim que o preço de
   * venda do vendedor fica protegido. Realtime também não funciona sobre view.
   *
   * A verificação pausa com a aba em segundo plano e dispara na hora em que
   * ela volta, para não gastar requisição à toa nem mostrar dado velho.
   */
  useEffect(() => {
    if (loading) {
      return;
    }

    const verificar = () => {
      if (!document.hidden) {
        loadOrders({ silencioso: true });
      }
    };

    const intervalo = window.setInterval(verificar, INTERVALO_VERIFICACAO);

    document.addEventListener('visibilitychange', verificar);

    return () => {
      window.clearInterval(intervalo);
      document.removeEventListener('visibilitychange', verificar);
    };
  }, [loading, loadOrders]);

  /**
   * Avisa no título da aba. É o único canal que alcança o fornecedor com o
   * portal aberto em segundo plano — enquanto não existe e-mail, é o que há.
   */
  // Pedido novo e resposta não lida somam no mesmo contador: os dois pedem a
  // mesma coisa do fornecedor, que é voltar ao portal.
  const respostasNaoLidas = useMemo(
    () =>
      orders.reduce(
        (total, order) => total + (foiCancelado(order) ? 0 : order.respostas_nao_lidas || 0),
        0
      ),
    [orders]
  );

  useEffect(() => {
    const base = 'Portal do Fornecedor — Forboox';
    const pendencias = pedidosNovos + respostasNaoLidas;

    document.title = pendencias > 0 ? `(${pendencias}) ${base}` : base;
  }, [pedidosNovos, respostasNaoLidas]);

  // Devolve o título original ao sair, para a aba não continuar anunciando o
  // portal depois que o fornecedor faz logout.
  useEffect(() => {
    const tituloOriginal = document.title;

    return () => {
      document.title = tituloOriginal;
    };
  }, []);

  // Vale para os dois modais do portal: conversa e troca de senha.
  useTravaScrollDeFundo(Boolean(conversaPedido) || contaAberta);

  /**
   * Pergunta ao Mercado Livre em que pé estão os envios, e relê a lista.
   *
   * Sem isto o selo "Pronto para despachar" só ficava certo depois de alguém
   * clicar em Baixar etiqueta e levar a recusa — e é justamente para não ter de
   * clicar em todos que o selo existe.
   *
   * A função do outro lado é que segura o custo: só pedidos que ainda não
   * saíram, só os não consultados há alguns minutos, e um teto por chamada.
   * Aqui não se decide nada disso.
   */
  const conferirEnvios = async () => {
    const { error } = await supabase.functions.invoke('supplier-atualizar-envios');

    if (error) {
      // Conferência é melhoria da lista, não a lista. Falhando, os pedidos
      // continuam aparecendo com o que já se sabia deles.
      console.error('Não foi possível conferir os envios:', error);
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    setErrorMessage('');
    setPedidosNovos(0);
    await conferirEnvios();
    await loadOrders();
    setRefreshing(false);
  };

  /**
   * O admin voltando para a própria conta.
   *
   * Entrar no Portal do fornecedor troca a sessão do navegador — não há como
   * ter as duas ao mesmo tempo. Sem este caminho, sair daqui significaria
   * digitar a senha de admin de novo, e é isso que fazia o suporte preferir
   * pedir print a olhar a tela.
   *
   * Os tokens foram guardados antes da troca, em Contas e acessos.
   */
  const modoSuporte = (() => {
    try {
      return Boolean(localStorage.getItem('fornexa:sessao-admin'));
    } catch {
      return false;
    }
  })();

  const voltarParaAdmin = async () => {
    let guardada: { access_token?: string; refresh_token?: string } | null = null;

    try {
      const bruto = localStorage.getItem('fornexa:sessao-admin');
      guardada = bruto ? JSON.parse(bruto) : null;
    } catch {
      guardada = null;
    }

    localStorage.removeItem('fornexa:sessao-admin');
    localStorage.removeItem('fornexa_supplier');

    if (guardada?.access_token && guardada?.refresh_token) {
      const { error } = await supabase.auth.setSession({
        access_token: guardada.access_token,
        refresh_token: guardada.refresh_token,
      });

      if (!error) {
        window.location.assign('/admin');
        return;
      }
    }

    await handleLogout();
  };

  const handleLogout = async () => {
    await supabase.auth.signOut();
    localStorage.removeItem('fornexa_supplier');
    navigate('/fornecedor/login', { replace: true });
  };

  const showSuccess = (message: string) => {
    setSuccessMessage(message);
    setTimeout(() => setSuccessMessage(''), 4000);
  };

  /**
   * A etiqueta vem em PDF pela Edge Function, que age como proxy: o token do
   * vendedor fica no servidor e nunca chega aqui. O arquivo não é gravado em
   * lugar nenhum — abre numa aba e é descartado.
   */
  /**
   * Traz da API um PDF para o navegador abrir.
   *
   * Serve a etiqueta e o DACE, que são dois papéis diferentes com o mesmo
   * caminho: pedir, tratar a recusa, abrir numa aba. Escrever duas vezes faria
   * a mensagem de erro de um divergir da do outro com o tempo.
   */
  const abrirPdfDoPedido = async (
    order: SupplierOrder,
    funcao: string,
    oQueE: string,
    formato?: 'zpl2'
  ) => {
    setLabelId(order.id);
    setErroNoPedido(null);

    // Envolvido em try/catch porque `invoke` estoura em resposta binaria que
    // ele nao consegue interpretar — e sem isto o botao girava para sempre,
    // sem erro na tela e sem arquivo.
    let data: Blob | null = null;
    let error: unknown = null;

    try {
      const resposta = await supabase.functions.invoke<Blob>(funcao, {
        body: { pedido_id: order.id, formato },
      });

      data = resposta.data;
      error = resposta.error;
    } catch (estouro) {
      error = estouro;
    }

    setLabelId(null);

    if (error || !data) {
      let specificMessage: string | undefined;

      const errorContext = (
        error as { context?: { json?: () => Promise<{ error?: string }> } } | null
      )?.context;

      if (errorContext?.json) {
        try {
          const errorBody = await errorContext.json();
          specificMessage = errorBody?.error;
        } catch {
          // segue com a mensagem genérica
        }
      }

      avisarNoPedido(order.id, specificMessage ?? `Não foi possível buscar ${oQueE}.`);
      return;
    }

    const url = URL.createObjectURL(data);

    // ZPL vem num ZIP: não há o que abrir numa aba. Baixa direto.
    if (formato === 'zpl2') {
      const link = document.createElement('a');
      link.href = url;
      link.download = `etiqueta-${order.id}.zip`;
      link.click();

      setTimeout(() => URL.revokeObjectURL(url), 60000);
      return;
    }

    const aberta = window.open(url, '_blank', 'noopener,noreferrer');

    if (!aberta) {
      avisarNoPedido(
        order.id,
        `O navegador bloqueou a janela ${oQueE === 'a etiqueta' ? 'da etiqueta' : 'do DACE'}. Libere pop-ups para este site e tente de novo.`
      );
    }

    // Libera a memória depois que o navegador teve tempo de carregar o PDF.
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  /*
   * O botão de ZPL saiu daqui.
   *
   * O Mercado Livre devolve o ZPL dentro de um ZIP, com um PDF em branco e um
   * .txt — e o .txt É a etiqueta, em linguagem de impressora. Só serve mandado
   * direto para a Zebra por software de impressão; para quem abre o arquivo e
   * clica em imprimir, é lixo.
   *
   * A função continua aceitando `formato: 'zpl2'`, para quando existir alguém
   * do outro lado que saiba o que fazer com isso.
   */

  const baixarEtiqueta = (order: SupplierOrder) =>
    abrirPdfDoPedido(order, 'supplier-order-label', 'a etiqueta');

  /**
   * O código de separação da equipe, no pedido.
   *
   * Salva ao sair do campo, sem botão: quem está separando tem as mãos na
   * caixa, e um botão a mais é um passo que se esquece.
   */
  const salvarCodigoInterno = async (order: SupplierOrder, codigo: string) => {
    const { data, error } = await supabase.rpc('fornecedor_define_codigo_interno', {
      p_order_id: order.id,
      p_codigo: codigo,
    });

    const resposta = data as { ok?: boolean; erro?: string } | null;

    if (error || resposta?.ok === false) {
      avisarNoPedido(
        order.id,
        error?.message ?? resposta?.erro ?? 'Não foi possível salvar o código.'
      );
      return;
    }

    await loadOrders({ silencioso: true });
  };

  /**
   * As etiquetas dos pedidos marcados, num arquivo só.
   *
   * Cinquenta pedidos eram cinquenta cliques, cinquenta esperas e cinquenta
   * arquivos — e qualquer um esquecido no meio só aparecia no fim do dia, com
   * o pacote sobrando na bancada.
   */
  const baixarSelecionadas = async () => {
    setBaixandoLote(true);
    setErroNoPedido(null);

    let data: Blob | null = null;
    let error: unknown = null;

    try {
      const resposta = await supabase.functions.invoke<Blob>('supplier-labels-lote', {
        body: { pedidos: [...selecionados] },
      });

      data = resposta.data;
      error = resposta.error;
    } catch (estouro) {
      error = estouro;
    }

    setBaixandoLote(false);

    if (error || !data) {
      let mensagem: string | undefined;

      const contexto = (
        error as { context?: { json?: () => Promise<{ error?: string }> } } | null
      )?.context;

      if (contexto?.json) {
        try {
          mensagem = (await contexto.json())?.error;
        } catch {
          // segue com a mensagem genérica
        }
      }

      setErrorMessage(mensagem ?? 'Não foi possível baixar as etiquetas selecionadas.');
      return;
    }

    const url = URL.createObjectURL(data);
    const aberta = window.open(url, '_blank', 'noopener,noreferrer');

    // O navegador trata como pop-up: o clique terminou antes de o PDF ficar
    // pronto, e a janela nasce fora do gesto da pessoa. Em vez de pedir para
    // liberar pop-ups, baixa o arquivo — que é o que ela ia fazer de qualquer
    // jeito para mandar à impressora.
    if (!aberta) {
      const link = document.createElement('a');

      link.href = url;
      link.download = `etiquetas-${selecionados.size}-pedidos.pdf`;
      link.click();
    }

    setSelecionados(new Set());
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  /**
   * O DACE é a versão impressa da Declaração de Conteúdo.
   *
   * Vai dobrado num saquinho plástico do lado de fora da caixa, junto da
   * etiqueta — que fica colada e visível. São dois papéis, e sem os dois a
   * encomenda não pode ser postada.
   */
  const baixarDace = (order: SupplierOrder) =>
    abrirPdfDoPedido(order, 'supplier-order-dace', 'o DACE');

  /**
   * Abre chamado sobre o pedido. Vai por função, e não por insert: o
   * fornecedor não tem permissão em `tickets`, e o chamado precisa nascer no
   * nome do vendedor para aparecer na tela de quem resolve.
   */
  const enviarProblema = async (order: SupplierOrder) => {
    setEnviandoProblema(true);
    setErroNoPedido(null);

    const { error } = await supabase.rpc('fornecedor_relata_problema', {
      p_pedido_id: order.id,
      p_mensagem: mensagemProblema,
    });

    setEnviandoProblema(false);

    if (error) {
      console.error('Erro ao relatar problema:', error);
      avisarNoPedido(order.id, error.message);
      return;
    }

    setProblemaPedidoId(null);
    setMensagemProblema('');
    await loadOrders();
    showSuccess('Problema enviado. O vendedor foi avisado e vai responder por aqui.');
  };

  /**
   * A prateleira, decidida por ele — e só por ele.
   *
   * A aba enchia sozinha com o que estava pago e sem etiqueta, antes de ele
   * conferir o pagamento: "está automático e puxando pedido sem confirmação".
   * Mercadoria aparecia separada sem ninguém ter separado nada. Agora reservar
   * é um passo da bancada, na ordem que ele desenhou — paga, confirma, separa,
   * reserva.
   */
  /**
   * Os pedidos que dividem o mesmo envio no Mercado Livre.
   *
   * É o carrinho: o comprador leva três produtos, o Mercado Livre gera um
   * envio e uma etiqueta, e o Forboox cria três pedidos — um por produto,
   * porque cada um tem preço e repasse próprios. Na bancada, porém, é uma
   * caixa só.
   */
  const pedidosDoMesmoEnvio = (order: SupplierOrder) =>
    order.ml_shipment_id
      ? orders.filter((outro) => outro.ml_shipment_id === order.ml_shipment_id)
      : [order];

  const reservar = async (order: SupplierOrder, reservado: boolean) => {
    setActionId(order.id);
    setErroNoPedido(null);

    // Carrinho vai junto: os pedidos do mesmo envio são uma caixa só, e
    // reservar um deixando os outros na fila é convite a separar duas vezes.
    const alvos = pedidosDoMesmoEnvio(order);

    const respostas = await Promise.all(
      alvos.map((alvo) =>
        supabase.rpc('fornecedor_reserva_pedido', {
          p_order_id: alvo.id,
          p_reservado: reservado,
        })
      )
    );

    setActionId(null);

    const { data, error } = respostas.find(
      (r) => r.error || (r.data as { ok?: boolean } | null)?.ok === false
    ) ?? respostas[0];

    const resposta = data as { ok?: boolean; erro?: string } | null;

    if (error || !resposta?.ok) {
      avisarNoPedido(
        order.id,
        error?.message ?? resposta?.erro ?? 'Não foi possível reservar o pedido.'
      );
      return;
    }

    await loadOrders();

    showSuccess(reservado ? 'Pedido reservado.' : 'Pedido tirado dos reservados.');
  };

  /** O dinheiro de um cancelado que já estava pago, devolvido ao vendedor. */
  /**
   * O fornecedor confere a declaração do vendedor com a transportadora.
   *
   * Vale para todos os pedidos Flex daquele vendedor, não só para este: o
   * cadastro é um só. Por isso a lista recarrega inteira depois.
   */
  const avaliarCadastro = async (order: SupplierOrder, aprovado: boolean) => {
    if (!order.vendedor_user_id) return;

    setActionId(order.id);
    setErroNoPedido(null);

    const { data, error } = await supabase.rpc('fornecedor_avalia_cadastro', {
      p_user_id: order.vendedor_user_id,
      p_aprovado: aprovado,
      p_observacao: null,
    });

    setActionId(null);

    const resposta = data as { ok?: boolean; erro?: string } | null;

    if (error || !resposta?.ok) {
      avisarNoPedido(
        order.id,
        error?.message ?? resposta?.erro ?? 'Não foi possível responder.'
      );
      return;
    }

    await loadOrders();
  };

  /**
   * Libera a etiqueta que a trava de endereço barrou.
   *
   * Sem confirmação e sem explicação longa: quem clica está com a cidade de
   * origem na frente, escrita no próprio cartão, e já decidiu. O banco só
   * aceita em pedido dele que foi realmente barrado.
   */
  const liberarRemetente = async (order: SupplierOrder) => {
    setActionId(order.id);
    setErroNoPedido(null);

    const { data, error } = await supabase.rpc('fornecedor_libera_remetente', {
      p_pedido_id: order.id,
    });

    setActionId(null);

    const resposta = data as { ok?: boolean; erro?: string } | null;

    if (error || !resposta?.ok) {
      avisarNoPedido(
        order.id,
        error?.message ?? resposta?.erro ?? 'Não foi possível liberar a etiqueta.'
      );
      return;
    }

    await loadOrders();
  };

  const marcarReembolso = async (order: SupplierOrder, reembolsado: boolean) => {
    setActionId(order.id);
    setErroNoPedido(null);

    const { data, error } = await supabase.rpc('fornecedor_marca_reembolso', {
      p_order_id: order.id,
      p_reembolsado: reembolsado,
    });

    setActionId(null);

    const resposta = data as { ok?: boolean; erro?: string } | null;

    if (error || !resposta?.ok) {
      avisarNoPedido(
        order.id,
        error?.message ?? resposta?.erro ?? 'Não foi possível marcar o reembolso.'
      );
      return;
    }

    await loadOrders();

    showSuccess(reembolsado ? 'Reembolso marcado.' : 'Marca de reembolso desfeita.');
  };

  const updateStatus = async (order: SupplierOrder, nextStatus: OrderStatus) => {
    setActionId(order.id);
    setErroNoPedido(null);

    // Os pedidos do mesmo envio andam juntos: são uma caixa, uma etiqueta e
    // uma postagem. Marcar só um deixaria os outros dizendo que faltam separar.
    const alvos = pedidosDoMesmoEnvio(order);

    // A função valida dono e transição no banco. O fornecedor não consegue
    // dar UPDATE em `orders` de forma alguma.
    const respostas = await Promise.all(
      alvos.map((alvo) =>
        supabase.rpc('fornecedor_atualiza_status_pedido', {
          p_pedido_id: alvo.id,
          p_novo_status: nextStatus,
        })
      )
    );

    setActionId(null);

    const { error } = respostas.find((r) => r.error) ?? respostas[0];

    if (error) {
      console.error('Erro ao atualizar pedido:', error);
      avisarNoPedido(order.id, `Não foi possível atualizar o pedido: ${error.message}`);
      return;
    }

    await loadOrders();

    showSuccess(
      nextStatus === 'separating'
        ? 'Pedido marcado como em separação.'
        : 'Pedido marcado como enviado.'
    );
  };

  /**
   * Carimbo do fornecedor de que o dinheiro chegou.
   *
   * É o único registro de pagamento que não depende da palavra de quem deve.
   * Quando o fornecedor exige pagamento antecipado, é também o que destranca
   * endereço e etiqueta — por isso recarrega a lista em vez de só mexer na
   * linha: os campos ocultos passam a vir preenchidos.
   */
  /**
   * Abre o comprovante do vendedor num endereço temporário.
   *
   * O arquivo fica num lugar fechado e não tem endereço fixo: ele é assinado
   * na hora, para quem tem direito, e vale poucos minutos.
   */
  const abrirComprovante = async (order: SupplierOrder) => {
    setErroNoPedido(null);

    const { data, error } = await supabase.functions.invoke<{ url?: string }>(
      'comprovante-link',
      { body: { order_id: order.id } }
    );

    if (error || !data?.url) {
      avisarNoPedido(order.id, 'Não foi possível abrir o comprovante.');
      return;
    }

    window.open(data.url, '_blank', 'noopener,noreferrer');
  };

  /**
   * O fornecedor confirma que recebeu. Não há caminho de volta.
   *
   * O nome ficou de quando havia: hoje só confirma. Ver a migração
   * 20260908180000 — o banco também recusa desfazer, porque a tela não é a
   * única porta.
   */
  const alternarRecebimento = async (order: SupplierOrder) => {
    setConfirmandoId(order.id);
    setErroNoPedido(null);

    const confirmar = !order.recebimento_confirmado_em;

    // Confirmando um pedido que faz parte de um lote, confirma o lote inteiro.
    // O PIX que caiu foi um só, com o valor de todos — repetir o mesmo
    // julgamento cinco vezes sobre um pagamento só é onde se erra uma delas.
    const { error } =
      confirmar && order.repasse_id
        ? await supabase.rpc('fornecedor_confirma_repasse', {
            p_repasse: order.repasse_id,
          })
        : await supabase.rpc('fornecedor_confirma_recebimento', {
            p_order_id: order.id,
            p_confirmado: confirmar,
          });

    setConfirmandoId(null);

    if (error) {
      console.error('Erro ao confirmar recebimento:', error);
      avisarNoPedido(order.id, `Não foi possível salvar: ${error.message}`);
      return;
    }

    await loadOrders();

    showSuccess(
      confirmar
        ? 'Recebimento confirmado. O pedido está liberado para despacho.'
        : 'Confirmação desfeita.'
    );
  };

  const currentTab = tabs.find((tab) => tab.id === activeTab) || tabs[0];

  /**
   * Trocar de aba, e cair em cima do pedido que pediu atenção.
   *
   * Clicar numa aba com número vermelho é sempre a mesma pergunta: qual das
   * quarenta vendas foi respondida? Agora a resposta vem junto com a aba.
   */
  const irParaAba = (tabId: string) => {
    setActiveTab(tabId);

    const tab = tabs.find((item) => item.id === tabId);
    const comResposta = tab
      ? orders
          .filter(tab.match)
          .find((order) => !foiCancelado(order) && (order.respostas_nao_lidas || 0) > 0)
      : undefined;

    setPedidoParaFocar(comResposta?.id ?? null);
  };

  const countByTab = useMemo(() => {
    const counts: Record<string, number> = {};

    tabs.forEach((tab) => {
      counts[tab.id] = orders.filter(tab.match).length;
    });

    return counts;
  }, [orders]);

  /**
   * Resposta do vendedor que o fornecedor ainda não leu, por aba.
   *
   * O número já existia no cartão do pedido, mas quem tem 40 pedidos só o
   * encontra rolando a lista — e só se estiver na aba certa. O ponto vermelho
   * na aba diz onde procurar sem precisar abrir nenhuma.
   */
  /**
   * Cancelados que já estavam pagos e ainda não foram devolvidos.
   *
   * "Quando cancela mistura tudo aí tem q ficar procurando." O número na aba
   * diz quantos ainda devem dinheiro ao vendedor, sem precisar abrir a lista.
   */
  const reembolsosPendentes = useMemo(
    () =>
      orders.filter(
        (order) =>
          (order.cancelado_no_marketplace || order.status === 'cancelled') &&
          order.pago_em &&
          !order.reembolsado_em
      ).length,
    [orders]
  );
  /**
   * Devoluções que ainda não chegaram ao CD.
   *
   * Conta sobre todos os pedidos carregados, e não sobre a aba aberta: é aviso
   * de que existe trabalho em outro lugar.
   */
  const devolucoesEsperando = useMemo(
    () =>
      orders.filter((pedido) => pedido.devolucao_id && pedido.devolucao_status === 'avisada')
        .length,
    [orders]
  );

  const naoLidasPorAba = useMemo(() => {
    const contas: Record<string, number> = {};

    tabs.forEach((tab) => {
      contas[tab.id] = orders
        .filter(tab.match)
        .reduce(
          (total, order) => total + (foiCancelado(order) ? 0 : order.respostas_nao_lidas || 0),
          0
        );
    });

    return contas;
  }, [orders]);

  // Trocar de aba recomeça em "Todos": com o filtro preso, a aba nova abriria
  // vazia e pareceria não ter pedido nenhum.
  useEffect(() => {
    setFiltroPagamento('todos');
  }, [activeTab]);

  /**
   * Em qual das esperas este pedido está.
   *
   * Em Cancelados a pergunta muda de dono: não é mais "posso despachar", é
   * "ainda devo esse dinheiro". Por isso o reembolso vira fase própria — são
   * 58 cancelados na tela dele, e sem separar os devolvidos dos que ainda
   * devem, achar o que falta é procurar um por um.
   */
  const faseDoPagamento = (order: SupplierOrder) =>
    order.reembolsado_em
      ? 'reembolsados'
      : order.recebimento_confirmado_em
        ? 'confirmados'
        : order.pago_em
          ? 'conferir'
          : 'aguardando';

  const daAba = useMemo(() => orders.filter(currentTab.match), [orders, currentTab]);

  const visibleOrders = useMemo(
    () =>
      filtroPagamento === 'todos'
        ? daAba
        : daAba.filter((order) => faseDoPagamento(order) === filtroPagamento),
    [daAba, filtroPagamento]
  );


  /**
   * Os cartões: um por envio.
   *
   * Carrinho é o comprador levando três produtos na mesma compra. O Mercado
   * Livre gera UM envio com UMA etiqueta, e o Forboox cria três pedidos —
   * certo, porque cada produto tem preço e repasse próprios. Na bancada, é uma
   * caixa só: três cartões faziam o fornecedor separar, embalar e imprimir três
   * vezes a mesma encomenda.
   *
   * Pedido sem envio fica sozinho no próprio cartão, como sempre foi.
   */
  const grupos = useMemo(() => {
    const porEnvio = new Map<string, SupplierOrder[]>();

    visibleOrders.forEach((pedido) => {
      const chave = pedido.ml_shipment_id
        ? `envio:${pedido.ml_shipment_id}`
        : `pedido:${pedido.id}`;

      porEnvio.set(chave, [...(porEnvio.get(chave) ?? []), pedido]);
    });

    const montados = [...porEnvio.entries()].map(([chave, pedidos]) => ({ chave, pedidos }));

    /**
     * O mais recente primeiro, em toda aba e em todo estágio.
     *
     * ESTA REGRA JÁ FOI O CONTRÁRIO, E VALE SABER POR QUÊ
     *
     * Antes, "pronto para despachar" subia ao topo e, entre os prontos, o mais
     * antigo subia mais ainda. A razão era real: o Mercado Livre segura o
     * pedido por horas, às vezes um dia, e quando soltava ele continuava lá
     * embaixo, onde a data o tinha posto — "se a gente não ficar rolando
     * tudinho, procurando lá pra baixo, acaba não imprimindo aquele pedido".
     *
     * O fornecedor pediu o contrário: "pode deixar todos os estágios mostrando
     * primeiro os últimos pedidos criados". Quem usa a tela todo dia é ele.
     *
     * O que protegia não se perde junto: o selo verde "Pronto para despachar"
     * continua no cartão, então dá para varrer a lista achando o que pode
     * sair. O que muda é a ordem, não a informação.
     *
     * Se voltar a escapar pedido antigo pronto, o caminho é um filtro "só os
     * prontos" — e não reordenar tudo de novo, que foi o que incomodou.
     */
    return montados.sort(
      (a, b) =>
        new Date(b.pedidos[0].created_at).getTime() -
        new Date(a.pedidos[0].created_at).getTime()
    );
  }, [visibleOrders]);
  const contagemPorFase = useMemo(() => {
    const contagem = { aguardando: 0, conferir: 0, confirmados: 0, reembolsados: 0 };

    daAba.forEach((order) => {
      contagem[faseDoPagamento(order)] += 1;
    });

    return contagem;
  }, [daAba]);

  return (
    <div className="min-h-screen bg-navy-950 text-white">
      <header className="border-b border-white/5 bg-navy-900/60 backdrop-blur sticky top-0 z-20">
        <div className="max-w-[1700px] mx-auto px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-md overflow-hidden bg-navy-900 flex items-center justify-center shrink-0">
              <img
                src="/fornecedor/logo.png"
                alt=""
                className="w-full h-full object-contain p-0.5"
                draggable={false}
              />
            </div>

            <div className="min-w-0">
              <p className="font-display font-semibold leading-none tracking-tight truncate">
                {supplier?.company_name || supplier?.name || 'Forboox'}
              </p>

              <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-gold mt-1.5">
                Portal do Fornecedor
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={handleRefresh}
              disabled={refreshing}
              className="inline-flex items-center gap-2 rounded-xl border border-white/10 px-3 sm:px-4 py-2 text-sm text-slate-300 transition-colors hover:bg-white/5 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/50 disabled:opacity-50"
            >
              <RefreshCw
                className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span className="hidden sm:inline">Atualizar</span>
            </button>

            {/* Configurações mora aqui, e não na fileira de abas.
                
                Aquela fileira é o trabalho do dia — pedidos em cada estágio,
                estoque, devoluções. Cadastro não é estágio de pedido, e no
                meio deles empurrava as abas para fora da tela.
                
                A troca de senha também veio para dentro dela: cabeçalho é
                para o que se usa todo dia, e senha se troca uma vez por ano. */}
            <button
              onClick={() => setActiveTab('recebimento')}
              aria-current={activeTab === 'recebimento' ? 'page' : undefined}
              title="Configurações"
              className={
                activeTab === 'recebimento'
                  ? 'inline-flex items-center gap-2 rounded-xl bg-gold px-3 sm:px-4 py-2 text-sm font-semibold text-navy-900'
                  : 'inline-flex items-center gap-2 rounded-xl border border-white/10 px-3 sm:px-4 py-2 text-sm text-slate-300 transition-colors hover:bg-white/5 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/50'
              }
            >
              <Settings className="w-4 h-4" aria-hidden="true" />
              <span className="hidden sm:inline">Configurações</span>
            </button>


            {modoSuporte && (
              <button
                onClick={voltarParaAdmin}
                className="inline-flex items-center gap-2 rounded-xl bg-gold px-3 sm:px-4 py-2 text-sm font-semibold text-navy-900 transition-opacity hover:opacity-90"
              >
                Voltar para minha conta
              </button>
            )}

            <button
              onClick={handleLogout}
              className="inline-flex items-center gap-2 rounded-xl border border-white/10 px-3 sm:px-4 py-2 text-sm text-slate-300 transition-colors hover:bg-white/5 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/50"
            >
              <LogOut className="w-4 h-4" aria-hidden="true" />
              <span className="hidden sm:inline">Sair</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-[1700px] mx-auto px-6 py-8">
        {successMessage && (
          <div
            role="status"
            className="mb-6 flex items-start gap-3 rounded-xl border border-green-500/25 bg-green-500/10 px-4 py-3.5"
          >
            <CheckCircle className="w-[18px] h-[18px] text-green-400 shrink-0 mt-0.5" />
            <p className="text-sm text-green-200">{successMessage}</p>
          </div>
        )}

        {errorMessage && (
          <div
            role="alert"
            className="mb-6 flex items-start gap-3 rounded-xl border border-red-500/25 bg-red-500/10 px-4 py-3.5"
          >
            <AlertCircle className="w-[18px] h-[18px] text-red-400 shrink-0 mt-0.5" />
            <p className="text-sm text-red-200">{errorMessage}</p>
          </div>
        )}

        {pedidosNovos > 0 && (
          <div
            role="status"
            className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gold/30 bg-gold/10 px-4 py-3.5"
          >
            <p className="text-sm text-gold">
              {pedidosNovos === 1
                ? 'Chegou 1 pedido novo.'
                : `Chegaram ${pedidosNovos} pedidos novos.`}
            </p>

            <button
              onClick={() => setPedidosNovos(0)}
              className="text-sm font-semibold text-gold underline underline-offset-4 transition-opacity hover:opacity-80 focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/50 rounded"
            >
              Entendi
            </button>
          </div>
        )}

        <nav className="flex gap-2 overflow-x-auto pb-2 -mx-1 px-1" aria-label="Filtrar pedidos">
          {tabs.filter((tab) => !ABAS_DE_ANDAMENTO.includes(tab.id)).map((tab) => {
            const isActive = tab.id === activeTab;

            return (
              <button
                key={tab.id}
                onClick={() => irParaAba(tab.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`inline-flex items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2.5 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/50 ${
                  isActive
                    ? 'bg-gold text-navy-900'
                    : 'border border-white/10 text-slate-300 hover:bg-white/5 hover:text-white'
                }`}
              >
                {tab.label}

                <span
                  className={`font-mono text-xs tabular-nums ${
                    isActive ? 'text-navy-900/70' : 'text-slate-500'
                  }`}
                >
                  {countByTab[tab.id] ?? 0}
                </span>

                {(naoLidasPorAba[tab.id] ?? 0) > 0 && (
                  <span
                    title="Resposta do vendedor que você ainda não leu"
                    className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-red-500 text-white font-mono text-[11px] font-semibold tabular-nums"
                  >
                    {naoLidasPorAba[tab.id]}
                  </span>
                )}

                {tab.id === 'cancelados' && reembolsosPendentes > 0 && (
                  <span
                    title="Cancelados que você recebeu e ainda não devolveu"
                    className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-amber-500 text-navy-900 font-mono text-[11px] font-semibold tabular-nums"
                  >
                    {reembolsosPendentes}
                  </span>
                )}
              </button>
            );
          })}

          {/* Fora do laço porque estoque não é um filtro de pedido: as abas de
              cima recortam a mesma lista, esta troca a tela inteira. */}
          <button
            onClick={() => setActiveTab('estoque')}
            aria-current={activeTab === 'estoque' ? 'page' : undefined}
            className={`inline-flex items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2.5 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/50 ${
              activeTab === 'estoque'
                ? 'bg-gold text-navy-900'
                : 'border border-white/10 text-slate-300 hover:bg-white/5 hover:text-white'
            }`}
          >
            Estoque
          </button>

          <button
            onClick={() => setActiveTab('devolucoes')}
            aria-current={activeTab === 'devolucoes' ? 'page' : undefined}
            className={`inline-flex items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2.5 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/50 ${
              activeTab === 'devolucoes'
                ? 'bg-gold text-navy-900'
                : 'border border-white/10 text-slate-300 hover:bg-white/5 hover:text-white'
            }`}
          >
            Devoluções

            {/* O mesmo número que os pedidos novos têm: devolução esperando é
                trabalho que chegou, e ninguém abre uma aba para descobrir se
                tem algo lá dentro. */}
            {devolucoesEsperando > 0 && (
              <span
                className={`inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full font-mono text-[11px] font-semibold tabular-nums ${
                  activeTab === 'devolucoes'
                    ? 'bg-navy-900/20 text-navy-900'
                    : 'bg-gold text-navy-900'
                }`}
              >
                {devolucoesEsperando}
              </span>
            )}
          </button>

        </nav>

        <div className="mt-8">
          {activeTab === 'estoque' ? (
            <EstoqueFornecedor />
          ) : activeTab === 'devolucoes' ? (
            <DevolucoesFornecedor />
          ) : activeTab === 'recebimento' ? (
            <RecebimentoFornecedor
              onTrocarSenha={() => {
                setContaAberta(true);
                setNovaSenha('');
                setConfirmaSenha('');
                setErrorMessage('');
              }}
            />
          ) : loading ? (
            <div className="py-20 text-center">
              <Loader2 className="w-8 h-8 text-slate-600 animate-spin mx-auto" />
              <p className="text-slate-400 mt-4">Carregando seus pedidos...</p>
            </div>
          ) : (
            <>
              {/* Três esperas diferentes, e só a do meio é trabalho dele.
                  Numa lista só, ela se perde entre pedidos que não dependem
                  dele — e é a única que deixa mercadoria parada. */}
              {/* Ficam mesmo com a aba vazia. Sumindo, a lista sobe quando o
                  último pedido sai e a tela parece ter quebrado — e três zeros
                  dizem algo útil: não há nada aqui, nem escondido em filtro. */}
              <div className="flex flex-wrap gap-2 mb-4">
                  {(
                    [
                      // Na ordem em que o pedido anda: o vendedor paga, o
                      // fornecedor confere, e fica confirmado. Fileira que
                      // segue o fluxo se lê sem pensar.
                      ['aguardando', 'Aguardando o vendedor', contagemPorFase.aguardando],
                      ['conferir', 'Conferir pagamento', contagemPorFase.conferir],
                      ['confirmados', 'Confirmados', contagemPorFase.confirmados],

                      // Só em Cancelados, onde a pergunta é outra: destes,
                      // quais já foram devolvidos ao vendedor. Nas outras abas
                      // não existe reembolso, e um botão sempre zerado é
                      // ruído.
                      ...(activeTab === 'cancelados'
                        ? ([
                            [
                              'reembolsados',
                              'Reembolsados',
                              contagemPorFase.reembolsados,
                            ],
                          ] as const)
                        : []),
                    ] as const
                  ).map(([id, rotulo, quantos]) => (
                    <button
                      key={id}
                      type="button"
                      // Clicar no filtro ligado desliga. É o que faz o botão
                      // "Todos" ser desnecessário: nenhum ligado já quer dizer
                      // todos, e um botão a menos é uma decisão a menos.
                      onClick={() =>
                        setFiltroPagamento((atual) => (atual === id ? 'todos' : id))
                      }
                      aria-pressed={filtroPagamento === id}
                      className={
                        filtroPagamento === id
                          ? 'rounded-lg bg-white px-3.5 py-2 text-sm font-semibold text-navy-900'
                          : 'rounded-lg border border-white/10 px-3.5 py-2 text-sm font-medium text-slate-400 transition-colors hover:bg-white/5 hover:text-white'
                      }
                    >
                      {rotulo}
                      <span
                        className={
                          filtroPagamento === id
                            ? 'ml-2 font-mono text-xs tabular-nums text-navy-900/60'
                            : 'ml-2 font-mono text-xs tabular-nums text-slate-500'
                        }
                      >
                        {quantos}
                      </span>
                    </button>
                  ))}

                {/* Em separação e Enviados fecham a sequência: pagamento
                    resolvido, pedido na bancada, caixa na rua. São abas de
                    verdade, e não filtros — trocam a lista inteira —, por isso
                    acendem em amarelo, como as de cima. */}
                {tabs
                  .filter((tab) => ABAS_DE_ANDAMENTO.includes(tab.id))
                  .map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => irParaAba(tab.id)}
                      aria-current={activeTab === tab.id ? 'page' : undefined}
                      className={
                        activeTab === tab.id
                          ? 'rounded-lg bg-gold px-3.5 py-2 text-sm font-semibold text-navy-900'
                          : 'rounded-lg border border-white/10 px-3.5 py-2 text-sm font-medium text-slate-400 transition-colors hover:bg-white/5 hover:text-white'
                      }
                    >
                      {tab.label}
                      <span
                        className={
                          activeTab === tab.id
                            ? 'ml-2 font-mono text-xs tabular-nums text-navy-900/60'
                            : 'ml-2 font-mono text-xs tabular-nums text-slate-500'
                        }
                      >
                        {countByTab[tab.id] ?? 0}
                      </span>

                      {(naoLidasPorAba[tab.id] ?? 0) > 0 && (
                        <span
                          title="Resposta do vendedor que você ainda não leu"
                          className="ml-2 inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-red-500 text-white font-mono text-[11px] font-semibold tabular-nums"
                        >
                          {naoLidasPorAba[tab.id]}
                        </span>
                      )}
                    </button>
                  ))}
              </div>

              {visibleOrders.length === 0 ? (
            <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-12 text-center">
              <PackageSearch className="w-8 h-8 text-slate-600 mx-auto" aria-hidden="true" />
              <p className="text-slate-400 mt-4 max-w-md mx-auto leading-relaxed">
                {filtroPagamento === 'todos'
                  ? currentTab.emptyMessage
                  : 'Nenhum pedido nesta situação de pagamento.'}
              </p>
            </div>
          ) : (
            <ul className="grid gap-4 xl:grid-cols-2 items-start">
              {/* Some quando nada está marcado: barra de ação vazia é ruído em
                  cima da lista que o fornecedor veio ler. */}
              {selecionados.size > 0 && (
                <li className="xl:col-span-2 sticky top-2 z-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-gold/40 bg-navy-900/95 px-4 py-3 backdrop-blur">
                  <p className="text-sm text-white">
                    {selecionados.size === 1
                      ? '1 pedido marcado'
                      : `${selecionados.size} pedidos marcados`}
                  </p>

                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setSelecionados(new Set())}
                      className="text-sm text-slate-400 hover:text-white transition-colors"
                    >
                      Limpar
                    </button>

                    <button
                      type="button"
                      onClick={baixarSelecionadas}
                      disabled={baixandoLote}
                      className="inline-flex items-center gap-2 rounded-xl bg-gold px-4 py-2.5 text-sm font-semibold text-navy-900 hover:bg-gold-hover disabled:opacity-60"
                    >
                      {baixandoLote ? (
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <FileText className="w-4 h-4" aria-hidden="true" />
                      )}
                      {baixandoLote
                        ? 'Juntando as etiquetas...'
                        : `Baixar ${selecionados.size} etiqueta(s) num PDF`}
                    </button>
                  </div>
                </li>
              )}

              {grupos.map(({ chave, pedidos: grupo }) => {
                // O cartão é do ENVIO, não do pedido: carrinho é uma caixa, uma
                // etiqueta e um endereço. O primeiro pedido responde por tudo
                // que é do envio; o que é de cada produto se repete abaixo.
                const order = grupo[0];
                const isBusy = grupo.some((pedido) => actionId === pedido.id);

                /**
                 * Este pedido pode ser despachado agora?
                 *
                 * Pronto quer dizer: pagamento resolvido e etiqueta liberada
                 * pelo Forboox. Numa lista de vinte pedidos iguais, o
                 * fornecedor clicava em cada um para descobrir quais dependiam
                 * dele — e é justamente por isso que os pendentes ficavam
                 * parados: davam o mesmo trabalho de conferir que os prontos.
                 *
                 * O Mercado Livre ainda pode recusar a etiqueta por conta
                 * dele — DC-e faltando, envio segurado. Isso só se descobre
                 * pedindo, e a mensagem no cartão explica quando acontece.
                 */
                /**
                 * O que o Mercado Livre ainda não liberou.
                 *
                 * A liberação tem dois donos. O Forboox responde pelo
                 * pagamento; o Mercado Livre, por documento fiscal e janela de
                 * coleta. Enquanto o cartão olhava só o primeiro, dizia
                 * "pronto" em pedido que o ML estava segurando — e um selo que
                 * às vezes mente faz o fornecedor voltar a clicar em todos.
                 */
                let pendenciaNoMl = order.ml_shipment_substatus
                  ? TRAVADO_NO_ML[order.ml_shipment_substatus] ?? null
                  : null;

                // "Segurando" sem data manda o fornecedor voltar de hora em
                // hora para descobrir se já soltou. Com a data ele volta na
                // hora certa — e para de cobrar o vendedor por algo que não
                // depende dele.
                if (order.ml_shipment_substatus === 'buffered' && order.ml_liberacao_em) {
                  const quando = new Date(order.ml_liberacao_em);
                  const hoje = new Date().toDateString() === quando.toDateString();

                  pendenciaNoMl = hoje
                    ? `Libera hoje às ${quando.toLocaleTimeString('pt-BR', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}`
                    : `Libera ${quando.toLocaleDateString('pt-BR', {
                        day: '2-digit',
                        month: '2-digit',
                      })} às ${quando.toLocaleTimeString('pt-BR', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}`;
                }

                // A mesma conta que ordena a lista, para selo e posição nunca
                // discordarem.
                const pronto = prontoParaDespachar(order);

                const pendencia = order.cancelado_no_marketplace
                  ? null
                  : order.aguardando_pagamento
                    ? 'Aguardando pagamento'
                    : // Flex sem cadastro na transportadora: a etiqueta sairia
                      // para quem não tem como despachar.
                      order.flex_sem_cadastro
                      ? `Flex: vendedor sem cadastro na ${order.transportadora_nome || 'transportadora'}`
                      : // Vem antes de "Sem etiqueta ainda" porque não é espera:
                      // é o endereço de remetente do vendedor que está errado,
                      // e sem ele corrigir a etiqueta não sai nunca.
                      order.etiqueta_barrada
                      ? 'Etiqueta barrada: remetente do vendedor'
                      : order.sem_mercado_envios
                        ? 'Sem Mercado Envios'
                        : !order.etiqueta_disponivel
                          ? 'Sem etiqueta ainda'
                          : pendenciaNoMl;

                return (
                  <li
                    key={chave}
                    id={`pedido-${order.id}`}
                    className={
                      pronto
                        ? 'rounded-2xl border border-emerald-500/30 bg-emerald-500/[0.04] overflow-hidden'
                        : pendencia
                          ? 'rounded-2xl border border-amber-500/30 bg-amber-500/[0.04] overflow-hidden'
                          : 'rounded-2xl border border-white/10 bg-white/[0.02] overflow-hidden'
                    }
                  >
                    <div className="p-5 sm:p-6">
                      <div className="flex flex-col sm:flex-row gap-5">
                        {order.product_image_url ? (
                          <img
                            src={order.product_image_url}
                            alt=""
                            className="w-full sm:w-24 h-40 sm:h-24 rounded-xl object-cover bg-navy-900 shrink-0"
                          />
                        ) : (
                          <div className="w-full sm:w-24 h-40 sm:h-24 rounded-xl bg-navy-900 shrink-0" />
                        )}

                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            {/* Só quem tem etiqueta para baixar. Marcar um
                                pedido travado só levaria a uma recusa no meio
                                do lote. */}
                            {order.etiqueta_disponivel && (
                              <label
                                htmlFor={`marcar-${order.id}`}
                                className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 cursor-pointer"
                              >
                                <input
                                  id={`marcar-${order.id}`}
                                  type="checkbox"
                                  checked={selecionados.has(order.id)}
                                  onChange={(evento) =>
                                    setSelecionados((atuais) => {
                                      const novos = new Set(atuais);

                                      if (evento.target.checked) novos.add(order.id);
                                      else novos.delete(order.id);

                                      return novos;
                                    })
                                  }
                                  className="w-4 h-4 rounded border-white/20 bg-transparent"
                                />
                                Imprimir junto
                              </label>
                            )}

                            <MarketplaceBadge
                              marketplace={order.marketplace}
                              className="font-mono text-[11px] uppercase tracking-[0.18em] text-slate-400"
                            />

                            <p className="font-mono text-[11px] text-slate-600">
                              {formatDate(order.created_at)}
                            </p>

                            {/* O selo é a resposta que o fornecedor procura ao
                                correr a lista: dá para despachar este agora? */}
                            {pronto && (
                              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-300">
                                <CheckCircle className="w-3 h-3" aria-hidden="true" />
                                Pronto para despachar
                              </span>
                            )}

                            {pendencia && (
                              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-300">
                                <AlertCircle className="w-3 h-3" aria-hidden="true" />
                                {pendencia}
                              </span>
                            )}

                            {/* Flex tem corte mais cedo e exige cadastro do
                                vendedor na transportadora. Sem o selo, isso só
                                era descoberto na hora de despachar. */}
                            {order.flex && (
                              <span
                                title="Entrega no mesmo dia. O vendedor precisa ter cadastro na transportadora."
                                className="inline-flex items-center gap-1.5 rounded-full bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-300"
                              >
                                <Truck className="w-3 h-3" aria-hidden="true" />
                                Flex
                              </span>
                            )}

                            {/* Ausência de alerta não é confirmação: sem este
                                selo, o fornecedor não sabia se o vendedor
                                estava liberado ou se a trava nem existia. */}
                            {order.flex && order.flex_confirmado_em && (
                              <span
                                title={`O vendedor declarou cadastro na ${
                                  order.transportadora_nome || 'transportadora'
                                }`}
                                className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-300"
                              >
                                <CheckCircle className="w-3 h-3" aria-hidden="true" />
                                Cadastro na transportadora em{' '}
                                {new Date(order.flex_confirmado_em).toLocaleDateString('pt-BR')}
                              </span>
                            )}
                          </div>

                          <h2 className="font-display text-lg font-semibold mt-2 leading-snug">
                            {order.product_name}
                          </h2>

                          {/* Quem separa procura pelo código, não pelo nome:
                              "Kit Remendo Macarrão Reparo Pneu Carro Moto S/
                              Câmara Ferro" é ruim de achar na prateleira. */}
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1">
                            {order.sku && (
                              <button
                                type="button"
                                onClick={() => navigator.clipboard?.writeText(order.sku ?? '')}
                                title="Copiar o código do anúncio"
                                className="font-mono text-xs text-slate-400 hover:text-white transition-colors"
                              >
                                {order.sku}
                              </button>
                            )}

                            {order.ml_logistic_type && LOGISTICA[order.ml_logistic_type] && (
                              <span className="text-xs text-slate-400">
                                {LOGISTICA[order.ml_logistic_type]}
                              </span>
                            )}

                            {/* Correios e Flex não usam o código do dia. */}
                            {order.ml_logistic_type !== 'self_service' &&
                              order.ml_logistic_type !== 'drop_off' && (
                                <ColetaDoPedido order={order} />
                              )}

                            {/* O código da separação, escrito por quem separa.
                                Some junto quando o pacote volta, e é por ele
                                que a equipe reencontra o pedido lá dentro. */}
                            <input
                              id={`codigo-interno-${order.id}`}
                              defaultValue={order.codigo_interno ?? ''}
                              onBlur={(evento) => {
                                const novo = evento.target.value.trim();

                                if (novo !== (order.codigo_interno ?? '')) {
                                  salvarCodigoInterno(order, novo);
                                }
                              }}
                              placeholder="cód. interno"
                              title="Seu código de separação"
                              className="w-28 rounded-lg border border-white/10 bg-navy-900/60 px-2 py-1 font-mono text-[11px] text-white placeholder:text-slate-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/50"
                            />
                          </div>

                          {/* Carrinho: uma caixa, uma etiqueta, três pedidos.
                              Sem esta lista o fornecedor separava, embalava e
                              imprimia três vezes o que é uma encomenda só. */}
                          {/* Os outros produtos da mesma caixa. O primeiro é o
                              do cabeçalho; estes vêm abaixo com foto pequena,
                              porque o que se faz com eles é conferir e separar,
                              não admirar. */}
                          {grupo.length > 1 && (
                            <div className="mt-3 rounded-xl border border-violet-500/25 bg-violet-500/10 px-4 py-3">
                              <p className="text-sm font-semibold text-violet-200">
                                Mesma caixa: {grupo.length} produtos neste envio
                              </p>

                              <ul className="mt-3 space-y-2">
                                {grupo.slice(1).map((item) => (
                                  <li key={item.id} className="flex items-center gap-3">
                                    {item.product_image_url ? (
                                      <img
                                        src={item.product_image_url}
                                        alt=""
                                        className="w-10 h-10 rounded-lg object-cover bg-navy-900 shrink-0"
                                      />
                                    ) : (
                                      <div className="w-10 h-10 rounded-lg bg-navy-900 shrink-0" />
                                    )}

                                    <div className="min-w-0 flex-1">
                                      <p className="text-sm text-white leading-snug truncate">
                                        <span className="font-mono tabular-nums text-slate-400">
                                          {item.quantidade ?? 1}×
                                        </span>{' '}
                                        {item.product_name}
                                      </p>

                                      {item.sku && (
                                        <p className="font-mono text-[11px] text-slate-500">
                                          {item.sku}
                                        </p>
                                      )}
                                    </div>

                                    <p className="font-mono text-sm text-gold tabular-nums shrink-0">
                                      {formatCurrency(
                                        item.supplier_price * (item.quantidade ?? 1) +
                                          Number(item.taxa_embalagem ?? 0)
                                      )}
                                    </p>
                                  </li>
                                ))}
                              </ul>

                              <p className="text-xs text-slate-400 mt-3 leading-relaxed">
                                Uma etiqueta para os {grupo.length}. Separar, reservar
                                e marcar como enviado vale para todos de uma vez.
                              </p>
                            </div>
                          )}

                          <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2 mt-3">
                            <p className="font-mono text-sm text-slate-400 tabular-nums">
                              Quantidade{' '}
                              <span className="text-white text-base">
                                {grupo.reduce(
                                  (soma, item) => soma + Number(item.quantidade ?? 1),
                                  0
                                )}
                              </span>
                            </p>

                            {/* A mesma conta do lado do vendedor: produto vezes
                                quantidade, mais UMA embalagem. Enquanto esta
                                tela somava só o produto, o fornecedor conferia
                                R$ 10,00 contra um PIX de R$ 12,00. */}
                            <p className="font-mono text-sm text-slate-400 tabular-nums">
                              Seu valor{' '}
                              <span className="text-gold text-base">
                                {formatCurrency(
                                  grupo.reduce(
                                    (soma, item) =>
                                      soma +
                                      item.supplier_price * (item.quantidade ?? 1) +
                                      Number(item.taxa_embalagem ?? 0),
                                    0
                                  )
                                )}
                              </span>
                              {grupo.length === 1 && Number(order.taxa_embalagem ?? 0) > 0 && (
                                <span className="text-slate-500 text-xs ml-2">
                                  (
                                  {formatCurrency(
                                    order.supplier_price * (order.quantidade ?? 1)
                                  )}{' '}
                                  + {formatCurrency(Number(order.taxa_embalagem))} de
                                  embalagem)
                                </span>
                              )}
                            </p>

                            {/* Dois carimbos, não um. O de cima é declaração do
                                vendedor; o de baixo é o seu. Quem só tem o
                                primeiro não tem confirmação de nada. */}
                            <p className="font-mono text-sm text-slate-400 tabular-nums">
                              Pagamento{' '}
                              {order.recebimento_confirmado_em ? (
                                <span className="text-green-400 text-base">
                                  confirmado em{' '}
                                  {new Date(
                                    order.recebimento_confirmado_em
                                  ).toLocaleDateString('pt-BR')}
                                </span>
                              ) : order.pago_em ? (
                                <span className="text-amber-400 text-base">
                                  vendedor declarou em{' '}
                                  {new Date(order.pago_em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}
                                </span>
                              ) : (
                                <span className="text-amber-400 text-base">em aberto</span>
                              )}
                            </p>
                          </div>
                        </div>
                      </div>

                      {/* Cancelado: o aviso e o reembolso ficam na face.
                          Escondidos atrás de "Ver detalhes", o fornecedor
                          abria a aba Cancelados, via cartões fechados e
                          concluía que o botão não funcionava — e com 48
                          cancelados na lista ninguém abre um por um para
                          descobrir qual ainda deve dinheiro. */}
                      {foiCancelado(order) && (
                        <div className="mt-5 flex items-start gap-3 rounded-xl border border-red-500/25 bg-red-500/10 px-4 py-3.5">
                          <AlertCircle
                            className="w-[18px] h-[18px] text-red-400 shrink-0 mt-0.5"
                            aria-hidden="true"
                          />

                          <div className="min-w-0 flex-1">
                            <p className="text-sm text-red-200">
                              {grupo.length > 1
                                ? `Os ${grupo.length} itens deste envio foram cancelados no ${order.marketplace}. Não envie.`
                                : `Este pedido foi cancelado no ${order.marketplace}. Não envie.`}{' '}
                              Se já tiver separado, pode devolver ao estoque.
                            </p>

                            {/* O pedido vive nas duas abas quando tem pacote
                                voltando. Sem dizer isso, o fornecedor acha que
                                a devolução dele não foi registrada. */}
                            {order.devolucao_id && (
                              <button
                                type="button"
                                onClick={() => setActiveTab('devolucoes')}
                                className="text-sm font-semibold text-gold hover:underline mt-2"
                              >
                                Este pedido tem devolução a caminho — abrir em Devoluções
                              </button>
                            )}

                            {/* Um por pedido: no carrinho o vendedor pode ter
                                pago um item e não os outros, e o reembolso é
                                de cada um. */}
                            {grupo
                              .filter((pedidoDoGrupo) => pedidoDoGrupo.pago_em)
                              .map((pedidoDoGrupo) => (
                                <div
                                  key={pedidoDoGrupo.id}
                                  className="mt-3 flex flex-wrap items-center gap-3"
                                >
                                  {grupo.length > 1 && (
                                    <span className="text-xs text-slate-400 truncate max-w-[220px]">
                                      {pedidoDoGrupo.product_name}
                                    </span>
                                  )}

                                  {pedidoDoGrupo.reembolsado_em ? (
                                    <>
                                      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-300">
                                        <CheckCircle className="w-3 h-3" aria-hidden="true" />
                                        Reembolsado em{' '}
                                        {new Date(
                                          pedidoDoGrupo.reembolsado_em
                                        ).toLocaleDateString('pt-BR')}
                                      </span>

                                      <button
                                        onClick={() => marcarReembolso(pedidoDoGrupo, false)}
                                        disabled={actionId === pedidoDoGrupo.id}
                                        className="text-xs font-semibold text-slate-400 underline underline-offset-2 hover:text-white disabled:opacity-50"
                                      >
                                        desfazer
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      onClick={() => marcarReembolso(pedidoDoGrupo, true)}
                                      disabled={actionId === pedidoDoGrupo.id}
                                      className="inline-flex items-center justify-center gap-2 rounded-xl border border-red-400/30 px-4 py-2.5 text-sm font-semibold text-red-200 transition-colors hover:bg-red-500/10 disabled:opacity-50"
                                    >
                                      {actionId === pedidoDoGrupo.id ? (
                                        <Loader2
                                          className="w-4 h-4 animate-spin"
                                          aria-hidden="true"
                                        />
                                      ) : null}
                                      Marcar reembolso
                                    </button>
                                  )}
                                </div>
                              ))}
                          </div>
                        </div>
                      )}

                      {/* Fechado, o cartao responde a pergunta do dia: dá para
                          despachar? O resto — pagamento de cada item, quem
                          vendeu, endereço — abre quando alguém precisa. */}
                      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-navy-900/40 px-4 py-3">
                        <p className="text-sm text-slate-300">
                          {grupo.length > 1
                            ? `${grupo.filter((p) => p.recebimento_confirmado_em).length} de ${grupo.length} pagamentos confirmados`
                            : order.recebimento_confirmado_em
                              ? "Pagamento confirmado por você"
                              : order.pago_em
                                ? "Pagamento declarado, falta você conferir"
                                : "Pagamento ainda não declarado"}
                          {order.vendedor_nome ? ` · ${order.vendedor_nome}` : ""}
                        </p>

                        <div className="flex flex-wrap items-center gap-4">
                          {/* Reservar na face do cartão, e não dentro dos
                              detalhes. Desde que a aba parou de se encher
                              sozinha, é este botão que põe o pedido na
                              prateleira — e botão que decide o dia não pode
                              exigir dois cliques para aparecer. */}
                          {!foiCancelado(order) &&
                            order.status !== 'shipped' &&
                            order.status !== 'delivered' && (
                              <button
                                type="button"
                                onClick={() => reservar(order, !order.reservado_em)}
                                disabled={isBusy}
                                className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50 ${
                                  order.reservado_em
                                    ? 'border border-gold/40 bg-gold/10 text-gold'
                                    : 'border border-white/15 text-white hover:bg-white/5'
                                }`}
                              >
                                {isBusy ? (
                                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                                ) : null}
                                {order.reservado_em ? 'Tirar dos reservados' : 'Reservar'}
                              </button>
                            )}

                          {/* Os dois passos da bancada, na face. Dentro do
                              "Ver detalhes" eles tinham o mesmo destino do
                              reembolso: o fornecedor não achava e concluía
                              que a tela não funcionava. */}
                          {!foiCancelado(order) &&
                            (order.status === 'pending' ||
                              order.status === 'sent_to_supplier') && (
                              <button
                                type="button"
                                onClick={() => updateStatus(order, 'separating')}
                                disabled={isBusy}
                                className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/15 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-white/5 disabled:opacity-50"
                              >
                                {isBusy ? (
                                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                                ) : null}
                                Estou separando
                              </button>
                            )}

                          {!foiCancelado(order) &&
                            (order.status === 'pending' ||
                              order.status === 'sent_to_supplier' ||
                              order.status === 'separating') && (
                              <button
                                type="button"
                                onClick={() => updateStatus(order, 'shipped')}
                                disabled={isBusy}
                                className="inline-flex items-center justify-center gap-2 rounded-xl bg-gold px-4 py-2 text-sm font-semibold text-navy-900 transition-colors hover:bg-gold-hover disabled:opacity-60"
                              >
                                {isBusy ? (
                                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                                ) : null}
                                Marcar como enviado
                              </button>
                            )}

                          <button
                            type="button"
                            onClick={() =>
                              setDetalhesAbertos((atuais) => {
                                const novos = new Set(atuais);

                                if (novos.has(chave)) novos.delete(chave);
                                else novos.add(chave);

                                return novos;
                              })
                            }
                            className="text-sm font-semibold text-gold hover:underline"
                          >
                            {detalhesAbertos.has(chave) ? "Ocultar detalhes" : "Ver detalhes"}
                          </button>
                        </div>
                      </div>

                      {detalhesAbertos.has(chave) && (
                        <>
                      {/* Cada produto do carrinho tem o próprio repasse e a
                          própria confirmação: o vendedor pode ter pago um e
                          não os outros. Por isso este bloco se repete dentro
                          do cartão, um por pedido. */}
                      {grupo.map((pedidoDoGrupo) => (
                        <div key={pedidoDoGrupo.id}>
                      {/* Confirmação de recebimento.
                          Fica sempre visível, mesmo para quem não exige
                          pagamento antecipado: o carimbo do fornecedor é o
                          único registro que não depende da palavra de quem
                          deve. */}
                      <div className="mt-6 rounded-xl bg-navy-900/60 border border-white/5 p-4">
                        <div className="flex flex-wrap items-center justify-between gap-4">
                          <div>
                            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-slate-500">
                              Recebimento
                            </p>

                            {/* Antes da declaração do vendedor não há o que
                                conferir: ele ainda está montando o pagamento e
                                pode trocar o comprovante ou pagar amanhã. */}
                            <p className="text-sm text-white mt-1.5">
                              {pedidoDoGrupo.recebimento_confirmado_em
                                ? 'Você confirmou que recebeu este pagamento.'
                                : !pedidoDoGrupo.pago_em
                                  ? 'O vendedor ainda não informou o pagamento deste pedido.'
                                  : pedidoDoGrupo.aguardando_pagamento
                                    ? 'Endereço e etiqueta liberam quando você confirmar.'
                                    : 'Confirme quando o dinheiro cair na sua conta.'}
                            </p>

                            {/* O identificador é o mesmo texto que aparece no
                                extrato do banco. Com ele na tela, conferir
                                deixa de ser adivinhar a que se refere o valor
                                que caiu: é comparar dois números iguais. */}
                            {/* A prova que sustenta a contestação de um MED.
                                Fica junto do identificador porque é o par que
                                o banco pede: qual pagamento, e de qual pedido. */}
                            {pedidoDoGrupo.comprovante_path && (
                              <button
                                type="button"
                                onClick={() => abrirComprovante(pedidoDoGrupo)}
                                className="inline-flex items-center gap-2 mt-3 rounded-lg border border-white/10 px-3 py-2 text-sm font-medium text-slate-200 transition-colors hover:bg-white/5"
                              >
                                <FileText className="w-4 h-4 text-gold" aria-hidden="true" />
                                Ver comprovante do pagamento
                              </button>
                            )}

                            {pedidoDoGrupo.repasse_txid && !pedidoDoGrupo.recebimento_confirmado_em && (
                              <div className="mt-3 rounded-lg bg-navy-900/80 border border-white/5 px-3 py-2.5">
                                <p className="text-xs text-slate-400">
                                  Procure no seu extrato por
                                </p>

                                <p className="font-mono text-sm text-gold mt-0.5 break-all">
                                  {pedidoDoGrupo.repasse_txid}
                                </p>

                                <p className="text-xs text-slate-400 mt-1.5">
                                  {formatCurrency(Number(pedidoDoGrupo.repasse_valor ?? 0))}
                                  {Number(pedidoDoGrupo.repasse_pedidos ?? 0) > 1 &&
                                    ` · um PIX para ${pedidoDoGrupo.repasse_pedidos} pedidos`}
                                </p>
                              </div>
                            )}
                          </div>

                          {/* Sem declaração do vendedor não há botão. Confirmar
                              o recebimento de um pagamento que ninguém disse ter
                              feito é a única forma de o carimbo do fornecedor
                              perder o valor que ele tem. */}
                          {/* Confirmado, não há mais botão.
                              
                              Confirmar libera mercadoria do outro lado e fecha
                              a conversa sobre aquele dinheiro. Um "Desfazer"
                              ali convidava a reabrir o que a outra parte já
                              deu por encerrado — e era a mesma porta que
                              deixava o comprovante ser trocado depois de
                              conferido. Engano raro vira conversa; isso é o
                              custo certo. */}
                          {!pedidoDoGrupo.recebimento_confirmado_em && (
                            <button
                              onClick={() => alternarRecebimento(pedidoDoGrupo)}
                              disabled={confirmandoId === pedidoDoGrupo.id}
                              hidden={!pedidoDoGrupo.pago_em}
                              className="rounded-lg bg-gold px-4 py-2 text-sm font-semibold text-navy-900 transition-colors hover:bg-gold-hover disabled:opacity-50"
                            >
                              Confirmar recebimento
                            </button>
                          )}
                        </div>
                      </div>
                        </div>
                      ))}

                      {/* Trava de despacho. O pedido continua aparecendo — o
                          fornecedor precisa saber que existe venda para se
                          organizar — mas o que permite despachar some. */}
                      {order.aguardando_pagamento && (
                        <div className="mt-4 rounded-xl border border-amber-500/25 bg-amber-500/10 p-4">
                          <p className="text-sm font-semibold text-amber-200">
                            Aguardando pagamento
                          </p>

                          <p className="text-sm text-amber-200/80 mt-1.5 leading-relaxed">
                            Endereço, telefone, documento do comprador e etiqueta
                            ficam ocultos até você confirmar o recebimento. Assim o
                            produto não sai antes de o dinheiro entrar.
                          </p>
                        </div>
                      )}

                      {/* Quem vendeu. Com vários vendedores comprando do mesmo
                          fornecedor, sem isto os pedidos chegam sem dono: não dá
                          para separar por cliente, cobrar quem está devendo, nem
                          emitir nota contra quem comprou. */}
                      {order.vendedor_nome && (
                        <div className="mt-6 rounded-xl bg-navy-900/60 border border-white/5 p-4">
                          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-slate-500 mb-3">
                            Vendedor
                          </p>

                          <div className="flex flex-wrap items-start justify-between gap-4">
                            <div>
                              <p className="text-sm font-semibold text-white">
                                {order.vendedor_nome}
                              </p>

                              {order.vendedor_responsavel &&
                                order.vendedor_responsavel !== order.vendedor_nome && (
                                  <p className="text-sm text-slate-400 mt-0.5">
                                    Falar com {order.vendedor_responsavel}
                                  </p>
                                )}

                              {order.vendedor_email && (
                                <p className="text-sm text-slate-400 mt-0.5">
                                  {order.vendedor_email}
                                </p>
                              )}
                            </div>

                            {order.vendedor_whatsapp && (
                              <a
                                href={`https://wa.me/55${order.vendedor_whatsapp.replace(/\D/g, '')}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-2 rounded-lg border border-white/15 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-white/5"
                              >
                                <Phone className="w-4 h-4" aria-hidden="true" />
                                {order.vendedor_whatsapp}
                              </a>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Dados de entrega — o que o fornecedor precisa para
                          separar, embalar e postar. */}
                      <div className="mt-6 rounded-xl bg-navy-900/60 border border-white/5 p-4 space-y-3">
                        <div className="flex items-start gap-3">
                          <User
                            className="w-4 h-4 text-slate-500 mt-0.5 shrink-0"
                            aria-hidden="true"
                          />
                          <div className="min-w-0">
                            <p className="text-sm text-white">{order.customer_name}</p>

                            {order.comprador_documento && (
                              <p className="font-mono text-xs text-slate-500 mt-1">
                                {order.comprador_documento}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-start gap-3">
                          <MapPin
                            className="w-4 h-4 text-slate-500 mt-0.5 shrink-0"
                            aria-hidden="true"
                          />
                          <p className="text-sm text-slate-300 leading-relaxed">
                            {order.customer_address}
                          </p>
                        </div>

                        {order.customer_phone && (
                          <div className="flex items-start gap-3">
                            <Phone
                              className="w-4 h-4 text-slate-500 mt-0.5 shrink-0"
                              aria-hidden="true"
                            />
                            <p className="font-mono text-sm text-slate-300">
                              {order.customer_phone}
                            </p>
                          </div>
                        )}

                        {order.tracking_code && (
                          <div className="flex items-start gap-3">
                            <FileText
                              className="w-4 h-4 text-slate-500 mt-0.5 shrink-0"
                              aria-hidden="true"
                            />
                            <p className="font-mono text-sm text-slate-300">
                              Rastreio {order.tracking_code}
                            </p>
                          </div>
                        )}
                      </div>
                        </>
                      )}

                      {/* A declaração do vendedor não libera nada sozinha:
                          quem consegue perguntar à transportadora é o
                          fornecedor. Marcar "estou cadastrado" sem estar é
                          fácil, e o pacote volta recusado da bancada dele. */}
                      {order.flex &&
                        order.flex_declarado_em &&
                        !order.cancelado_no_marketplace && (
                        <div className="mt-5 rounded-xl border border-sky-500/25 bg-sky-500/10 px-4 py-3.5">
                          <p className="text-sm text-sky-100">
                            <strong>{order.vendedor_nome}</strong> declarou ter
                            cadastro na {order.transportadora_nome || 'transportadora'} em{' '}
                            {new Date(order.flex_declarado_em).toLocaleDateString('pt-BR')}.
                          </p>

                          {order.flex_codigo && (
                            <p className="font-mono text-sm text-sky-200 mt-1">
                              Protocolo informado: {order.flex_codigo}
                            </p>
                          )}

                          <p className="text-xs text-slate-400 mt-2 leading-relaxed">
                            Confirme com a transportadora antes de liberar. A
                            resposta vale para todos os pedidos Flex deste vendedor.
                          </p>

                          <div className="flex flex-wrap gap-3 mt-3">
                            <button
                              onClick={() => avaliarCadastro(order, true)}
                              disabled={actionId === order.id}
                              className="inline-flex items-center justify-center gap-2 rounded-xl bg-gold px-4 py-2.5 text-sm font-semibold text-navy-900 transition-colors hover:bg-gold-hover disabled:opacity-60"
                            >
                              {actionId === order.id ? (
                                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                              ) : (
                                <CheckCircle className="w-4 h-4" aria-hidden="true" />
                              )}
                              Cadastro confere, liberar
                            </button>

                            <button
                              onClick={() => avaliarCadastro(order, false)}
                              disabled={actionId === order.id}
                              className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/15 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-white/5 disabled:opacity-60"
                            >
                              Não encontrei o cadastro
                            </button>
                          </div>
                        </div>
                      )}

                      {/* A devolução, no próprio pedido. Foi o que o fornecedor
                          pediu com essas palavras — antes vinha por WhatsApp,
                          que é onde a informação se perde entre dezenas de
                          conversas justamente quando o motorista está na
                          portaria. */}
                      {order.devolucao_id && order.devolucao_status === 'avisada' && (
                        <div className="mt-5 rounded-xl border border-orange-500/30 bg-orange-500/10 p-4">
                          <p className="text-sm font-semibold text-orange-200">
                            Devolução a caminho ·{' '}
                            {MOTIVO_DA_DEVOLUCAO[order.devolucao_motivo ?? ''] ??
                              order.devolucao_motivo}
                          </p>

                          {order.devolucao_prazo && (
                            <p className="text-xs text-orange-200/80 mt-1">
                              Prazo para chegar ao CD:{' '}
                              {new Date(
                                `${order.devolucao_prazo}T00:00:00`
                              ).toLocaleDateString('pt-BR')}
                            </p>
                          )}

                          {/* O código é o que libera o motorista. Grande, para
                              ser lido com ele esperando na portaria. */}
                          {order.devolucao_codigo ? (
                            <div className="mt-3">
                              <p className="text-xs text-emerald-300/80">
                                Código de autorização — informe ao motorista
                              </p>

                              <p className="font-mono text-2xl font-bold tracking-widest text-emerald-200">
                                {order.devolucao_codigo}
                              </p>
                            </div>
                          ) : (
                            <p className="text-sm text-amber-200 mt-3 leading-relaxed">
                              O vendedor ainda não mandou o código de autorização.
                              Sem ele o motorista não entrega — e são duas
                              tentativas.
                            </p>
                          )}

                          {Number(order.devolucao_tentativas ?? 0) > 0 && (
                            <p
                              className={`text-xs font-semibold mt-2 ${
                                Number(order.devolucao_tentativas) >= 2
                                  ? 'text-red-300'
                                  : 'text-amber-300'
                              }`}
                            >
                              {Number(order.devolucao_tentativas) >= 2
                                ? 'Duas tentativas usadas — o produto pode estar perdido'
                                : '1 tentativa usada, resta uma'}
                            </p>
                          )}

                          <button
                            type="button"
                            onClick={() => setActiveTab('devolucoes')}
                            className="text-sm font-semibold text-gold hover:underline mt-3"
                          >
                            Abrir em Devoluções
                          </button>
                        </div>
                      )}

                      {/* Cancelado não tem botão nenhum aqui: o aviso e o
                          reembolso ficam na face do cartão, fora do "Ver
                          detalhes". Dentro, o fornecedor abria a aba
                          Cancelados e via cartão fechado, sem nada para
                          clicar — era por isso que o reembolso "não
                          funcionava". */}
                      {!order.cancelado_no_marketplace && (
                      <div className="mt-5 flex flex-wrap gap-2">
                        {/* A trava de endereço, liberada por quem está no
                            galpão. Antes isso ia por WhatsApp para o dono
                            liberar no painel de admin — duas pessoas e uma
                            espera para uma decisão que se toma olhando a
                            cidade de origem, que já está escrita no cartão. */}
                        {order.etiqueta_barrada && (
                          <button
                            onClick={() => liberarRemetente(order)}
                            disabled={isBusy}
                            className="inline-flex items-center justify-center gap-2 rounded-xl border border-amber-400/40 bg-amber-500/10 px-4 py-3 text-sm font-semibold text-amber-200 transition-colors hover:bg-amber-500/20 disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                            ) : null}
                            Liberar etiqueta
                          </button>
                        )}

                        {order.etiqueta_disponivel ? (
                          <button
                            onClick={() => baixarEtiqueta(order)}
                            disabled={labelId === order.id}
                            className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/15 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/50 disabled:opacity-50"
                          >
                            {labelId === order.id ? (
                              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                            ) : (
                              <FileText className="w-4 h-4" aria-hidden="true" />
                            )}
                            {labelId === order.id ? 'Buscando...' : 'Baixar etiqueta'}
                          </button>
                        ) : (
                          /* São dois motivos diferentes, com donos diferentes:
                             o pagamento é do vendedor, o envio é do Mercado
                             Livre. Juntos na mesma frase, o fornecedor não sabe
                             a quem perguntar — e a resposta mais comum era
                             cobrar o vendedor por algo que não era dele. */
                          <span className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/5 px-4 py-3 text-sm text-slate-600">
                            <FileText className="w-4 h-4" aria-hidden="true" />
                            {order.aguardando_pagamento
                              ? 'Etiqueta libera após o pagamento'
                              : order.sem_mercado_envios
                                ? 'Venda sem Mercado Envios — não haverá etiqueta'
                                : // O envio existe; o que falta é o cadastro do
                                  // vendedor. Dizer "envio não criado" aqui
                                  // mandava o fornecedor esperar o Mercado Livre
                                  // resolver algo que depende do vendedor.
                                  order.flex_sem_cadastro
                                  ? 'Etiqueta libera quando o vendedor confirmar o cadastro na transportadora'
                                  : 'Envio ainda não criado pelo Mercado Livre'}
                          </span>
                        )}

                        {/* Dois papéis, não um: a etiqueta vai colada e
                            visível, e o DACE dobrado num saquinho plástico do
                            lado de fora. Sem os dois a encomenda não é postada. */}
                        {order.etiqueta_disponivel && (
                          <button
                            onClick={() => baixarDace(order)}
                            disabled={labelId === order.id}
                            className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/15 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/50 disabled:opacity-50"
                          >
                            <FileText className="w-4 h-4" aria-hidden="true" />
                            Baixar DACE
                          </button>
                        )}


                        {order.chamado_id ? (
                          <button
                            onClick={() => abrirConversa(order)}
                            className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/50 ${
                              order.problema_relatado
                                ? 'border border-orange-500/25 bg-orange-500/10 text-orange-300 hover:bg-orange-500/20'
                                : 'border border-white/10 text-slate-400 hover:bg-white/5 hover:text-white'
                            }`}
                          >
                            <MessageSquareWarning className="w-4 h-4" aria-hidden="true" />
                            {order.problema_relatado ? 'Problema relatado' : 'Ver conversa'}

                            {order.respostas_nao_lidas > 0 && (
                              <span className="ml-1 inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-gold text-navy-900 font-mono text-[11px] font-semibold tabular-nums">
                                {order.respostas_nao_lidas}
                              </span>
                            )}
                          </button>
                        ) : (
                          <button
                            onClick={() => {
                              setProblemaPedidoId(order.id);
                              setMensagemProblema('');
                            }}
                            className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/10 px-4 py-3 text-sm font-medium text-slate-400 transition-colors hover:bg-white/5 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/50"
                          >
                            <MessageSquareWarning className="w-4 h-4" aria-hidden="true" />
                            Tenho um problema
                          </button>
                        )}
                      </div>
                      )}

                      {/* O erro fica onde o botão está. Ver `erroNoPedido`. */}
                      {erroNoPedido?.id === order.id && (
                        <div className="mt-3 flex items-start gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3">
                          <AlertCircle
                            className="w-4 h-4 text-red-400 shrink-0 mt-0.5"
                            aria-hidden="true"
                          />

                          <p className="text-sm text-red-200 leading-relaxed">
                            {erroNoPedido.mensagem}
                          </p>
                        </div>
                      )}

                      {problemaPedidoId === order.id && (
                        <div className="mt-4 rounded-xl border border-white/10 bg-navy-900/60 p-4">
                          <label
                            htmlFor={`problema-${order.id}`}
                            className="block font-mono text-[11px] uppercase tracking-[0.18em] text-slate-400 mb-2.5"
                          >
                            O que aconteceu com este pedido?
                          </label>

                          <textarea
                            id={`problema-${order.id}`}
                            value={mensagemProblema}
                            onChange={(event) => setMensagemProblema(event.target.value)}
                            rows={3}
                            placeholder="Ex: produto sem estoque, endereço incompleto, quantidade errada."
                            className="w-full resize-none rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-white placeholder:text-slate-600 transition-colors hover:border-white/20 focus:border-gold focus:bg-white/[0.05] focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/25"
                            disabled={enviandoProblema}
                          />

                          <p className="text-xs text-slate-500 mt-2">
                            O vendedor recebe isto na tela de Chamados, já ligado a este
                            pedido.
                          </p>

                          <div className="flex flex-col sm:flex-row gap-3 mt-4">
                            <button
                              onClick={() => enviarProblema(order)}
                              disabled={
                                enviandoProblema || mensagemProblema.trim().length < 10
                              }
                              className="inline-flex items-center justify-center gap-2 rounded-xl bg-gold px-5 py-3 text-sm font-semibold text-navy-900 transition-colors hover:bg-gold-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/50 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {enviandoProblema ? (
                                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                              ) : null}
                              Enviar ao vendedor
                            </button>

                            <button
                              onClick={() => setProblemaPedidoId(null)}
                              disabled={enviandoProblema}
                              className="rounded-xl border border-white/10 px-4 py-3 text-sm font-semibold text-slate-300 transition-colors hover:bg-white/5 disabled:opacity-50"
                            >
                              Cancelar
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
              )}
            </>
          )}
        </div>
      </main>

      {/* Troca de senha. Sem isto, fornecedor que esquece a senha depende do
          admin apagar e recriar o acesso. */}
      {contaAberta && (
        <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div
            className="absolute inset-0 bg-black/70"
            onClick={() => setContaAberta(false)}
          />

          <div className="relative w-full sm:max-w-md bg-navy-900 rounded-t-2xl sm:rounded-2xl border border-white/10 p-6">
            <h2 className="font-display text-lg font-semibold">Trocar minha senha</h2>

            <p className="text-sm text-slate-400 mt-2 leading-relaxed">
              A senha nova vale no próximo acesso. Esta sessão continua aberta.
            </p>

            <div className="mt-6 space-y-4">
              <div>
                <label
                  htmlFor="senha-nova"
                  className="block font-mono text-[11px] uppercase tracking-[0.18em] text-slate-400 mb-2.5"
                >
                  Nova senha
                </label>

                <input
                  id="senha-nova"
                  type="password"
                  autoComplete="new-password"
                  value={novaSenha}
                  onChange={(event) => setNovaSenha(event.target.value)}
                  placeholder="Pelo menos 8 caracteres"
                  className="w-full rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-white placeholder:text-slate-600 transition-colors hover:border-white/20 focus:border-gold focus:bg-white/[0.05] focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/25"
                  disabled={salvandoSenha}
                />
              </div>

              <div>
                <label
                  htmlFor="senha-confirma"
                  className="block font-mono text-[11px] uppercase tracking-[0.18em] text-slate-400 mb-2.5"
                >
                  Repita a nova senha
                </label>

                <input
                  id="senha-confirma"
                  type="password"
                  autoComplete="new-password"
                  value={confirmaSenha}
                  onChange={(event) => setConfirmaSenha(event.target.value)}
                  className="w-full rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-white placeholder:text-slate-600 transition-colors hover:border-white/20 focus:border-gold focus:bg-white/[0.05] focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/25"
                  disabled={salvandoSenha}
                />
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-3 mt-6 justify-end">
              <button
                onClick={() => setContaAberta(false)}
                disabled={salvandoSenha}
                className="rounded-xl border border-white/10 px-4 py-3 text-sm font-semibold text-slate-300 transition-colors hover:bg-white/5 disabled:opacity-50"
              >
                Cancelar
              </button>

              <button
                onClick={trocarSenha}
                disabled={salvandoSenha || !novaSenha || !confirmaSenha}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-gold px-5 py-3 text-sm font-semibold text-navy-900 transition-colors hover:bg-gold-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {salvandoSenha ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : null}
                Trocar senha
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Conversa do chamado */}
      {conversaPedido && (
        <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div
            className="absolute inset-0 bg-black/70"
            onClick={() => setConversaPedido(null)}
          />

          <div className="relative w-full sm:max-w-2xl max-h-[calc(100vh-2rem)] flex flex-col bg-navy-900 rounded-t-2xl sm:rounded-2xl border border-white/10">
            <div className="p-5 border-b border-white/10">
              <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-slate-500">
                Conversa sobre o pedido
              </p>

              <h2 className="font-display text-lg font-semibold mt-2 leading-snug">
                {conversaPedido.product_name}
              </h2>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {carregandoConversa ? (
                <p className="text-slate-400">Carregando conversa...</p>
              ) : mensagens.length === 0 ? (
                <p className="text-slate-400 leading-relaxed">
                  Nenhuma mensagem ainda.
                </p>
              ) : (
                mensagens.map((mensagem) => {
                  const meu = mensagem.autor === 'fornecedor';

                  return (
                    <div
                      key={mensagem.id}
                      className={`flex ${meu ? 'justify-end' : 'justify-start'}`}
                    >
                      <div
                        className={`max-w-[80%] rounded-xl p-4 ${
                          meu
                            ? 'bg-gold text-navy-900'
                            : 'bg-white/[0.06] text-white border border-white/10'
                        }`}
                      >
                        <p className="text-xs opacity-70 mb-1.5">
                          {meu ? 'Você' : 'Vendedor'} ·{' '}
                          {new Date(mensagem.created_at).toLocaleString('pt-BR')}
                        </p>

                        <p className="text-sm whitespace-pre-wrap">{mensagem.corpo}</p>
                      </div>
                    </div>
                  );
                })
              )}

              <div ref={fimDaConversa} />
            </div>

            <div className="p-5 border-t border-white/10">
              <textarea
                value={resposta}
                onChange={(event) => setResposta(event.target.value)}
                rows={3}
                placeholder="Escreva para o vendedor..."
                className="w-full resize-none rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-white placeholder:text-slate-600 transition-colors hover:border-white/20 focus:border-gold focus:bg-white/[0.05] focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/25"
                disabled={enviandoResposta}
              />

              <div className="flex flex-col sm:flex-row gap-3 mt-4 justify-end">
                <button
                  onClick={() => setConversaPedido(null)}
                  className="rounded-xl border border-white/10 px-4 py-3 text-sm font-semibold text-slate-300 transition-colors hover:bg-white/5"
                >
                  Fechar
                </button>

                <button
                  onClick={responder}
                  disabled={enviandoResposta || resposta.trim().length < 2}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-gold px-5 py-3 text-sm font-semibold text-navy-900 transition-colors hover:bg-gold-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {enviandoResposta ? (
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  ) : null}
                  Enviar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
