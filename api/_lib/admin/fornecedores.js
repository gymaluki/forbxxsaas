// Acesso de fornecedores ao portal. Porte de supplier-create-access e
// supplier-revoke-access da FORNEXA. Só o admin chama.
//
//   POST /api/admin/fornecedores          lista os logins de fornecedor
//   POST /api/admin/criar-fornecedor      { nome, email } cria o login já
//                                         confirmado, com senha forte, e devolve a
//                                         senha UMA vez (não é gravada nem logada)
//   POST /api/admin/remover-fornecedor    { id } apaga o login (só de fornecedor);
//                                         libera o e-mail para recriar depois

import crypto from "node:crypto";
import { db, umaLinha, usuarioLogado, responder, registrar } from "../ml/base.js";
import { chaveSecreta, urlDoProjeto } from "../chavesSupabase.js";

async function soAdmin(req, res) {
  const u = await usuarioLogado(req);
  if (!u) { responder(res, 401, { erro: "Entre no painel de novo." }); return null; }
  const p = await umaLinha(`profiles?id=eq.${u.id}&select=role`);
  if (p?.role !== "admin") { responder(res, 403, { erro: "Só o administrador gerencia fornecedores." }); return null; }
  return u;
}

async function authAdmin(caminho, opcoes = {}) {
  const chave = chaveSecreta();
  const r = await fetch(`${urlDoProjeto()}/auth/v1/admin/${caminho}`, {
    ...opcoes,
    headers: { apikey: chave, Authorization: `Bearer ${chave}`, "Content-Type": "application/json", ...opcoes.headers },
  });
  const texto = await r.text();
  let dados = null;
  try { dados = texto ? JSON.parse(texto) : null; } catch { dados = null; }
  return { ok: r.ok, status: r.status, dados };
}

/** 16 caracteres com maiúscula, minúscula, número e símbolo, sem letras ambíguas. */
export function senhaForte() {
  const grupos = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnpqrstuvwxyz", "23456789", "!@#$%*?"];
  const todos = grupos.join("");
  const escolher = (g) => g[crypto.randomInt(g.length)];
  const c = grupos.map(escolher);
  while (c.length < 16) c.push(escolher(todos));
  for (let i = c.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [c[i], c[j]] = [c[j], c[i]]; }
  return c.join("");
}

export async function listar(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  if (!(await soAdmin(req, res))) return;
  const perfis = (await db("profiles?role=eq.supplier&select=id,nome,created_at&order=created_at.desc")) || [];
  const lista = [];
  for (const p of perfis.slice(0, 100)) {
    const a = await authAdmin(`users/${p.id}`);
    lista.push({ id: p.id, nome: p.nome, email: a.dados?.email || null, criado_em: p.created_at, ultimo_acesso: a.dados?.last_sign_in_at || null });
  }
  return responder(res, 200, { ok: true, fornecedores: lista });
}

export async function criar(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  const admin = await soAdmin(req, res);
  if (!admin) return;
  const nome = String(req.body?.nome || "").trim().slice(0, 80);
  const email = String(req.body?.email || "").trim().toLowerCase();
  if (nome.length < 2) return responder(res, 400, { erro: "Informe o nome do fornecedor." });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return responder(res, 400, { erro: "E-mail inválido." });

  const senha = senhaForte();
  const r = await authAdmin("users", { method: "POST", body: JSON.stringify({ email, password: senha, email_confirm: true, user_metadata: { nome } }) });
  if (!r.ok) {
    const msg = JSON.stringify(r.dados || {});
    if (r.status === 422 || /already|exists|registered/i.test(msg)) return responder(res, 409, { erro: "Já existe uma conta com esse e-mail." });
    return responder(res, 502, { erro: "Não foi possível criar o login." });
  }
  const id = r.dados?.id || r.dados?.user?.id;
  // O gatilho handle_new_user cria o perfil como vendedor; aqui vira fornecedor.
  await db(`profiles?id=eq.${id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ role: "supplier", nome }) });
  await registrar("admin-fornecedor", "Acesso de fornecedor criado", { fornecedor: id, por: admin.id });
  return responder(res, 200, { ok: true, id, email, senha });
}

export async function remover(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  const admin = await soAdmin(req, res);
  if (!admin) return;
  const id = String(req.body?.id || "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return responder(res, 400, { erro: "Fornecedor inválido." });
  if (id === admin.id) return responder(res, 400, { erro: "Você não pode remover o seu próprio acesso." });
  const p = await umaLinha(`profiles?id=eq.${id}&select=role`);
  // Nunca apaga vendedor nem admin por aqui.
  if (p?.role !== "supplier") return responder(res, 404, { erro: "Fornecedor não encontrado." });
  const r = await authAdmin(`users/${id}`, { method: "DELETE" });
  if (!r.ok && r.status !== 404) return responder(res, 502, { erro: "Não foi possível remover o acesso." });
  await registrar("admin-fornecedor", "Acesso de fornecedor removido", { fornecedor: id, por: admin.id });
  return responder(res, 200, { ok: true });
}
