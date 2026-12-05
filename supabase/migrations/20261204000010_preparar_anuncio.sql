-- Tela "Preparar anúncio": dados que o Mercado Livre pede e só o vendedor sabe
-- (medidas da embalagem, voltagem...), guardados no rascunho como {"ATRIBUTO": "valor"}.
alter table public.listings add column if not exists atributos jsonb not null default '{}'::jsonb;
alter table public.listings add column if not exists updated_at timestamptz not null default now();

alter table public.listings drop constraint if exists listings_atributos_obj;
alter table public.listings add constraint listings_atributos_obj
  check (jsonb_typeof(atributos) = 'object' and pg_column_size(atributos) < 20000);
