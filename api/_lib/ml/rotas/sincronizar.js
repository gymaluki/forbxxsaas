// POST /api/ml/sincronizar  (painel, com o token da sessão)
//
// Busca no Mercado Livre os pedidos dos últimos 15 dias das contas do vendedor
// logado e importa os que ainda não estão no Forboox. É a rede de segurança do
// webhook — e, na prévia protegida por login da Vercel, o único caminho, porque
// o Mercado Livre não consegue chamar o webhook atrás da proteção.

import { db, usuarioLogado, responder, ml, registrar } from "../base.js";
import { tokenDaConta } from "../token.js";
import { importarPedido } from "../pedidos.js";

const DIAS = 15;
const POR_PAGINA = 50;
const MAX_PAGINAS = 6;

export default async function handler(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  const usuario = await usuarioLogado(req);
  if (!usuario) return responder(res, 401, { erro: "Entre no painel de novo." });

  const contas = await db(
    `marketplace_accounts?user_id=eq.${usuario.id}&marketplace=eq.mercado_livre&status=neq.removida&select=id,external_user_id,nickname`
  );
  if (!contas.length) return responder(res, 200, { ok: true, contas: 0, mensagem: "Nenhuma conta do Mercado Livre conectada." });

  const desde = new Date(Date.now() - DIAS * 86400000).toISOString();
  const resumo = [];

  for (const conta of contas) {
    const t = await tokenDaConta(conta.id);
    if (!t.ok) {
      resumo.push({ conta: conta.nickname, erro: "Reconecte esta conta do Mercado Livre." });
      continue;
    }
    let criados = 0, jaExistiam = 0, cancelados = 0, ignorados = 0, falhas = 0;
    const erros = [];
    for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
      const busca = await ml(
        `/orders/search?seller=${conta.external_user_id}&order.date_created.from=${encodeURIComponent(desde)}` +
          `&sort=date_desc&limit=${POR_PAGINA}&offset=${pagina * POR_PAGINA}`,
        t.token
      );
      if (!busca.ok) {
        falhas++;
        await registrar("ml-sincronizar", "Busca de pedidos recusada", { conta: conta.id, status: busca.status, dados: busca.dados });
        break;
      }
      const pedidos = busca.dados?.results || [];
      for (const p of pedidos) {
        for (const r of await importarPedido(t.token, p.id)) {
          if (!r?.ok) { falhas++; erros.push({ order_id: String(r?.order_id || p.id), motivo: String(r?.motivo || "falha ao importar") }); }
          else if (r.acao === "criado") criados++;
          else if (r.acao === "cancelado") cancelados++;
          else if (String(r.acao || "").startsWith("ignorado")) ignorados++;
          else jaExistiam++;
        }
      }
      if (pedidos.length < POR_PAGINA) break;
    }
    // Guardado por vendedor: a tela de Pedidos mostra o que não entrou e por quê
    // (porte do ml-pending-issues da FORNEXA).
    if (erros.length) await registrar("ml-sincronizar-falhas", "Alguns pedidos não entraram", { user_id: usuario.id, conta: conta.id, erros: erros.slice(0, 50) });
    resumo.push({ conta: conta.nickname, criados, ja_existiam: jaExistiam, cancelados, ignorados, falhas });
  }

  return responder(res, 200, { ok: true, resumo });
}
