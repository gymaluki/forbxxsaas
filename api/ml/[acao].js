// Porta de entrada única das rotas do Mercado Livre: /api/ml/<acao>.
//
// POR QUE UM ARQUIVO SÓ
// No plano grátis da Vercel cada arquivo em api/ vira uma função, e o limite é
// 12 por projeto. Cada rota mora em _lib/ml/rotas/<acao>.js (que não conta como
// função) e este arquivo só despacha. Os endereços continuam os mesmos.

import publicar from "../_lib/ml/rotas/publicar.js";
import atualizar from "../_lib/ml/rotas/atualizar.js";
import conectar from "../_lib/ml/rotas/conectar.js";
import retorno from "../_lib/ml/rotas/retorno.js";
import notificacoes from "../_lib/ml/rotas/notificacoes.js";
import sincronizar from "../_lib/ml/rotas/sincronizar.js";
import etiqueta from "../_lib/ml/rotas/etiqueta.js";
import dace from "../_lib/ml/rotas/dace.js";
import emitirDce from "../_lib/ml/rotas/emitir-dce.js";
import estoqueAnuncios from "../_lib/ml/rotas/estoque-anuncios.js";
import taxas from "../_lib/ml/rotas/taxas.js";
import conta from "../_lib/ml/rotas/conta.js";
import renovarCaidas from "../_lib/ml/rotas/renovar-caidas.js";
import etiquetasLote from "../_lib/ml/rotas/etiquetas-lote.js";
import envios from "../_lib/ml/rotas/envios.js";
import pendencias from "../_lib/ml/rotas/pendencias.js";

const ROTAS = {
  publicar,
  atualizar,
  conectar,
  retorno,
  notificacoes,
  sincronizar,
  etiqueta,
  dace,
  "emitir-dce": emitirDce,
  "estoque-anuncios": estoqueAnuncios,
  taxas,
  conta,
  "renovar-caidas": renovarCaidas,
  "etiquetas-lote": etiquetasLote,
  envios,
  pendencias,
};

export default async function handler(req, res) {
  const acao = String(req.query?.acao || "");
  const rota = Object.prototype.hasOwnProperty.call(ROTAS, acao) ? ROTAS[acao] : null;
  if (!rota) {
    res.statusCode = 404;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.end(JSON.stringify({ erro: "Rota não encontrada." }));
  }
  return rota(req, res);
}
