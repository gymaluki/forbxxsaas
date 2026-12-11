// GET /api/ml/retorno?code=...&state=...
// O Mercado Livre manda o navegador do vendedor para cá depois que ele
// autoriza o app. Troca o code pelos tokens, guarda a conta e devolve o
// vendedor ao painel com ?ml=conectado ou ?ml=erro&motivo=...

import { db, umaLinha, registrar, enderecoDoPainel, ml, origemPermitida } from "../base.js";
import { lerEstado } from "../estado.js";

function voltar(res, painel, query) {
  res.statusCode = 302;
  res.setHeader("Location", `${painel}/?${query}#integ`);
  res.end();
}

export default async function handler(req, res) {
  const { code, state, error } = req.query || {};
  const estado = lerEstado(state);
  // Volta para o endereço de onde o vendedor saiu (é lá que ele está logado).
  const painel = origemPermitida(estado?.volta) || enderecoDoPainel(req);

  if (error) return voltar(res, painel, "ml=erro&motivo=recusado");
  if (!code || !state) return voltar(res, painel, "ml=erro&motivo=parametros");

  const vendedorId = estado?.vendedorId;
  if (!vendedorId) {
    await registrar("ml-retorno", "State do OAuth inválido, vencido ou forjado", null);
    return voltar(res, painel, "ml=erro&motivo=expirou");
  }

  try {
    const troca = await fetch("https://api.mercadolibre.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: process.env.ML_CLIENT_ID || "",
        client_secret: process.env.ML_CLIENT_SECRET || "",
        code: String(code),
        redirect_uri: process.env.ML_REDIRECT_URI || "",
      }),
    });
    const tokens = await troca.json().catch(() => ({}));
    if (!troca.ok || !tokens.access_token) {
      await registrar("ml-retorno", "Falha ao trocar o code pelos tokens", tokens);
      return voltar(res, painel, "ml=erro&motivo=token");
    }

    const mlUserId = String(tokens.user_id);
    const perfil = await ml(`/users/${mlUserId}`, tokens.access_token);
    const apelido = perfil.ok ? perfil.dados?.nickname || null : null;

    // Uma conta do Mercado Livre pertence a uma conta do Forboox só. Se fosse
    // de duas, não daria para saber de quem é cada venda que chega.
    const existente = await umaLinha(
      `marketplace_accounts?marketplace=eq.mercado_livre&external_user_id=eq.${encodeURIComponent(mlUserId)}&select=id,user_id,status`
    );
    // Se a conta foi desconectada no outro login, ela está livre: passa para
    // quem está conectando agora. Só barra se ainda estiver ativa em outro login.
    const livre = existente && ["removida", "desconectada"].includes(existente.status);
    if (existente && existente.user_id !== vendedorId && !livre) {
      await registrar("ml-retorno", "Conta do Mercado Livre já ligada a outra conta do Forboox", {
        ml_user_id: mlUserId,
        tentou: vendedorId,
      });
      return voltar(res, painel, "ml=erro&motivo=conta_ja_ligada");
    }

    let contaId = existente?.id;
    if (contaId) {
      await db(`marketplace_accounts?id=eq.${contaId}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          user_id: vendedorId,
          status: "ativa",
          nickname: apelido,
          connected_at: new Date().toISOString(),
        }),
      });
    } else {
      const criada = await db("marketplace_accounts", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          user_id: vendedorId,
          marketplace: "mercado_livre",
          external_user_id: mlUserId,
          nickname: apelido,
          status: "ativa",
        }),
      });
      contaId = criada[0].id;
    }

    await db("marketplace_tokens?on_conflict=account_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({
        account_id: contaId,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        expires_at: new Date(Date.now() + (tokens.expires_in || 21600) * 1000).toISOString(),
        updated_at: new Date().toISOString(),
      }),
    });

    return voltar(res, painel, "ml=conectado");
  } catch (erro) {
    await registrar("ml-retorno", "Erro inesperado ao conectar", { erro: String(erro?.message || erro) });
    return voltar(res, painel, "ml=erro&motivo=interno");
  }
}
