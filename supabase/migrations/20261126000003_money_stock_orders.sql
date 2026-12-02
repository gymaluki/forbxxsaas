-- ============ REGRAS DE TAXA (editaveis) ============
create table public.fee_rules (
  marketplace text not null,
  listing_type text not null,
  commission_pct numeric(5,4) not null check (commission_pct >= 0 and commission_pct < 1),
  -- faixas ascendentes: {"max":79,"fee":6.75} ou {"max":12.5,"pct_of_price":0.5}; acima da ultima faixa = 0
  fixed_tiers jsonb not null default '[]',
  shipping_default numeric(10,2) not null default 0,
  verificado boolean not null default false,
  nota text,
  updated_at timestamptz not null default now(),
  primary key (marketplace, listing_type)
);
alter table public.fee_rules enable row level security;
create policy fee_read on public.fee_rules for select to authenticated using (true);
create policy fee_supplier_write on public.fee_rules for all to authenticated using (public.is_supplier()) with check (public.is_supplier());

insert into public.fee_rules (marketplace, listing_type, commission_pct, fixed_tiers, shipping_default, verificado, nota) values
('mercado_livre','classico',0.12,
 '[{"max":12.5,"pct_of_price":0.5},{"max":29,"fee":6.25},{"max":50,"fee":6.5},{"max":79,"fee":6.75}]',15.00,false,
 'Referencia: comissao media 10-14% por categoria + custo fixo por faixa abaixo de R$79. As regras mudaram em 2026: confirmar na tabela oficial e ajustar. Frete e estimativa ate a integracao trazer o valor real.'),
('mercado_livre','premium',0.17,
 '[{"max":12.5,"pct_of_price":0.5},{"max":29,"fee":6.25},{"max":50,"fee":6.5},{"max":79,"fee":6.75}]',15.00,false,
 'Referencia: comissao media 15-19% por categoria. Confirmar na tabela oficial.'),
('shopee','padrao',0.14,'[{"max":1000000,"fee":4.0}]',12.00,false,
 'PLACEHOLDER sem verificacao: confirmar taxas da Shopee Brasil antes de usar.');

-- ============ CAMPOS NOVOS ============
alter table public.listings add column listing_type text not null default 'classico';
alter table public.orders
  add column listing_type text not null default 'classico',
  add column unit_price numeric(12,2) not null default 0,
  add column commission numeric(12,2) not null default 0,
  add column fixed_fee numeric(12,2) not null default 0,
  add column profit numeric(12,2) generated always as (total - cost - marketplace_fee - shipping_cost) stored;

-- ============ CALCULO DE TAXAS ============
create or replace function public.calc_fees(p_marketplace text, p_listing_type text, p_unit_price numeric, p_qty int)
returns table(commission numeric, fixed_fee numeric, shipping numeric)
language plpgsql stable set search_path = public as $$
declare r public.fee_rules; t jsonb; f numeric := 0;
begin
  select * into r from public.fee_rules where marketplace = p_marketplace and listing_type = p_listing_type;
  if not found then select * into r from public.fee_rules where marketplace = p_marketplace order by listing_type limit 1; end if;
  if not found then raise exception 'sem regra de taxa para %', p_marketplace; end if;
  for t in select * from jsonb_array_elements(r.fixed_tiers) loop
    if p_unit_price < (t->>'max')::numeric then
      if t ? 'pct_of_price' then f := p_unit_price * (t->>'pct_of_price')::numeric;
      else f := (t->>'fee')::numeric; end if;
      exit;
    end if;
  end loop;
  commission := round(p_unit_price * p_qty * r.commission_pct, 2);
  fixed_fee  := round(f * p_qty, 2);
  shipping   := r.shipping_default;
  return next;
end $$;

-- ============ PRECO SUGERIDO PARA UMA MARGEM-ALVO ============
create or replace function public.suggest_price(p_product_id bigint, p_margin numeric, p_marketplace text default 'mercado_livre', p_listing_type text default 'classico')
returns numeric language plpgsql stable set search_path = public as $$
declare r public.fee_rules; c numeric; ship numeric; t jsonb; lo numeric := 0; hi numeric;
        fee numeric; pct numeric; price numeric; best numeric; denom numeric;
begin
  select cost into c from public.supplier_products where id = p_product_id;
  if c is null then raise exception 'produto nao encontrado'; end if;
  if p_margin < 0 or p_margin >= 0.9 then raise exception 'margem invalida'; end if;
  select * into r from public.fee_rules where marketplace = p_marketplace and listing_type = p_listing_type;
  if not found then raise exception 'sem regra de taxa'; end if;
  ship := r.shipping_default;
  for t in select * from jsonb_array_elements(r.fixed_tiers || '[{"max":1000000000,"fee":0}]'::jsonb) loop
    hi := (t->>'max')::numeric;
    fee := coalesce((t->>'fee')::numeric, 0);
    pct := coalesce((t->>'pct_of_price')::numeric, 0);
    denom := 1 - r.commission_pct - p_margin - pct;
    if denom > 0 then
      price := (c + fee + ship) / denom;
      if price >= lo and price < hi then best := price; exit; end if;
    end if;
    lo := hi;
  end loop;
  if best is null then raise exception 'nao foi possivel calcular o preco'; end if;
  return floor(best) + 0.90;
end $$;

-- ============ IMPORTAR ESTOQUE DO FORNECEDOR ============
create or replace function public.import_supplier_stock(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb; ins int := 0; upd int := 0; errs jsonb := '[]'; n int := 0; was_new boolean;
        v_sku text; v_name text; v_cost numeric; v_stock int;
begin
  if not public.is_supplier() then raise exception 'apenas fornecedor'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 5000 then raise exception 'lista invalida'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    n := n + 1;
    begin
      v_sku := nullif(trim(r->>'sku'), '');
      v_name := nullif(trim(r->>'name'), '');
      v_cost := replace(coalesce(r->>'cost','x'), ',', '.')::numeric;
      v_stock := (r->>'stock')::numeric::int;
      if v_sku is null or v_name is null or v_cost < 0 or v_stock < 0 then raise exception 'dados invalidos'; end if;
      insert into public.supplier_products (sku, name, category, cost, stock, image_url, active)
      values (v_sku, v_name, nullif(trim(r->>'category'),''), v_cost, v_stock, nullif(trim(r->>'image_url'),''), true)
      on conflict (sku) do update set name = excluded.name, category = excluded.category, cost = excluded.cost,
        stock = excluded.stock, image_url = coalesce(excluded.image_url, public.supplier_products.image_url), active = true
      returning (xmax = 0) into was_new;
      if was_new then ins := ins + 1; else upd := upd + 1; end if;
    exception when others then
      errs := errs || jsonb_build_object('linha', n, 'erro', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('inseridos', ins, 'atualizados', upd, 'erros', errs);
end $$;

-- ============ CRIAR PEDIDO SIMULADO (para testar o fluxo sem Mercado Livre) ============
create or replace function public.simulate_order(p_listing_id bigint, p_qty int default 1, p_buyer text default 'Cliente teste')
returns bigint language plpgsql security definer set search_path = public as $$
declare l public.listings; p public.supplier_products; fx record; oid bigint; v_total numeric;
begin
  if auth.uid() is null then raise exception 'login necessario'; end if;
  if p_qty < 1 or p_qty > 100 then raise exception 'quantidade invalida'; end if;
  select * into l from public.listings where id = p_listing_id and user_id = auth.uid();
  if not found then raise exception 'anuncio nao encontrado'; end if;
  select * into p from public.supplier_products where id = l.product_id and active for update;
  if not found then raise exception 'produto indisponivel'; end if;
  if p.stock < p_qty then raise exception 'estoque insuficiente'; end if;
  select * into fx from public.calc_fees(l.marketplace, l.listing_type, l.price, p_qty);
  v_total := round(l.price * p_qty, 2);
  insert into public.orders (user_id, account_id, marketplace, external_order_id, listing_id, product_id, qty, buyer_name,
     unit_price, total, cost, commission, fixed_fee, marketplace_fee, shipping_cost, listing_type, status)
  values (auth.uid(), l.account_id, l.marketplace, 'SIM-' || gen_random_uuid(), l.id, p.id, p_qty, left(p_buyer, 80),
     l.price, v_total, round(p.cost * p_qty, 2), fx.commission, fx.fixed_fee, fx.commission + fx.fixed_fee, fx.shipping, l.listing_type, 'novo')
  returning id into oid;
  update public.supplier_products set stock = stock - p_qty where id = p.id;
  insert into public.order_events (order_id, type, payload) values (oid, 'criado', jsonb_build_object('simulado', true, 'qty', p_qty));
  return oid;
end $$;

-- ============ MUDAR STATUS / LANCAR RASTREIO ============
create or replace function public.set_order_status(p_order_id bigint, p_status text, p_tracking text default null)
returns void language plpgsql security definer set search_path = public as $$
declare o public.orders; ok boolean; sup boolean := public.is_supplier();
begin
  if auth.uid() is null then raise exception 'login necessario'; end if;
  select * into o from public.orders where id = p_order_id for update;
  if not found then raise exception 'pedido nao encontrado'; end if;
  if not sup and not (o.user_id = auth.uid() and p_status = 'cancelado' and o.status = 'novo') then
    raise exception 'sem permissao';
  end if;
  ok := (o.status = 'novo' and p_status in ('em_separacao','cancelado'))
     or (o.status = 'em_separacao' and p_status in ('despachado','cancelado'))
     or (o.status = 'despachado' and p_status in ('entregue','devolvido'))
     or (o.status = 'entregue' and p_status = 'devolvido');
  if not ok then raise exception 'transicao invalida: % -> %', o.status, p_status; end if;
  if p_status = 'despachado' and nullif(trim(coalesce(p_tracking,'')),'') is null then
    raise exception 'informe o codigo de rastreio';
  end if;
  update public.orders set status = p_status,
     tracking_code = case when p_status = 'despachado' then trim(p_tracking) else tracking_code end
   where id = o.id;
  if p_status = 'cancelado' and o.product_id is not null then
    update public.supplier_products set stock = stock + o.qty where id = o.product_id;
  end if;
  insert into public.order_events (order_id, type, payload)
  values (o.id, p_status, jsonb_build_object('de', o.status, 'rastreio', p_tracking, 'por', auth.uid()));
end $$;

-- permissoes: so usuarios logados
revoke execute on function public.import_supplier_stock(jsonb) from public, anon;
revoke execute on function public.simulate_order(bigint,int,text) from public, anon;
revoke execute on function public.set_order_status(bigint,text,text) from public, anon;
grant execute on function public.import_supplier_stock(jsonb) to authenticated;
grant execute on function public.simulate_order(bigint,int,text) to authenticated;
grant execute on function public.set_order_status(bigint,text,text) to authenticated;
revoke execute on function public.calc_fees(text,text,numeric,int) from public, anon;
revoke execute on function public.suggest_price(bigint,numeric,text,text) from public, anon;
grant execute on function public.calc_fees(text,text,numeric,int) to authenticated;
grant execute on function public.suggest_price(bigint,numeric,text,text) to authenticated;
