// POST /api/ml/etiquetas-lote  { order_ids: [..] }  (fornecedor ou admin)
//
// Várias etiquetas num PDF só. Porte do supplier-labels-lote da FORNEXA.
//
// POR QUE
// O fornecedor despacha dezenas de pedidos por dia; cada etiqueta era um
// clique, uma espera e um arquivo, e o esquecido no meio só aparecia no fim do
// dia, com o pacote sobrando na bancada.
//
// Cada pedido passa pelas mesmas travas da etiqueta avulsa (gerarEtiqueta). Um
// pedido que falha não derruba o lote: o que não saiu volta no cabeçalho
// X-Recusados, para o fornecedor não imprimir 18 achando que pediu 20.

import { PDFDocument } from "pdf-lib";
import { usuarioLogado, responder } from "../base.js";
import { gerarEtiqueta, podeImprimir } from "./etiqueta.js";

const TETO = 20;

export default async function handler(req, res) {
  if (req.method !== "POST") return responder(res, 405, { erro: "use POST" });
  const usuario = await usuarioLogado(req);
  if (!usuario) return responder(res, 401, { erro: "Entre no painel de novo." });
  if (!(await podeImprimir(usuario))) return responder(res, 403, { erro: "Só o fornecedor imprime etiquetas." });

  const ids = [...new Set((Array.isArray(req.body?.order_ids) ? req.body.order_ids : []).map(Number))]
    .filter((n) => Number.isInteger(n) && n > 0)
    .slice(0, TETO);
  if (!ids.length) return responder(res, 400, { erro: "Nenhum pedido selecionado." });

  const juntas = await PDFDocument.create();
  const recusados = [];
  for (const id of ids) {
    try {
      const r = await gerarEtiqueta(id);
      if (!r.ok) { recusados.push({ pedido: id, motivo: r.erro }); continue; }
      const doc = await PDFDocument.load(r.pdf);
      const paginas = await juntas.copyPages(doc, doc.getPageIndices());
      paginas.forEach((p) => juntas.addPage(p));
    } catch (erro) {
      recusados.push({ pedido: id, motivo: "Não foi possível montar esta etiqueta." });
    }
  }
  if (juntas.getPageCount() === 0) return responder(res, 409, { erro: "Nenhuma etiqueta saiu.", recusados });

  const pdf = Buffer.from(await juntas.save());
  res.status(200);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="etiquetas-${juntas.getPageCount()}-paginas.pdf"`);
  res.setHeader("X-Recusados", String(recusados.length));
  res.setHeader("X-Recusados-Detalhe", encodeURIComponent(JSON.stringify(recusados.slice(0, 10))));
  res.end(pdf);
}
