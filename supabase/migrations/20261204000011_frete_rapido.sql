-- Frete grátis rápido abaixo de R$ 79: escolha do vendedor na tela Preparar anúncio.
alter table public.listings add column if not exists frete_rapido boolean not null default false;
