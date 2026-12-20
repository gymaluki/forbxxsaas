// Porta de entrada das rotas do administrador: /api/admin/<acao>.
// Um arquivo só pelo mesmo motivo de api/ml/[acao].js (limite de funções da Vercel grátis).

import { listar, criar, remover } from "../_lib/admin/fornecedores.js";
import { meusBumps, suportePedido, suportes, suporteAtendido, acessoExtra, bumpCompradores } from "../_lib/admin/bumps.js";

const ROTAS = {
  fornecedores: listar,
  "criar-fornecedor": criar,
  "remover-fornecedor": remover,
  "meus-bumps": meusBumps,
  "suporte-pedido": suportePedido,
  suportes,
  "suporte-atendido": suporteAtendido,
  "bump-compradores": bumpCompradores,
  "acesso-extra": acessoExtra,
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
