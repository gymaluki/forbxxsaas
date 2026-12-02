create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'seller' check (role in ('seller','supplier','admin')),
  nome text, loja text, wpp text, nome_devolucao text,
  categorias text[] not null default '{}',
  dce_auto boolean not null default true,
  plano text not null default 'mensal',
  created_at timestamptz not null default now()
);

create or replace function public.is_supplier() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role in ('supplier','admin'));
$$;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, nome) values (new.id, split_part(new.email,'@',1));
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create table public.marketplace_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  marketplace text not null check (marketplace in ('mercado_livre','shopee')),
  external_user_id text not null,
  nickname text,
  status text not null default 'ativa',
  connected_at timestamptz not null default now(),
  unique (marketplace, external_user_id)
);

-- tokens ficam separados e sem nenhuma policy: so o servidor (service role) acessa
create table public.marketplace_tokens (
  account_id uuid primary key references public.marketplace_accounts(id) on delete cascade,
  access_token text not null,
  refresh_token text not null,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);

create table public.supplier_products (
  id bigserial primary key,
  sku text unique,
  name text not null,
  category text,
  cost numeric(12,2) not null check (cost >= 0),
  stock integer not null default 0 check (stock >= 0),
  image_url text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.listings (
  id bigserial primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  account_id uuid references public.marketplace_accounts(id) on delete set null,
  product_id bigint not null references public.supplier_products(id),
  marketplace text not null,
  external_item_id text,
  title text not null,
  price numeric(12,2) not null check (price >= 0),
  status text not null default 'rascunho',
  created_at timestamptz not null default now(),
  unique (marketplace, external_item_id)
);

create table public.orders (
  id bigserial primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  account_id uuid references public.marketplace_accounts(id) on delete set null,
  marketplace text not null,
  external_order_id text not null,
  listing_id bigint references public.listings(id) on delete set null,
  product_id bigint references public.supplier_products(id),
  qty integer not null default 1 check (qty > 0),
  buyer_name text,
  total numeric(12,2) not null default 0,
  cost numeric(12,2) not null default 0,
  marketplace_fee numeric(12,2) not null default 0,
  shipping_cost numeric(12,2) not null default 0,
  status text not null default 'novo'
    check (status in ('novo','em_separacao','despachado','entregue','cancelado','devolvido')),
  external_shipment_id text,
  tracking_code text,
  raw jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (marketplace, external_order_id)
);
create index orders_user_idx on public.orders (user_id, created_at desc);
create index orders_status_idx on public.orders (status);

create table public.order_events (
  id bigserial primary key,
  order_id bigint not null references public.orders(id) on delete cascade,
  type text not null,
  payload jsonb,
  created_at timestamptz not null default now()
);

-- entrada bruta das notificacoes (dedupe por idempotency_key)
create table public.webhook_events (
  id bigserial primary key,
  marketplace text not null,
  topic text,
  resource text,
  external_user_id text,
  idempotency_key text not null unique,
  payload jsonb,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  error text
);

create table public.tickets (
  id bigserial primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  order_id bigint references public.orders(id) on delete set null,
  subject text not null,
  status text not null default 'aberto' check (status in ('aberto','resolvido')),
  created_at timestamptz not null default now()
);
create table public.ticket_messages (
  id bigserial primary key,
  ticket_id bigint not null references public.tickets(id) on delete cascade,
  author_id uuid not null references public.profiles(id),
  body text not null,
  created_at timestamptz not null default now()
);

create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
create trigger orders_touch before update on public.orders for each row execute function public.touch_updated_at();

alter table public.profiles enable row level security;
alter table public.marketplace_accounts enable row level security;
alter table public.marketplace_tokens enable row level security;
alter table public.supplier_products enable row level security;
alter table public.listings enable row level security;
alter table public.orders enable row level security;
alter table public.order_events enable row level security;
alter table public.webhook_events enable row level security;
alter table public.tickets enable row level security;
alter table public.ticket_messages enable row level security;

create policy profiles_self_read on public.profiles for select to authenticated using (id = auth.uid() or public.is_supplier());
create policy profiles_self_update on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid() and role = (select role from public.profiles where id = auth.uid()));

create policy acc_own_read on public.marketplace_accounts for select to authenticated using (user_id = auth.uid());
create policy acc_own_delete on public.marketplace_accounts for delete to authenticated using (user_id = auth.uid());

create policy prod_read on public.supplier_products for select to authenticated using (active or public.is_supplier());
create policy prod_supplier_write on public.supplier_products for all to authenticated using (public.is_supplier()) with check (public.is_supplier());

create policy list_own on public.listings for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy orders_own_read on public.orders for select to authenticated using (user_id = auth.uid() or public.is_supplier());
create policy orders_supplier_update on public.orders for update to authenticated using (public.is_supplier()) with check (public.is_supplier());

create policy ev_read on public.order_events for select to authenticated using (
  exists (select 1 from public.orders o where o.id = order_id and (o.user_id = auth.uid() or public.is_supplier())));

create policy tk_own on public.tickets for all to authenticated using (user_id = auth.uid() or public.is_supplier()) with check (user_id = auth.uid() or public.is_supplier());
create policy tkm_read on public.ticket_messages for select to authenticated using (
  exists (select 1 from public.tickets t where t.id = ticket_id and (t.user_id = auth.uid() or public.is_supplier())));
create policy tkm_insert on public.ticket_messages for insert to authenticated with check (
  author_id = auth.uid() and exists (select 1 from public.tickets t where t.id = ticket_id and (t.user_id = auth.uid() or public.is_supplier())));
