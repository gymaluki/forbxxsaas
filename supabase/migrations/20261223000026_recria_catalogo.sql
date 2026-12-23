-- Recria o catálogo depois do DROP TABLE public.supplier_products CASCADE de
-- 23/12/2026 (feito pelo painel do Supabase, 13:40 de Brasília).
-- O CASCADE levou a tabela, as policies, os triggers, as FKs de listings,
-- orders, meus_produtos e devolucoes, e as views pedidos_do_fornecedor e
-- fx_pedidos_do_fornecedor. Esta migration refaz a tabela e as views no estado
-- final das migrations 0001, 0004, 0015, 0016, 0019, 0020, 0024 e 0025.
-- As FKs voltam na migration seguinte, depois de os produtos antigos voltarem
-- com os mesmos ids (senão a FK recusaria os anúncios existentes).

create table public.supplier_products (
  id bigserial primary key,
  sku text unique,
  name text not null,
  category text,
  cost numeric(12,2) not null check (cost >= 0),
  stock integer not null default 0 check (stock >= 0),
  image_url text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  fornecedor text not null default 'MS Digital',
  fornecedor_produto_id text,
  description text,
  images text[] not null default '{}',
  indisponivel_no_fornecedor boolean not null default false,
  altura_cm numeric(8,2),
  largura_cm numeric(8,2),
  comprimento_cm numeric(8,2),
  peso_g integer,
  updated_at timestamptz not null default now(),
  estoque_manual boolean not null default false,
  custo_manual boolean not null default false
);

create unique index supplier_products_fornecedor_produto_uidx
  on public.supplier_products (fornecedor, fornecedor_produto_id)
  where fornecedor_produto_id is not null;
create index supplier_products_fornecedor_idx on public.supplier_products (fornecedor);

create trigger supplier_products_touch before update on public.supplier_products
  for each row execute function public.touch_updated_at();
create trigger trava_indisponivel_em_massa before update of indisponivel_no_fornecedor on public.supplier_products
  for each row execute function public.trava_indisponivel_em_massa();

alter table public.supplier_products enable row level security;
create policy prod_read on public.supplier_products
  for select using (active or public.is_supplier());
create policy prod_supplier_write on public.supplier_products for all to authenticated
  using (public.is_supplier()) with check (public.is_supplier());

revoke all on table public.supplier_products from anon, authenticated, service_role;
grant DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.supplier_products to service_role;
grant DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.supplier_products to authenticated;
grant DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.supplier_products to anon;
revoke all on sequence public.supplier_products_id_seq from anon, authenticated, service_role;
grant SELECT, UPDATE, USAGE on sequence public.supplier_products_id_seq to anon;
grant SELECT, UPDATE, USAGE on sequence public.supplier_products_id_seq to authenticated;
grant SELECT, UPDATE, USAGE on sequence public.supplier_products_id_seq to service_role;

-- Produtos novos começam acima dos ids antigos (que voltam com o mesmo número).
select setval('public.supplier_products_id_seq', 5000, false);

-- View do Portal do Fornecedor (igual à 0016; SECURITY DEFINER de propósito).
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

revoke all on table public.pedidos_do_fornecedor from anon, authenticated, service_role;
grant DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.pedidos_do_fornecedor to authenticated;
grant DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.pedidos_do_fornecedor to service_role;

-- View no formato da FORNEXA (igual à 0019).
create or replace view public.fx_pedidos_do_fornecedor
with (security_invoker = true) as
select
  p.id,
  p.produto as product_name,
  p.produto_foto as product_image_url,
  p.qty as quantidade,
  p.comprador as customer_name,
  p.comprador_telefone as customer_phone,
  p.comprador_endereco as customer_address,
  p.comprador_documento,
  p.custo as supplier_price,
  p.taxa_embalagem,
  public.fx_status(p.status) as status,
  p.tracking_code,
  null::text as etiqueta_url,
  case p.marketplace when 'mercado_livre' then 'Mercado Livre' when 'shopee' then 'Shopee' else p.marketplace end as marketplace,
  p.created_at,
  p.updated_at,
  (p.etiqueta_disponivel and coalesce(p.flex_situacao, '') not in ('nao_declarou','aguardando','recusado'))
    as etiqueta_disponivel,
  p.cancelado as cancelado_no_marketplace,
  p.external_shipment_id as ml_shipment_id,
  p.sku,
  p.ml_logistic_type,
  p.ml_substatus as ml_shipment_substatus,
  p.ml_liberacao_em,
  p.sem_mercado_envios,
  (p.ml_logistic_type = 'self_service') as flex,
  coalesce(p.flex_situacao in ('nao_declarou','aguardando','recusado'), false) as flex_sem_cadastro,
  ct.aprovado_em as flex_confirmado_em,
  case when ct.aprovado_em is null and ct.recusado_em is null then ct.declarado_em end as flex_declarado_em,
  p.flex_protocolo as flex_codigo,
  p.vendedor_id as vendedor_user_id,
  cfg.transportadora_nome,
  (p.remetente_barrado_em is not null and p.remetente_liberado_em is null) as etiqueta_barrada,
  p.codigo_interno,
  null::text as quem_recebe,
  p.devolucao_id,
  p.devolucao_status,
  p.devolucao_motivo,
  p.devolucao_prazo,
  p.devolucao_codigo,
  p.devolucao_tentativas,
  p.codigo_do_dia_vendedor,
  p.reservado_em,
  p.reembolsado_em,
  p.reservado,
  p.pago_em,
  p.recebimento_confirmado_em,
  p.comprovante_path,
  p.aguardando_pagamento,
  p.exige_pagamento_antecipado,
  p.repasse_id,
  p.repasse_txid,
  p.repasse_valor,
  r.status as repasse_status,
  (select count(*) from public.orders irmaos where irmaos.repasse_id = p.repasse_id) as repasse_pedidos,
  p.vendedor_nome,
  p.vendedor_responsavel,
  p.vendedor_whatsapp,
  p.vendedor_email,
  p.problema_relatado,
  p.chamado_id,
  p.respostas_nao_lidas
from public.pedidos_do_fornecedor p
left join public.cadastros_na_transportadora ct on ct.user_id = p.vendedor_id
left join public.repasses r on r.id = p.repasse_id
cross join lateral (select transportadora_nome from public.fornecedor_config where id = 1) cfg;

revoke all on table public.fx_pedidos_do_fornecedor from anon, authenticated, service_role;
grant DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.fx_pedidos_do_fornecedor to service_role;
grant DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.fx_pedidos_do_fornecedor to authenticated;
