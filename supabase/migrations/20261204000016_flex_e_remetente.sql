-- Flex com transportadora do fornecedor e trava de remetente (como na FORNEXA).
--
-- FLEX: quando o fornecedor entrega o Flex por uma transportadora dele, o
-- vendedor precisa ter cadastro nela. O vendedor declara (com protocolo, se
-- tiver) e o fornecedor confere e aprova; só então a etiqueta Flex sai.
-- O Forboox não tem como conferir na transportadora; quem confere é o
-- fornecedor, que é o dono dela. Fornecedor sem transportadora: sem trava.
--
-- REMETENTE: a etiqueta leva o endereço de origem cadastrado na conta do
-- vendedor no Mercado Livre, e é para lá que a devolução volta. Se a cidade
-- não é a do fornecedor, a etiqueta fica barrada até o vendedor corrigir, ou
-- até o fornecedor liberar aquele pedido sabendo o que isso significa.
-- Vale só para pedidos feitos depois desta migration (trava_remetente_desde):
-- venda antiga já tem o endereço congelado e travar agora só a cancelaria.

create table if not exists public.cadastros_na_transportadora (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  declarado_em timestamptz not null default now(),
  protocolo text,
  aprovado_em timestamptz,
  recusado_em timestamptz,
  observacao text
);
alter table public.cadastros_na_transportadora enable row level security;
drop policy if exists ct_read on public.cadastros_na_transportadora;
create policy ct_read on public.cadastros_na_transportadora for select to authenticated
  using (user_id = auth.uid() or public.is_supplier());

alter table public.orders
  add column if not exists remetente_barrado_em timestamptz,
  add column if not exists remetente_origem text,
  add column if not exists remetente_liberado_em timestamptz;

alter table public.fornecedor_config
  add column if not exists trava_remetente_desde timestamptz not null default now();

-- Vendedor declara (ou atualiza o protocolo). Declarar de novo volta para a fila.
create or replace function public.vendedor_declara_transportadora(p_protocolo text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_nome text;
begin
  if auth.uid() is null then raise exception 'faça login novamente'; end if;
  select nullif(btrim(coalesce(transportadora_nome, '')), '') into v_nome from public.fornecedor_config where id = 1;
  if v_nome is null then
    return jsonb_build_object('ok', false, 'erro', 'O fornecedor não usa transportadora própria no Flex.');
  end if;
  insert into public.cadastros_na_transportadora (user_id, protocolo)
  values (auth.uid(), nullif(left(btrim(coalesce(p_protocolo, '')), 80), ''))
  on conflict (user_id) do update
    set protocolo = excluded.protocolo, declarado_em = now(),
        aprovado_em = null, recusado_em = null, observacao = null;
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.vendedor_retira_transportadora()
returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'faça login novamente'; end if;
  delete from public.cadastros_na_transportadora where user_id = auth.uid();
  return jsonb_build_object('ok', true);
end;
$$;

-- O que o vendedor vê: transportadora, situação dele e os Flex parados.
create or replace function public.meu_cadastro_transportadora()
returns table (transportadora text, contato text, situacao text, protocolo text,
               observacao text, pedidos_flex_parados bigint)
language sql stable security definer set search_path = public as $$
  select nullif(btrim(coalesce(c.transportadora_nome, '')), ''), c.transportadora_contato,
         case when nullif(btrim(coalesce(c.transportadora_nome, '')), '') is null then 'sem_transportadora'
              when ct.aprovado_em is not null then 'aprovado'
              when ct.recusado_em is not null then 'recusado'
              when ct.user_id is not null then 'aguardando'
              else 'nao_declarou' end,
         ct.protocolo, ct.observacao,
         (select count(*) from public.orders o
           where o.user_id = auth.uid() and o.ml_logistic_type = 'self_service'
             and o.status in ('novo','em_separacao') and coalesce(o.ml_order_status, '') <> 'cancelled')
    from public.fornecedor_config c
    left join public.cadastros_na_transportadora ct on ct.user_id = auth.uid()
   where c.id = 1 and auth.uid() is not null;
$$;

-- Fila do fornecedor: quem declarou, com contato e quantos Flex esperam.
create or replace function public.fornecedor_cadastros_transportadora()
returns table (user_id uuid, vendedor text, responsavel text, whatsapp text, email text,
               protocolo text, declarado_em timestamptz, situacao text, observacao text,
               pedidos_flex_parados bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_supplier() then raise exception 'apenas fornecedores'; end if;
  return query
  select ct.user_id, coalesce(nullif(btrim(v.loja), ''), v.nome), v.nome, v.wpp, u.email::text,
         ct.protocolo, ct.declarado_em,
         case when ct.aprovado_em is not null then 'aprovado'
              when ct.recusado_em is not null then 'recusado' else 'aguardando' end,
         ct.observacao,
         (select count(*) from public.orders o
           where o.user_id = ct.user_id and o.ml_logistic_type = 'self_service'
             and o.status in ('novo','em_separacao') and coalesce(o.ml_order_status, '') <> 'cancelled')
    from public.cadastros_na_transportadora ct
    left join public.profiles v on v.id = ct.user_id
    left join auth.users u on u.id = ct.user_id
   order by (ct.aprovado_em is null and ct.recusado_em is null) desc, ct.declarado_em desc;
end;
$$;

create or replace function public.fornecedor_avalia_cadastro(p_user_id uuid, p_aprovado boolean, p_observacao text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_supplier() then raise exception 'apenas fornecedores'; end if;
  update public.cadastros_na_transportadora
     set aprovado_em = case when p_aprovado then now() end,
         recusado_em = case when p_aprovado then null else now() end,
         observacao = nullif(left(btrim(coalesce(p_observacao, '')), 300), '')
   where user_id = p_user_id;
  if not found then
    return jsonb_build_object('ok', false, 'erro', 'Este vendedor não declarou cadastro.');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- O fornecedor libera a etiqueta de um pedido barrado pelo remetente, sabendo
-- que a devolução desse pedido volta para o endereço que está na etiqueta.
create or replace function public.fornecedor_libera_remetente(p_order_id bigint)
returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_supplier() then raise exception 'apenas fornecedores podem liberar por aqui'; end if;
  update public.orders set remetente_liberado_em = now(), updated_at = now()
   where id = p_order_id and remetente_barrado_em is not null and remetente_liberado_em is null;
  if not found then
    return jsonb_build_object('ok', false, 'erro', 'Este pedido não está travado pelo endereço.');
  end if;
  insert into public.order_events (order_id, type, payload)
  values (p_order_id, 'remetente_liberado', jsonb_build_object('por', auth.uid()));
  return jsonb_build_object('ok', true);
end;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'vendedor_declara_transportadora(text)', 'vendedor_retira_transportadora()',
    'meu_cadastro_transportadora()', 'fornecedor_cadastros_transportadora()',
    'fornecedor_avalia_cadastro(uuid,boolean,text)', 'fornecedor_libera_remetente(bigint)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- A lista do portal passa a trazer a situação do Flex e a trava de remetente.
create or replace view public.pedidos_do_fornecedor as
select
  o.id,
  o.created_at,
  o.updated_at,
  o.marketplace,
  coalesce(p.name, 'Produto') as produto,
  p.image_url as produto_foto,
  coalesce(l.external_item_id, o.external_item_id) as sku,
  o.qty,
  o.cost as custo,
  o.taxa_embalagem,
  o.buyer_name as comprador,
  case when lib.ok then o.comprador_telefone end as comprador_telefone,
  case when lib.ok then o.comprador_endereco end as comprador_endereco,
  case when lib.ok then o.comprador_documento end as comprador_documento,
  o.status,
  o.tracking_code,
  o.external_shipment_id,
  (o.external_shipment_id is not null and lib.ok and not c.canc and not o.sem_mercado_envios) as etiqueta_disponivel,
  c.canc as cancelado,
  o.ml_substatus,
  o.ml_liberacao_em,
  o.ml_logistic_type,
  o.sem_mercado_envios,
  o.codigo_interno,
  o.reservado_em,
  o.reembolsado_em,
  (
    not c.canc
    and o.status not in ('despachado','entregue','cancelado','devolvido')
    and (
      o.reservado_em is not null
      or (o.pago_em is not null and (
            o.external_shipment_id is null
            or (o.ml_liberacao_em is not null and o.ml_liberacao_em > now())))
    )
  ) as reservado,
  o.pago_em,
  o.recebimento_confirmado_em,
  case when o.pago_em is not null then o.comprovante_path end as comprovante_path,
  (not lib.ok) as aguardando_pagamento,
  cfg.exige as exige_pagamento_antecipado,
  r.id as repasse_id,
  case when o.pago_em is not null then r.txid end as repasse_txid,
  case when o.pago_em is not null then r.valor end as repasse_valor,
  coalesce(nullif(btrim(v.loja), ''), v.nome) as vendedor_nome,
  v.nome as vendedor_responsavel,
  v.wpp as vendedor_whatsapp,
  u.email as vendedor_email,
  o.user_id as vendedor_id,
  exists (select 1 from public.tickets t where t.order_id = o.id and t.status = 'aberto') as problema_relatado,
  ch.id as chamado_id,
  coalesce((
    select count(*) from public.ticket_messages m
    where m.ticket_id = ch.id and m.autor = 'vendedor'
      and m.created_at > coalesce(ch.lido_fornecedor_em, 'epoch'::timestamptz)
  ), 0)::int as respostas_nao_lidas,
  dv.id as devolucao_id,
  dv.status as devolucao_status,
  dv.motivo as devolucao_motivo,
  dv.prazo_cd as devolucao_prazo,
  dv.codigo_autorizacao as devolucao_codigo,
  dv.tentativas as devolucao_tentativas,
  (select cd.codigo from public.codigos_do_dia cd
    where cd.user_id = o.user_id and cd.dia = (now() at time zone 'America/Sao_Paulo')::date) as codigo_do_dia_vendedor,
  case
    when coalesce(o.ml_logistic_type, '') <> 'self_service' then null
    when nullif(btrim(coalesce(tr.nome, '')), '') is null then 'sem_transportadora'
    when ct.aprovado_em is not null then 'aprovado'
    when ct.recusado_em is not null then 'recusado'
    when ct.user_id is not null then 'aguardando'
    else 'nao_declarou'
  end as flex_situacao,
  ct.protocolo as flex_protocolo,
  o.remetente_barrado_em,
  o.remetente_origem,
  o.remetente_liberado_em
from public.orders o
left join public.supplier_products p on p.id = o.product_id
left join public.listings l on l.id = o.listing_id
left join public.profiles v on v.id = o.user_id
left join auth.users u on u.id = o.user_id
left join public.repasses r on r.id = o.repasse_id
cross join lateral (
  select coalesce((select exige_pagamento_antecipado from public.fornecedor_config where id = 1), false) as exige
) cfg
cross join lateral (select (o.status = 'cancelado' or coalesce(o.ml_order_status, '') = 'cancelled') as canc) c
cross join lateral (select (not cfg.exige or o.recebimento_confirmado_em is not null) as ok) lib
left join lateral (
  select t.id, t.lido_fornecedor_em from public.tickets t
  where t.order_id = o.id order by t.created_at desc limit 1
) ch on true
left join lateral (
  select d.* from public.devolucoes d where d.order_id = o.id order by d.avisada_em desc limit 1
) dv on true
left join public.cadastros_na_transportadora ct on ct.user_id = o.user_id
cross join lateral (select (select transportadora_nome from public.fornecedor_config where id = 1) as nome) tr
where public.is_supplier();

revoke all on public.pedidos_do_fornecedor from anon;
grant select on public.pedidos_do_fornecedor to authenticated;
