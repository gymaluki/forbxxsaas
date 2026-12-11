// POST /api/ml/conectar  (painel, com o token da sessão no Authorization)
// Devolve { url } da tela de autorização do Mercado Livre. O painel manda o
// vendedor para lá; na volta, o Mercado Livre chama /api/ml/retorno.

import { usuarioLogado, responder, origemPermitida } from "../base.js";
import { assinarEstado } from "../estado.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });

  const usuario = await usuarioLogado(req);
  if (!usuario) return responder(res, 401, { erro: "Entre no painel de novo." });

  const clientId = process.env.ML_CLIENT_ID;
  const redirectUri = process.env.ML_REDIRECT_URI;
  if (!clientId || !redirectUri || !process.env.ML_CLIENT_SECRET) {
    return responder(res, 503, { erro: "A integração com o Mercado Livre ainda não foi configurada." });
  }

  const url =
    "https://auth.mercadolivre.com.br/authorization" +
    `?response_type=code&client_id=${encodeURIComponent(clientId)}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&state=${encodeURIComponent(assinarEstado(usuario.id, origemPermitida(req.headers.origin)))}`;

  return responder(res, 200, { url });
}
