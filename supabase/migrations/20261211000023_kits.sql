-- Kits: vários produtos do catálogo num anúncio só do Mercado Livre.
--
-- listings.kit_itens = [{"product_id": 12, "qty": 2}, ...] (2 a 6 produtos, 1 a 10 de cada).
-- Anúncio comum continua com kit_itens nulo e nada muda para ele.
-- listings.product_id do kit é o primeiro produto (categoria, foto e telas que já
-- dependem dele continuam funcionando).
--
-- Na venda de um kit: o custo é a soma dos produtos, o estoque de cada um baixa,
-- e o pedido guarda a composição (kit_itens) e um texto pronto para o fornecedor
-- separar (kit_descricao), que aparece no Portal do Fornecedor no lugar do nome.

alter table public.listings add column if not exists kit_itens jsonb;
alter table public.listings drop constraint if exists listings_kit_itens_formato;
alter table public.listings add constraint listings_kit_itens_formato
  check (kit_itens is null or (jsonb_typeof(kit_itens) = 'array' and jsonb_array_length(kit_itens) between 2 and 6));

alter table public.orders add column if not exists kit_itens jsonb;
alter table public.orders add column if not exists kit_descricao text;

-- Importação de pedido: igual à anterior para anúncio comum; kit soma custo,
-- baixa cada produto e devolve cada um no cancelamento.
create or replace function public.importar_pedido_ml(p jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_acc public.marketplace_accounts;
  v_list public.listings;
  v_prod public.supplier_products;
  v_id bigint;
  v_qty int := greatest(1, coalesce((p->>'qty')::int, 1));
  v_status text := coalesce(p->>'status', 'novo');
  v_atual public.orders;
  v_kit jsonb;
  v_kit_custo numeric;
  v_kit_desc text;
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
      if v_atual.kit_itens is not null then
        update public.supplier_products sp
           set stock = sp.stock + c.qty * v_atual.qty
          from (select (k->>'product_id')::bigint as pid, greatest(1, coalesce((k->>'qty')::int, 1)) as qty
                  from jsonb_array_elements(v_atual.kit_itens) k) c
         where sp.id = c.pid;
      elsif v_atual.product_id is not null then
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

  if v_list.kit_itens is not null then
    select coalesce(sum(sp.cost * c.qty), 0),
           string_agg(c.qty || 'x ' || sp.name, ' + ' order by c.ord),
           jsonb_agg(jsonb_build_object('product_id', sp.id, 'qty', c.qty, 'nome', sp.name, 'custo', sp.cost) order by c.ord)
      into v_kit_custo, v_kit_desc, v_kit
      from (select (k->>'product_id')::bigint as pid, greatest(1, coalesce((k->>'qty')::int, 1)) as qty, e.ord
              from jsonb_array_elements(v_list.kit_itens) with ordinality e(k, ord)) c
      join public.supplier_products sp on sp.id = c.pid;
    v_kit_desc := 'KIT (por unidade vendida): ' || coalesce(v_kit_desc, '');
  end if;

  insert into public.orders (user_id, account_id, marketplace, external_order_id, external_item_id,
     listing_id, product_id, qty, buyer_name, unit_price, total, cost, commission, fixed_fee,
     marketplace_fee, shipping_cost, listing_type, external_shipment_id, status, raw, kit_itens, kit_descricao)
  values (v_acc.user_id, v_acc.id, 'mercado_livre', p->>'order_id', p->>'item_id',
     v_list.id, v_prod.id, v_qty, left(p->>'buyer', 80),
     coalesce((p->>'unit_price')::numeric, 0), coalesce((p->>'total')::numeric, 0),
     round(coalesce(case when v_kit is not null then v_kit_custo else v_prod.cost end, 0) * v_qty, 2),
     coalesce((p->>'sale_fee')::numeric, 0), 0, coalesce((p->>'sale_fee')::numeric, 0),
     coalesce((p->>'shipping_cost')::numeric, 0), v_list.listing_type,
     p->>'shipment_id', 'novo', p->'raw', v_kit, v_kit_desc)
  returning id into v_id;

  if v_kit is not null then
    update public.supplier_products sp
       set stock = greatest(0, sp.stock - (k->>'qty')::int * v_qty)
      from jsonb_array_elements(v_kit) k
     where sp.id = (k->>'product_id')::bigint;
  elsif v_prod.id is not null then
    update public.supplier_products set stock = greatest(0, stock - v_qty) where id = v_prod.id;
  end if;

  insert into public.order_events (order_id, type, payload)
  values (v_id, 'criado', jsonb_build_object('origem', 'mercado_livre'));

  return jsonb_build_object('ok', true, 'acao', 'criado', 'order_id', v_id);
end $function$;

-- Pausa/reativação por falta de estoque: kit pausa se faltar qualquer produto
-- (na quantidade do kit) e volta quando todos têm; a quantidade reativada é
-- quantos kits completos dá para montar. Anúncio comum: mesma regra de antes.
create or replace function public.anuncios_para_pausar(p_limite integer)
 returns table(id bigint, account_id uuid, external_item_id text)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select l.id, l.account_id, l.external_item_id
    from public.listings l
    cross join lateral (
      select bool_or(case when p.id is null then l.kit_itens is not null
                          else p.stock < c.qty or p.indisponivel_no_fornecedor or not p.active end) as falta,
             bool_or(p.id is not null) as tem
        from (select coalesce((x->>'product_id')::bigint, l.product_id) as pid, greatest(1, coalesce((x->>'qty')::int, 1)) as qty
                from jsonb_array_elements(coalesce(l.kit_itens, jsonb_build_array(jsonb_build_object('product_id', l.product_id, 'qty', 1)))) x) c
        left join public.supplier_products p on p.id = c.pid
    ) s
   where l.marketplace = 'mercado_livre'
     and l.status = 'publicado'
     and l.external_item_id is not null
     and l.account_id is not null
     and l.pausado_sem_estoque_em is null
     and s.tem and s.falta
     and (l.pausa_tentada_em is null or l.pausa_tentada_em < now() - interval '6 hours')
   order by l.id
   limit greatest(1, least(p_limite, 500));
$function$;

create or replace function public.anuncios_para_reativar(p_limite integer)
 returns table(id bigint, account_id uuid, external_item_id text, quantidade integer)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select l.id, l.account_id, l.external_item_id, least(l.quantity, s.kits)
    from public.listings l
    cross join lateral (
      select bool_and(p.id is not null and p.stock >= c.qty and p.active and not p.indisponivel_no_fornecedor) as ok,
             min(floor(p.stock / c.qty))::int as kits
        from (select coalesce((x->>'product_id')::bigint, l.product_id) as pid, greatest(1, coalesce((x->>'qty')::int, 1)) as qty
                from jsonb_array_elements(coalesce(l.kit_itens, jsonb_build_array(jsonb_build_object('product_id', l.product_id, 'qty', 1)))) x) c
        left join public.supplier_products p on p.id = c.pid
    ) s
   where l.marketplace = 'mercado_livre'
     and l.pausado_sem_estoque_em is not null
     and l.external_item_id is not null
     and l.account_id is not null
     and s.ok
     and (l.pausa_tentada_em is null or l.pausa_tentada_em < now() - interval '6 hours')
   order by l.id
   limit greatest(1, least(p_limite, 500));
$function$;

-- Portal do Fornecedor: pedido de kit mostra a composição no lugar do nome do produto.
-- (Só a expressão da coluna "produto" muda; a view continua SECURITY DEFINER.)
do $$
declare
  v_def text := pg_get_viewdef('public.pedidos_do_fornecedor'::regclass, true);
  v_novo text;
begin
  if position('o.kit_descricao' in v_def) > 0 then return; end if;
  v_novo := replace(v_def, 'COALESCE(p.name, ''Produto''::text) AS produto', 'COALESCE(o.kit_descricao, p.name, ''Produto''::text) AS produto');
  if v_novo = v_def then raise exception 'pedidos_do_fornecedor: coluna produto não encontrada'; end if;
  execute 'create or replace view public.pedidos_do_fornecedor as ' || v_novo;
end $$;
