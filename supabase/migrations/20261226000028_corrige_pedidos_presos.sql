-- URGENTE: desfaz a separacao do portal que estava escondendo pedidos.
-- Os produtos de Estoque Proprio foram deixados vendaveis antes de existir um
-- portal pra atende-los, entao as vendas deles sumiam do portal do fornecedor.
--
-- 1) O portal volta a mostrar TODOS os pedidos (tira o filtro da migration 027),
--    pra o pedido preso aparecer e ser atendido.
-- 2) Os produtos de Estoque Proprio voltam a INDISPONIVEL, pra nao entrar venda
--    nova sem ter onde atender. O campo entregue_por continua marcado, pra quando
--    o portal proprio existir a gente religar tudo de uma vez.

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

update public.supplier_products
  set indisponivel_no_fornecedor = true, active = false
  where entregue_por = 'Estoque Proprio';
