-- Integração com o Mercado Livre (funções em api/ml/*).
--
-- Conta: marketplace_accounts (quem vê é o dono da conta) + marketplace_tokens
-- (sem policy nenhuma: só o servidor lê os tokens).
-- Anúncio: listings ganha o que o Mercado Livre devolve ao publicar.
-- Pedido: importar_pedido_ml grava o pedido, baixa o estoque e registra o
-- evento numa transação só, e ignora pedido repetido (o Mercado Livre reenvia
-- a mesma notificação várias vezes).

-- ---------- CONTA ----------
-- 'ativa' | 'desconectada' (refresh token morreu: o vendedor precisa reconectar)
alter table public.marketplace_accounts
  add constraint marketplace_accounts_status_chk check (status in ('ativa','desconectada'));

-- ---------- ANÚNCIO ----------
alter table public.listings
  add column category_id text,
  add column permalink text,
  add column quantity integer not null default 10 check (quantity between 1 and 999),
  add column last_error text,
  add column published_at timestamptz;
alter table public.listings
  add constraint listings_status_chk check (status in ('rascunho','publicando','publicado','pausado','erro','encerrado'));

-- O vendedor cria e edita o próprio rascunho, mas quem diz que o anúncio foi
-- publicado é o servidor: senão daria para marcar como publicado um anúncio
-- que não existe no Mercado Livre.
drop policy list_own on public.listings;
create policy list_own_read on public.listings for select to authenticated using (user_id = auth.uid());
create policy list_own_insert on public.listings for insert to authenticated
  with check (user_id = auth.uid() and status = 'rascunho' and external_item_id is null);
create policy list_own_update on public.listings for update to authenticated
  using (user_id = auth.uid() and status in ('rascunho','erro'))
  with check (user_id = auth.uid() and status in ('rascunho','erro') and external_item_id is null);
create policy list_own_delete on public.listings for delete to authenticated
  using (user_id = auth.uid() and external_item_id is null);

create index listings_external_idx on public.listings (marketplace, external_item_id);

-- ---------- PEDIDO ----------
alter table public.orders add column external_item_id text;

create or replace function public.importar_pedido_ml(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_acc public.marketplace_accounts;
  v_list public.listings;
  v_prod public.supplier_products;
  v_id bigint;
  v_qty int := greatest(1, coalesce((p->>'qty')::int, 1));
  v_status text := coalesce(p->>'status', 'novo');
  v_atual public.orders;
begin
  select * into v_acc from public.marketplace_accounts
   where marketplace = 'mercado_livre' and external_user_id = p->>'seller_id';
  if not found then return jsonb_build_object('ok', false, 'motivo', 'conta_desconhecida'); end if;

  select * into v_list from public.listings
   where marketplace = 'mercado_livre' and external_item_id = p->>'item_id';
  if found then select * into v_prod from public.supplier_products where id = v_list.product_id; end if;

  -- Pedido já conhecido: só acompanha cancelamento vindo do Mercado Livre.
  select * into v_atual from public.orders
   where marketplace = 'mercado_livre' and external_order_id = p->>'order_id' for update;
  if found then
    if v_status = 'cancelado' and v_atual.status in ('novo','em_separacao') then
      update public.orders set status = 'cancelado', raw = p->'raw' where id = v_atual.id;
      if v_atual.product_id is not null then
        update public.supplier_products set stock = stock + v_atual.qty where id = v_atual.product_id;
      end if;
      insert into public.order_events (order_id, type, payload)
      values (v_atual.id, 'cancelado', jsonb_build_object('origem', 'mercado_livre'));
      return jsonb_build_object('ok', true, 'acao', 'cancelado', 'order_id', v_atual.id);
    end if;
    return jsonb_build_object('ok', true, 'acao', 'ja_existia', 'order_id', v_atual.id);
  end if;

  -- Pedido que já nasce cancelado não interessa a ninguém.
  if v_status = 'cancelado' then return jsonb_build_object('ok', true, 'acao', 'ignorado_cancelado'); end if;

  insert into public.orders (user_id, account_id, marketplace, external_order_id, external_item_id,
     listing_id, product_id, qty, buyer_name, unit_price, total, cost, commission, fixed_fee,
     marketplace_fee, shipping_cost, listing_type, external_shipment_id, status, raw)
  values (v_acc.user_id, v_acc.id, 'mercado_livre', p->>'order_id', p->>'item_id',
     v_list.id, v_prod.id, v_qty, left(p->>'buyer', 80),
     coalesce((p->>'unit_price')::numeric, 0), coalesce((p->>'total')::numeric, 0),
     round(coalesce(v_prod.cost, 0) * v_qty, 2),
     coalesce((p->>'sale_fee')::numeric, 0), 0, coalesce((p->>'sale_fee')::numeric, 0),
     coalesce((p->>'shipping_cost')::numeric, 0), coalesce(v_list.listing_type, 'classico'),
     p->>'shipment_id', 'novo', p->'raw')
  returning id into v_id;

  if v_prod.id is not null then
    update public.supplier_products set stock = greatest(0, stock - v_qty) where id = v_prod.id;
  end if;

  insert into public.order_events (order_id, type, payload)
  values (v_id, 'criado', jsonb_build_object('origem', 'mercado_livre', 'anuncio_conhecido', v_list.id is not null));

  return jsonb_build_object('ok', true, 'acao', 'criado', 'order_id', v_id, 'anuncio_conhecido', v_list.id is not null);
end $$;

-- Só o servidor (service role) chama.
revoke execute on function public.importar_pedido_ml(jsonb) from public, anon, authenticated;
