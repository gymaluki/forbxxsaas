-- "Meus Produtos" do vendedor: os produtos do catálogo que ele escolheu vender,
-- com o preço e se estão ativos. Antes ficava só na memória da tela e sumia
-- ao recarregar.

create table public.meus_produtos (
  user_id uuid not null references public.profiles(id) on delete cascade,
  product_id bigint not null references public.supplier_products(id) on delete cascade,
  price numeric(12,2) not null check (price > 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, product_id)
);
create trigger meus_produtos_touch before update on public.meus_produtos
  for each row execute function public.touch_updated_at();

alter table public.meus_produtos enable row level security;
create policy meus_produtos_own on public.meus_produtos for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
