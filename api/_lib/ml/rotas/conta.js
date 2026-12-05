// POST /api/ml/conta  (painel, com o token da sessão)
//
// A conta do Mercado Livre do vendedor está apta a vender? E as encomendas saem
// do galpão do fornecedor? Porte de ml-status-conta e ml-endereco-de-envio da
// FORNEXA, numa chamada só, para cada conta conectada.
//
// POR QUE
// - Quem estava bloqueado só descobria no fim, ao publicar, com a recusa
//   genérica. O ML devolve o diagnóstico em GET /users/{id} (status.sell/list,
//   mercadoenvios, e-mail): aqui ele vira tarefa com "onde resolver".
// - O endereço de origem tem que ser o do fornecedor, e só o vendedor configura,
//   dentro do ML. Gravar não dá e a lista de endereços dá 403 para apps; o que
//   funciona é olhar o último envio (o ML mascara CEP e rua, mas deixa cidade e
//   estado). Antes da primeira venda não há envio para olhar.
// Só lê: nada aqui altera conta.

import { db, usuarioLogado, responder, ml } from "../base.js";
import { tokenDaConta } from "../token.js";

// Galpão da MS Digital (o mesmo endereço mostrado em Integrações).
const ORIGEM = { cidade: "São Paulo", estado: "SP", estadoNome: "São Paulo" };

const nomeDe = (v) => (typeof v === "string" ? v : v && typeof v === "object" ? v.name || v.id || null : null);
const semAcento = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

export function pendenciasDaConta(dados) {
  const status = dados?.status || {};
  const codigos = new Set([...(status.sell?.codes || []), ...(status.list?.codes || []), ...(status.billing?.codes || [])]);
  const p = [];
  if (codigos.has("address_pending"))
    p.push({ codigo: "address_pending", titulo: "Endereço fiscal incompleto", oQueFazer: "Complete o endereço da conta com CEP, número e complemento. O Mercado Livre precisa dele para emitir nota.", onde: "Mercado Livre → Meu perfil → Endereço" });
  if (codigos.has("rejected_by_regulations"))
    p.push({ codigo: "rejected_by_regulations", titulo: "Conta não autorizada a vender", oQueFazer: "O Mercado Livre bloqueou a venda nesta conta. Em 'Minha conta', resolva o que ele apontar: documento não validado, dados do Mercado Pago incompletos ou verificação de identidade. Pessoa física com CPF pode vender.", onde: "Mercado Livre → Minha conta" });
  // "personal" e "not_accepted" aparecem em conta que vende normalmente
  // (sell.allow e list.allow verdadeiros, sem código). Só viram pendência
  // quando o próprio Mercado Livre trava a venda: aí são a causa provável.
  const travada = status.sell?.allow !== true;
  if (travada && status.mercadopago_account_type === "personal")
    p.push({ codigo: "mercadopago_personal", titulo: "Conta do Mercado Pago é pessoal", oQueFazer: "Vender exige conta de vendedor. A troca é feita no Mercado Pago, em Tipo de conta; pessoa física também pode.", onde: "Mercado Pago → Seu perfil → Tipo de conta" });
  if (travada && status.mercadoenvios === "not_accepted")
    p.push({ codigo: "mercadoenvios_not_accepted", titulo: "Mercado Envios não aceito", oQueFazer: "Aceite os termos do Mercado Envios. Sem isso os anúncios não geram etiqueta.", onde: "Mercado Livre → Configurações → Envios" });
  if (status.confirmed_email === false)
    p.push({ codigo: "email_nao_confirmado", titulo: "E-mail não confirmado", oQueFazer: "Confirme o e-mail pelo link que o Mercado Livre enviou.", onde: "Caixa de entrada do e-mail cadastrado" });
  return p;
}

async function origemDoUltimoEnvio(token, contaId) {
  const pedido = (await db(
    `orders?account_id=eq.${contaId}&external_shipment_id=not.is.null&select=external_shipment_id,created_at&order=created_at.desc&limit=1`
  ))?.[0];
  if (!pedido) return { sem_envio_ainda: true };
  const r = await ml(`/shipments/${encodeURIComponent(pedido.external_shipment_id)}`, token);
  if (!r.ok) return { erro_de_leitura: true };
  const e = r.dados || {};
  const candidatos = [e.sender_address, e.origin?.shipping_address, e.origin_address].filter(Boolean);
  const end = candidatos.find((c) => nomeDe(c.city)) || null;
  if (!end) return { sem_endereco_na_resposta: true };
  const cidade = nomeDe(end.city), estado = nomeDe(end.state);
  const certo = semAcento(cidade) === semAcento(ORIGEM.cidade) &&
    [semAcento(ORIGEM.estado), semAcento(ORIGEM.estadoNome), "br-sp"].includes(semAcento(estado));
  return { cidade, estado, certo, envio_em: e.date_created || pedido.created_at };
}

export default async function handler(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  const usuario = await usuarioLogado(req);
  if (!usuario) return responder(res, 401, { erro: "Entre no painel de novo." });

  const contas = (await db(`marketplace_accounts?user_id=eq.${usuario.id}&marketplace=eq.mercado_livre&status=neq.removida&select=id,nickname,external_user_id,status&order=connected_at.desc`)) || [];
  const resultado = [];
  for (const c of contas.slice(0, 5)) {
    const base = { id: c.id, apelido: c.nickname, ml_id: c.external_user_id };
    const t = await tokenDaConta(c.id);
    if (!t.ok) { resultado.push({ ...base, conectada: false }); continue; }
    const u = await ml(`/users/${c.external_user_id}`, t.token);
    if (!u.ok) { resultado.push({ ...base, conectada: true, erro_de_leitura: true, pendencias: [] }); continue; }
    const d = u.dados || {};
    const pendencias = pendenciasDaConta(d);
    const podeVender = d.status?.sell?.allow === true;
    const podeAnunciar = d.status?.list?.allow === true;
    const apto = podeVender && pendencias.length === 0;
    const doc = String(d.identification?.type || "").toUpperCase() || null;
    resultado.push({
      ...base,
      conectada: true,
      apelido: d.nickname || c.nickname,
      apto,
      pode_vender: podeVender,
      pode_anunciar: podeAnunciar,
      limite_de_anuncios: apto && !podeAnunciar,
      // O ML manda o objeto "company" (quase sempre vazio) até em conta de CPF;
      // vale o tipo de documento. Sem documento, só razão social preenchida conta.
      pessoa_juridica: doc ? doc === "CNPJ" : !!(d.company?.corporate_name || d.company?.identification),
      documento: doc,
      reputacao: String(d.seller_reputation?.level_id || "").split("_").slice(1).join("_") || null,
      pendencias,
      origem: await origemDoUltimoEnvio(t.token, c.id),
    });
  }
  return responder(res, 200, { ok: true, contas: resultado, origem_esperada: `${ORIGEM.cidade}/${ORIGEM.estado}` });
}
