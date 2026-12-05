-- Catálogo sincronizado da MS Digital (scraping em api/ms-digital-sync.js).
--
-- O catálogo do fornecedor continua sendo supplier_products. Esta migration
-- só acrescenta o que a sincronização precisa:
--   - reconhecer o produto pelo id do site da MS Digital, que não muda quando
--     a loja renomeia o produto (sem isso, renomear vira produto duplicado);
--   - saber de qual fornecedor veio cada produto;
--   - descrição, fotos e medidas da embalagem, que o Mercado Livre exige
--     para criar o anúncio;
--   - marcar o produto que sumiu do site como indisponível, sem apagar
--     (pedidos e anúncios antigos continuam apontando para ele);
--   - um registro de cada rodada, para dar para conferir se rodou e o que fez.

alter table public.supplier_products
  add column fornecedor text not null default 'MS Digital',
  add column fornecedor_produto_id text,
  add column description text,
  add column images text[] not null default '{}',
  add column indisponivel_no_fornecedor boolean not null default false,
  add column altura_cm numeric(8,2),
  add column largura_cm numeric(8,2),
  add column comprimento_cm numeric(8,2),
  add column peso_g integer,
  add column updated_at timestamptz not null default now();

-- Um produto do site corresponde a uma linha só, por fornecedor.
create unique index supplier_products_fornecedor_produto_uidx
  on public.supplier_products (fornecedor, fornecedor_produto_id)
  where fornecedor_produto_id is not null;
create index supplier_products_fornecedor_idx on public.supplier_products (fornecedor);

create trigger supplier_products_touch before update on public.supplier_products
  for each row execute function public.touch_updated_at();

-- O vendedor só enxerga o que dá para vender: ativo e disponível no fornecedor.
-- Fornecedor e dono continuam vendo tudo, para precificar e ativar.
drop policy prod_read on public.supplier_products;
create policy prod_read on public.supplier_products for select to authenticated
  using ((active and not indisponivel_no_fornecedor) or public.is_supplier());

-- Registro das rodadas de sincronização. Só o servidor escreve; dono e
-- fornecedor leem, para conferir no painel quando foi a última e se deu certo.
create table public.sync_runs (
  id bigserial primary key,
  contexto text not null,
  mensagem text not null,
  detalhes jsonb,
  created_at timestamptz not null default now()
);
create index sync_runs_contexto_idx on public.sync_runs (contexto, created_at desc);
alter table public.sync_runs enable row level security;
create policy sync_runs_read on public.sync_runs for select to authenticated using (public.is_supplier());
