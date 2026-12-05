-- Devoluções e código de autorização do dia, como na FORNEXA.
--
-- O vendedor avisa a devolução no pedido (motivo e o código da etiqueta de
-- devolução). O pacote volta para o CD do fornecedor, e o motorista só entrega
-- com o "código de autorização" que o Mercado Livre manda ao vendedor: um por
-- vendedor e por dia, que libera todas as devoluções dele naquele dia (e também
-- serve na coleta). São duas tentativas; depois disso o produto se perde.
-- O fornecedor registra tentativa, o que chegou (embalagem ok / avariada / não
-- chegou / perdida) e acha a venda de um pacote sem dono pelo nome do comprador,
-- número da venda, rastreio ou código interno.

create or replace function public.dias_uteis_depois(p_dia date, p_dias int)
returns date language plpgsql immutable as $$
declare d date := p_dia; n int := 0;
begin
  while n < p_dias loop
    d := d + 1;
    if extract(isodow from d) < 6 then n := n + 1; end if;
  end loop;
  return d;
end $$;

create table if not exists public.devolucoes (
  id bigserial primary key,
  order_id bigint not null references public.orders(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  product_id bigint references public.supplier_products(id),
  motivo text not null check (motivo in ('arrependimento','nao_entregue','defeito','produto_errado','cancelado_flex')),
  codigo_devolucao text,
  status text not null default 'avisada' check (status in ('avisada','recebida','avariada','nao_chegou','revendida','perdida')),
  avisada_em timestamptz not null default now(),
  prazo_cd date,
  codigo_autorizacao text,
  codigo_em timestamptz,
  tentativas int not null default 0,
  ultima_tentativa_em timestamptz,
  recebida_em timestamptz,
  observacao_fornecedor text,
  updated_at timestamptz not null default now()
);
create index if not exists devolucoes_order_idx on public.devolucoes (order_id);
alter table public.devolucoes enable row level security;
drop policy if exists dev_read on public.devolucoes;
create policy dev_read on public.devolucoes for select to authenticated using (user_id = auth.uid() or public.is_supplier());

create table if not exists public.codigos_do_dia (
  user_id uuid not null references public.profiles(id) on delete cascade,
  dia date not null,
  codigo text not null,
  atualizado_em timestamptz not null default now(),
  primary key (user_id, dia)
);
alter table public.codigos_do_dia enable row level security;
drop policy if exists cdd_read on public.codigos_do_dia;
create policy cdd_read on public.codigos_do_dia for select to authenticated using (user_id = auth.uid() or public.is_supplier());

-- ---------------------------------------------------------------------------
-- Vendedor
-- ---------------------------------------------------------------------------
create or replace function public.registrar_devolucao(p_order_id bigint, p_motivo text, p_codigo text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.orders; d_id bigint;
begin
  select * into o from public.orders where id = p_order_id and user_id = auth.uid() for update;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  if p_motivo not in ('arrependimento','nao_entregue','defeito','produto_errado','cancelado_flex') then
    raise exception 'Escolha o motivo.';
  end if;
  if exists (select 1 from public.devolucoes where order_id = o.id and status = 'avisada') then
    return jsonb_build_object('ok', false, 'erro', 'Este pedido já tem uma devolução a caminho.');
  end if;
  insert into public.devolucoes (order_id, user_id, product_id, motivo, codigo_devolucao, prazo_cd)
  values (o.id, o.user_id, o.product_id, p_motivo, nullif(btrim(coalesce(p_codigo, '')), ''),
          public.dias_uteis_depois((now() at time zone 'America/Sao_Paulo')::date, 2))
  returning id into d_id;
  if o.status in ('despachado','entregue') then
    update public.orders set status = 'devolvido' where id = o.id;
  end if;
  insert into public.order_events (order_id, type, payload) values (o.id, 'devolucao_avisada', jsonb_build_object('motivo', p_motivo));
  return jsonb_build_object('ok', true, 'devolucao_id', d_id);
end $$;

create or replace function public.vendedor_define_codigo_devolucao(p_devolucao bigint, p_codigo text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare limpo text := upper(regexp_replace(coalesce(p_codigo, ''), '\s', '', 'g'));
begin
  if auth.uid() is null then raise exception 'Entre de novo.'; end if;
  if limpo = '' then return jsonb_build_object('ok', false, 'erro', 'Informe o código.'); end if;
  update public.devolucoes set codigo_autorizacao = left(limpo, 40), codigo_em = now(), updated_at = now()
   where id = p_devolucao and user_id = auth.uid();
  if not found then return jsonb_build_object('ok', false, 'erro', 'Devolução não encontrada.'); end if;
  return jsonb_build_object('ok', true, 'codigo', limpo);
end $$;

create or replace function public.vendedor_define_codigo_do_dia(p_codigo text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare limpo text := upper(regexp_replace(coalesce(p_codigo, ''), '\s', '', 'g'));
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if auth.uid() is null then raise exception 'Entre de novo.'; end if;
  if length(limpo) < 4 then return jsonb_build_object('ok', false, 'erro', 'Código muito curto.'); end if;
  insert into public.codigos_do_dia (user_id, dia, codigo) values (auth.uid(), hoje, left(limpo, 40))
  on conflict (user_id, dia) do update set codigo = excluded.codigo, atualizado_em = now();
  return jsonb_build_object('ok', true, 'dia', hoje, 'codigo', limpo);
end $$;

create or replace function public.meu_codigo_do_dia()
returns table (dia date, codigo text, atualizado_em timestamptz)
language sql stable security definer set search_path = public as $$
  select c.dia, c.codigo, c.atualizado_em from public.codigos_do_dia c
  where c.user_id = auth.uid() and c.dia = (now() at time zone 'America/Sao_Paulo')::date;
$$;

-- ---------------------------------------------------------------------------
-- Fornecedor
-- ---------------------------------------------------------------------------
create or replace function public.fornecedor_minhas_devolucoes()
returns table (
  id bigint, order_id bigint, produto text, imagem text, rastreio text, motivo text, codigo_devolucao text,
  status text, avisada_em timestamptz, prazo_cd date, codigo_autorizacao text, tentativas int,
  ultima_tentativa_em timestamptz, ml_order_id text, vendedor text, vendedor_whatsapp text, quem_recebe text,
  codigo_interno text, pago_em timestamptz, reembolsado_em timestamptz, comprador text, conta_ml text,
  codigo_do_dia text, codigo_do_dia_em timestamptz)
language plpgsql stable security definer set search_path = public as $$
declare hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if not public.is_supplier() then raise exception 'Só o fornecedor vê isto.'; end if;
  return query
  select d.id, o.id, coalesce(p.name, 'Produto'), p.image_url, o.tracking_code, d.motivo, d.codigo_devolucao,
    d.status, d.avisada_em, d.prazo_cd, d.codigo_autorizacao, d.tentativas, d.ultima_tentativa_em,
    split_part(o.external_order_id, '-', 1), coalesce(nullif(btrim(v.loja), ''), v.nome), v.wpp,
    coalesce(nullif(btrim(v.nome_devolucao), ''), v.nome), o.codigo_interno, o.pago_em, o.reembolsado_em,
    o.buyer_name, ma.nickname, cd.codigo, cd.atualizado_em
  from public.devolucoes d
  join public.orders o on o.id = d.order_id
  left join public.supplier_products p on p.id = o.product_id
  left join public.profiles v on v.id = d.user_id
  left join public.marketplace_accounts ma on ma.id = o.account_id
  left join public.codigos_do_dia cd on cd.user_id = d.user_id and cd.dia = hoje
  order by (d.status = 'avisada') desc, d.avisada_em desc
  limit 300;
end $$;

create or replace function public.fornecedor_recebe_devolucao(p_devolucao bigint, p_situacao text, p_observacao text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare d public.devolucoes; qtd int;
begin
  if not public.is_supplier() then raise exception 'Só o fornecedor faz isso.'; end if;
  if p_situacao not in ('recebida','avariada','nao_chegou','perdida') then raise exception 'Situação inválida.'; end if;
  update public.devolucoes set status = p_situacao,
    recebida_em = case when p_situacao in ('nao_chegou','perdida') then null else now() end,
    observacao_fornecedor = nullif(btrim(coalesce(p_observacao, '')), ''), updated_at = now()
  where id = p_devolucao and status = 'avisada'
  returning * into d;
  if d.id is null then return jsonb_build_object('ok', false, 'erro', 'Esta devolução já foi respondida.'); end if;
  -- Voltou com a embalagem boa: volta para o estoque do fornecedor.
  if p_situacao = 'recebida' and d.product_id is not null then
    select greatest(1, coalesce(qty, 1)) into qtd from public.orders where id = d.order_id;
    update public.supplier_products set stock = coalesce(stock, 0) + qtd, indisponivel_no_fornecedor = false where id = d.product_id;
  end if;
  insert into public.order_events (order_id, type, payload)
  values (d.order_id, 'devolucao_' || p_situacao, jsonb_build_object('por', auth.uid()));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.fornecedor_registra_tentativa(p_devolucao bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.is_supplier() then raise exception 'Só o fornecedor faz isso.'; end if;
  update public.devolucoes set tentativas = tentativas + 1, ultima_tentativa_em = now(), updated_at = now()
   where id = p_devolucao and status = 'avisada' returning tentativas into n;
  if n is null then return jsonb_build_object('ok', false, 'erro', 'Devolução não encontrada.'); end if;
  return jsonb_build_object('ok', true, 'tentativas', n);
end $$;

-- Chegou um pacote sem dono: acha a venda pelo nome do comprador (o que está na
-- etiqueta de devolução), número da venda, rastreio ou código interno.
create or replace function public.fornecedor_busca_venda(p_numero text)
returns table (order_id bigint, produto text, quantidade int, ml_order_id text, codigo_interno text,
  vendedor text, vendedor_whatsapp text, quem_recebe text, comprador text, conta_ml text, status text,
  devolucao_id bigint, devolucao_status text, devolucao_codigo text)
language plpgsql stable security definer set search_path = public as $$
declare q text := btrim(coalesce(p_numero, ''));
begin
  if not public.is_supplier() then raise exception 'Só o fornecedor faz isso.'; end if;
  if length(q) < 3 then return; end if;
  return query
  select o.id, coalesce(p.name, 'Produto'), o.qty, split_part(o.external_order_id, '-', 1), o.codigo_interno,
    coalesce(nullif(btrim(v.loja), ''), v.nome), v.wpp, coalesce(nullif(btrim(v.nome_devolucao), ''), v.nome),
    o.buyer_name, ma.nickname, o.status, dv.id, dv.status, dv.codigo_autorizacao
  from public.orders o
  left join public.supplier_products p on p.id = o.product_id
  left join public.profiles v on v.id = o.user_id
  left join public.marketplace_accounts ma on ma.id = o.account_id
  left join lateral (select d.* from public.devolucoes d where d.order_id = o.id order by d.avisada_em desc limit 1) dv on true
  where o.external_order_id ilike q || '%'
     or o.tracking_code ilike '%' || q || '%'
     or o.codigo_interno ilike q
     or o.buyer_name ilike '%' || q || '%'
  order by o.created_at desc
  limit 20;
end $$;

do $$ declare f text; begin
  foreach f in array array['registrar_devolucao(bigint,text,text)','vendedor_define_codigo_devolucao(bigint,text)',
    'vendedor_define_codigo_do_dia(text)','meu_codigo_do_dia()','fornecedor_minhas_devolucoes()',
    'fornecedor_recebe_devolucao(bigint,text,text)','fornecedor_registra_tentativa(bigint)','fornecedor_busca_venda(text)']
  loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- A lista do fornecedor passa a trazer a devolução do pedido e o código de hoje
-- do vendedor (coleta e devolução).
drop view if exists public.pedidos_do_fornecedor;
create view public.pedidos_do_fornecedor as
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
    where cd.user_id = o.user_id and cd.dia = (now() at time zone 'America/Sao_Paulo')::date) as codigo_do_dia_vendedor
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
where public.is_supplier();

revoke all on public.pedidos_do_fornecedor from anon;
grant select on public.pedidos_do_fornecedor to authenticated;
