-- Catálogo: o vendedor passa a ver também os produtos esgotados no fornecedor
-- (indisponivel_no_fornecedor). O painel mostra esses produtos no fim da lista,
-- com o botão "Indisponível", e o topo mostra "N produtos no catálogo · M com
-- estoque agora". Produto inativo continua escondido.
drop policy if exists prod_read on public.supplier_products;
create policy prod_read on public.supplier_products
  for select using (active or public.is_supplier());
