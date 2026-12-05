-- Só vira pedido no Forboox a venda de um anúncio criado pelo Forboox.
--
-- O vendedor costuma ter outras vendas na mesma conta do Mercado Livre
-- (produtos próprios, outros fornecedores). Antes, toda venda da conta entrava
-- como pedido "fora do catálogo" e caía na fila do fornecedor, que não tem o
-- produto. Agora a venda de anúncio desconhecido é ignorada, como a FORNEXA faz
-- no webhook ('ignorado').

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

  select * into v_list from public.listings
   where marketplace = 'mercado_livre' and external_item_id = p->>'item_id' and account_id = v_acc.id;
  if not found then return jsonb_build_object('ok', true, 'acao', 'ignorado_anuncio_fora_do_forboox'); end if;
  select * into v_prod from public.supplier_products where id = v_list.product_id;

  if v_status = 'cancelado' then return jsonb_build_object('ok', true, 'acao', 'ignorado_cancelado'); end if;

  insert into public.orders (user_id, account_id, marketplace, external_order_id, external_item_id,
     listing_id, product_id, qty, buyer_name, unit_price, total, cost, commission, fixed_fee,
     marketplace_fee, shipping_cost, listing_type, external_shipment_id, status, raw)
  values (v_acc.user_id, v_acc.id, 'mercado_livre', p->>'order_id', p->>'item_id',
     v_list.id, v_prod.id, v_qty, left(p->>'buyer', 80),
     coalesce((p->>'unit_price')::numeric, 0), coalesce((p->>'total')::numeric, 0),
     round(coalesce(v_prod.cost, 0) * v_qty, 2),
     coalesce((p->>'sale_fee')::numeric, 0), 0, coalesce((p->>'sale_fee')::numeric, 0),
     coalesce((p->>'shipping_cost')::numeric, 0), v_list.listing_type,
     p->>'shipment_id', 'novo', p->'raw')
  returning id into v_id;

  if v_prod.id is not null then
    update public.supplier_products set stock = greatest(0, stock - v_qty) where id = v_prod.id;
  end if;

  insert into public.order_events (order_id, type, payload)
  values (v_id, 'criado', jsonb_build_object('origem', 'mercado_livre'));

  return jsonb_build_object('ok', true, 'acao', 'criado', 'order_id', v_id);
end $$;

revoke execute on function public.importar_pedido_ml(jsonb) from public, anon, authenticated;
