-- Portal do Fornecedor, como o da FORNEXA.
--
-- O fornecedor deixa de ler a tabela orders (que tem o preço de venda e o lucro
-- do vendedor) e passa a ler só a view pedidos_do_fornecedor, com o que ele
-- precisa para separar e despachar. Toda ação dele passa por função, que
-- confere o papel e a regra. Junto vêm: conversa do pedido (chamado aberto pelo
-- fornecedor ou pelo vendedor), pagamento do custo ao fornecedor por PIX com
-- comprovante e conferência, reserva, código interno, reembolso de cancelado e
-- a configuração do fornecedor (PIX, horário de corte, endereço, embalagem,
-- transportadora do Flex, exigir pagamento antes de despachar).

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

-- ---------------------------------------------------------------------------
-- Configuração do fornecedor (o Forboox tem um: a MS Digital)
-- ---------------------------------------------------------------------------
create table if not exists public.fornecedor_config (
  id int primary key default 1 check (id = 1),
  nome_empresa text,
  whatsapp text,
  chave_pix text,
  pix_nome text,
  pix_cidade text,
  horario_corte time,
  horario_corte_flex time,
  avisos text,
  cep text, logradouro text, numero text, bairro text, complemento text, cidade text, estado text,
  taxa_embalagem numeric(10,2) not null default 0 check (taxa_embalagem >= 0 and taxa_embalagem <= 50),
  exige_pagamento_antecipado boolean not null default false,
  transportadora_nome text,
  transportadora_contato text,
  updated_at timestamptz not null default now()
);
insert into public.fornecedor_config (id) values (1) on conflict (id) do nothing;
alter table public.fornecedor_config enable row level security;
-- O vendedor precisa ler (chave PIX para pagar, horário de corte, embalagem).
drop policy if exists cfg_read on public.fornecedor_config;
create policy cfg_read on public.fornecedor_config for select to authenticated using (true);

-- ---------------------------------------------------------------------------
-- Pagamento do custo ao fornecedor (um PIX por pedido, com identificador)
-- ---------------------------------------------------------------------------
create table if not exists public.repasses (
  id bigserial primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  valor numeric(12,2) not null,
  txid text not null unique,
  status text not null default 'aberto' check (status in ('aberto','pago','confirmado')),
  created_at timestamptz not null default now(),
  pago_em timestamptz,
  confirmado_em timestamptz
);
alter table public.repasses enable row level security;
drop policy if exists rep_read on public.repasses;
create policy rep_read on public.repasses for select to authenticated using (user_id = auth.uid() or public.is_supplier());

-- ---------------------------------------------------------------------------
-- Pedidos: o que o portal precisa
-- ---------------------------------------------------------------------------
alter table public.orders add column if not exists comprador_telefone text;
alter table public.orders add column if not exists comprador_endereco text;
alter table public.orders add column if not exists comprador_documento text;
alter table public.orders add column if not exists ml_order_status text;
alter table public.orders add column if not exists ml_logistic_type text;
alter table public.orders add column if not exists sem_mercado_envios boolean not null default false;
alter table public.orders add column if not exists codigo_interno text;
alter table public.orders add column if not exists reservado_em timestamptz;
alter table public.orders add column if not exists reembolsado_em timestamptz;
alter table public.orders add column if not exists taxa_embalagem numeric(10,2) not null default 0;
alter table public.orders add column if not exists pago_em timestamptz;
alter table public.orders add column if not exists comprovante_path text;
alter table public.orders add column if not exists recebimento_confirmado_em timestamptz;
alter table public.orders add column if not exists repasse_id bigint references public.repasses(id) on delete set null;

-- A embalagem do fornecedor entra em cada pedido no momento em que ele nasce:
-- mudar a taxa depois não mexe no que já foi vendido.
create or replace function public.pedido_pega_taxa_embalagem() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.taxa_embalagem, 0) = 0 then
    select coalesce(taxa_embalagem, 0) into new.taxa_embalagem from public.fornecedor_config where id = 1;
  end if;
  return new;
end $$;
drop trigger if exists orders_taxa_embalagem on public.orders;
create trigger orders_taxa_embalagem before insert on public.orders
  for each row execute function public.pedido_pega_taxa_embalagem();

-- O fornecedor não lê mais orders direto: só o vendedor dono e o admin.
drop policy if exists orders_own_read on public.orders;
create policy orders_own_read on public.orders for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
drop policy if exists orders_supplier_update on public.orders;

-- ---------------------------------------------------------------------------
-- Conversa do pedido
-- ---------------------------------------------------------------------------
alter table public.tickets add column if not exists aberto_pelo_fornecedor boolean not null default false;
alter table public.tickets add column if not exists lido_fornecedor_em timestamptz;
alter table public.tickets add column if not exists lido_vendedor_em timestamptz;
alter table public.ticket_messages add column if not exists autor text not null default 'vendedor'
  check (autor in ('vendedor','fornecedor'));

-- Mensagem nova só por função (ela marca o autor certo). Leitura continua.
drop policy if exists tkm_insert on public.ticket_messages;
drop policy if exists tk_own on public.tickets;
drop policy if exists tk_read on public.tickets;
create policy tk_read on public.tickets for select to authenticated
  using (user_id = auth.uid() or public.is_supplier());

-- ---------------------------------------------------------------------------
-- A lista do fornecedor
-- ---------------------------------------------------------------------------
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
  ), 0)::int as respostas_nao_lidas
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
where public.is_supplier();

revoke all on public.pedidos_do_fornecedor from anon;
grant select on public.pedidos_do_fornecedor to authenticated;

-- ---------------------------------------------------------------------------
-- Ações do fornecedor
-- ---------------------------------------------------------------------------
create or replace function public.fornecedor_pedido(p_order_id bigint) returns public.orders
language plpgsql security definer set search_path = public as $$
declare o public.orders;
begin
  if not public.is_supplier() then raise exception 'Só o fornecedor faz isso.'; end if;
  select * into o from public.orders where id = p_order_id for update;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  return o;
end $$;
revoke execute on function public.fornecedor_pedido(bigint) from public, anon, authenticated;

-- Reservar: decisão só do fornecedor (pago, conferido, separado, esperando etiqueta).
create or replace function public.fornecedor_reserva_pedido(p_order_id bigint, p_reservado boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.orders;
begin
  o := public.fornecedor_pedido(p_order_id);
  if o.status in ('despachado','entregue','cancelado','devolvido') or coalesce(o.ml_order_status, '') = 'cancelled' then
    return jsonb_build_object('ok', false, 'erro', 'Este pedido não está mais na bancada.');
  end if;
  update public.orders set reservado_em = case when p_reservado then now() end where id = o.id;
  insert into public.order_events (order_id, type, payload)
  values (o.id, case when p_reservado then 'reservado' else 'tirado_da_reserva' end, jsonb_build_object('por', auth.uid()));
  return jsonb_build_object('ok', true);
end $$;

-- Andamento: novo -> em_separacao -> despachado. Sem pagamento conferido (quando
-- exigido), não sai.
create or replace function public.fornecedor_atualiza_status(p_order_id bigint, p_status text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.orders; exige boolean;
begin
  o := public.fornecedor_pedido(p_order_id);
  if o.status = 'cancelado' or coalesce(o.ml_order_status, '') = 'cancelled' then
    return jsonb_build_object('ok', false, 'erro', 'Pedido cancelado no Mercado Livre: não despache.');
  end if;
  if not ((o.status = 'novo' and p_status in ('em_separacao','despachado'))
       or (o.status = 'em_separacao' and p_status = 'despachado')) then
    return jsonb_build_object('ok', false, 'erro', 'Este pedido não pode ir para essa etapa.');
  end if;
  select coalesce(exige_pagamento_antecipado, false) into exige from public.fornecedor_config where id = 1;
  if p_status = 'despachado' and exige and o.recebimento_confirmado_em is null then
    return jsonb_build_object('ok', false, 'erro', 'Confirme o pagamento antes de despachar.');
  end if;
  update public.orders set status = p_status,
    reservado_em = case when p_status = 'despachado' then null else reservado_em end
  where id = o.id;
  insert into public.order_events (order_id, type, payload)
  values (o.id, p_status, jsonb_build_object('de', o.status, 'por', auth.uid()));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.fornecedor_define_codigo_interno(p_order_id bigint, p_codigo text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.orders;
begin
  o := public.fornecedor_pedido(p_order_id);
  update public.orders set codigo_interno = nullif(left(btrim(coalesce(p_codigo, '')), 40), '') where id = o.id;
  return jsonb_build_object('ok', true);
end $$;

-- Cancelado que já tinha sido pago: o fornecedor devolve o valor ao vendedor.
create or replace function public.fornecedor_marca_reembolso(p_order_id bigint, p_reembolsado boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.orders;
begin
  o := public.fornecedor_pedido(p_order_id);
  if not (o.status = 'cancelado' or coalesce(o.ml_order_status, '') = 'cancelled') then
    return jsonb_build_object('ok', false, 'erro', 'Só pedido cancelado tem reembolso.');
  end if;
  if o.pago_em is null then
    return jsonb_build_object('ok', false, 'erro', 'Este pedido não chegou a ser pago.');
  end if;
  update public.orders set reembolsado_em = case when p_reembolsado then now() end where id = o.id;
  return jsonb_build_object('ok', true);
end $$;

-- O fornecedor confirma que o dinheiro caiu. Não há volta (a outra parte dá por
-- encerrado). Vale para todos os pedidos do mesmo PIX.
create or replace function public.fornecedor_confirma_recebimento(p_order_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.orders;
begin
  o := public.fornecedor_pedido(p_order_id);
  if o.pago_em is null then
    return jsonb_build_object('ok', false, 'erro', 'O vendedor ainda não informou o pagamento.');
  end if;
  if o.recebimento_confirmado_em is not null then
    return jsonb_build_object('ok', true, 'ja_estava', true);
  end if;
  if o.repasse_id is not null then
    update public.orders set recebimento_confirmado_em = now()
     where repasse_id = o.repasse_id and pago_em is not null and recebimento_confirmado_em is null;
    update public.repasses set status = 'confirmado', confirmado_em = now() where id = o.repasse_id;
  else
    update public.orders set recebimento_confirmado_em = now() where id = o.id;
  end if;
  insert into public.order_events (order_id, type, payload)
  values (o.id, 'pagamento_confirmado', jsonb_build_object('por', auth.uid()));
  return jsonb_build_object('ok', true);
end $$;

-- Problema no pedido: nasce um chamado no nome do vendedor, já com a mensagem.
create or replace function public.fornecedor_relata_problema(p_order_id bigint, p_mensagem text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.orders; t_id bigint; msg text := btrim(coalesce(p_mensagem, ''));
begin
  o := public.fornecedor_pedido(p_order_id);
  if length(msg) < 10 then raise exception 'Conte o problema com pelo menos 10 letras.'; end if;
  select id into t_id from public.tickets where order_id = o.id and status = 'aberto' order by created_at desc limit 1;
  if t_id is null then
    insert into public.tickets (user_id, order_id, subject, aberto_pelo_fornecedor, lido_fornecedor_em)
    values (o.user_id, o.id, 'Problema no pedido #' || o.id, true, now())
    returning id into t_id;
  end if;
  insert into public.ticket_messages (ticket_id, author_id, body, autor)
  values (t_id, auth.uid(), left(msg, 4000), 'fornecedor');
  update public.tickets set lido_fornecedor_em = now() where id = t_id;
  return jsonb_build_object('ok', true, 'chamado_id', t_id);
end $$;

-- Responder numa conversa. Serve aos dois lados: o papel decide o autor.
create or replace function public.responde_chamado(p_chamado_id bigint, p_mensagem text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t public.tickets; msg text := btrim(coalesce(p_mensagem, '')); sup boolean := public.is_supplier();
  souDono boolean;
begin
  if auth.uid() is null then raise exception 'Entre de novo.'; end if;
  select * into t from public.tickets where id = p_chamado_id for update;
  if not found then raise exception 'Conversa não encontrada.'; end if;
  souDono := t.user_id = auth.uid();
  if not (souDono or sup) then raise exception 'Conversa não encontrada.'; end if;
  if length(msg) < 2 then raise exception 'Escreva a mensagem.'; end if;
  insert into public.ticket_messages (ticket_id, author_id, body, autor)
  values (t.id, auth.uid(), left(msg, 4000), case when souDono then 'vendedor' else 'fornecedor' end);
  if souDono then
    update public.tickets set lido_vendedor_em = now(), status = 'aberto' where id = t.id;
  else
    update public.tickets set lido_fornecedor_em = now() where id = t.id;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- Abrir a conversa é o mesmo que ler: some o marcador de resposta nova.
create or replace function public.marcar_chamado_lido(p_chamado_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare t public.tickets;
begin
  select * into t from public.tickets where id = p_chamado_id;
  if not found then return; end if;
  if t.user_id = auth.uid() then
    update public.tickets set lido_vendedor_em = now() where id = t.id;
  elsif public.is_supplier() then
    update public.tickets set lido_fornecedor_em = now() where id = t.id;
  end if;
end $$;

-- O vendedor abre conversa sobre um pedido dele (ou sem pedido).
create or replace function public.vendedor_abre_chamado(p_order_id bigint, p_assunto text, p_mensagem text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t_id bigint; msg text := btrim(coalesce(p_mensagem, '')); ass text := btrim(coalesce(p_assunto, ''));
begin
  if auth.uid() is null then raise exception 'Entre de novo.'; end if;
  if p_order_id is not null and not exists (select 1 from public.orders where id = p_order_id and user_id = auth.uid()) then
    raise exception 'Pedido não encontrado.';
  end if;
  if length(msg) < 5 then raise exception 'Escreva a mensagem.'; end if;
  insert into public.tickets (user_id, order_id, subject, lido_vendedor_em)
  values (auth.uid(), p_order_id, coalesce(nullif(left(ass, 120), ''), 'Chamado'), now())
  returning id into t_id;
  insert into public.ticket_messages (ticket_id, author_id, body, autor) values (t_id, auth.uid(), left(msg, 4000), 'vendedor');
  return jsonb_build_object('ok', true, 'chamado_id', t_id);
end $$;

create or replace function public.resolve_chamado(p_chamado_id bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.tickets set status = 'resolvido'
   where id = p_chamado_id and (user_id = auth.uid() or public.is_supplier());
end $$;

-- Configuração: só o fornecedor salva.
create or replace function public.fornecedor_salva_config(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare taxa numeric := coalesce(nullif(p->>'taxa_embalagem', '')::numeric, 0);
begin
  if not public.is_supplier() then raise exception 'Só o fornecedor faz isso.'; end if;
  if taxa < 0 or taxa > 50 then return jsonb_build_object('ok', false, 'erro', 'A taxa de embalagem vai de R$ 0 a R$ 50.'); end if;
  update public.fornecedor_config set
    nome_empresa = nullif(left(btrim(p->>'nome_empresa'), 120), ''),
    whatsapp = nullif(left(btrim(p->>'whatsapp'), 30), ''),
    chave_pix = nullif(left(btrim(p->>'chave_pix'), 120), ''),
    pix_nome = nullif(left(btrim(p->>'pix_nome'), 60), ''),
    pix_cidade = nullif(left(btrim(p->>'pix_cidade'), 40), ''),
    horario_corte = nullif(p->>'horario_corte', '')::time,
    horario_corte_flex = nullif(p->>'horario_corte_flex', '')::time,
    avisos = nullif(left(btrim(p->>'avisos'), 1000), ''),
    cep = nullif(left(btrim(p->>'cep'), 9), ''),
    logradouro = nullif(left(btrim(p->>'logradouro'), 120), ''),
    numero = nullif(left(btrim(p->>'numero'), 20), ''),
    bairro = nullif(left(btrim(p->>'bairro'), 80), ''),
    complemento = nullif(left(btrim(p->>'complemento'), 80), ''),
    cidade = nullif(left(btrim(p->>'cidade'), 80), ''),
    estado = nullif(upper(left(btrim(p->>'estado'), 2)), ''),
    taxa_embalagem = taxa,
    exige_pagamento_antecipado = coalesce((p->>'exige_pagamento_antecipado')::boolean, false),
    transportadora_nome = nullif(left(btrim(p->>'transportadora_nome'), 80), ''),
    transportadora_contato = nullif(left(btrim(p->>'transportadora_contato'), 80), ''),
    updated_at = now()
  where id = 1;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------
-- Ações do vendedor: pagar o fornecedor
-- ---------------------------------------------------------------------------
-- Copiar o PIX abre a cobrança deste pedido (identificador que aparece no
-- extrato do fornecedor). Copiar de novo reaproveita.
create or replace function public.abrir_repasse_do_pedido(p_order_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.orders; r public.repasses; v numeric; cfg public.fornecedor_config;
begin
  select * into o from public.orders where id = p_order_id and user_id = auth.uid() for update;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  if o.pago_em is not null then raise exception 'Este pedido já está pago.'; end if;
  if o.status = 'cancelado' or coalesce(o.ml_order_status, '') = 'cancelled' then raise exception 'Pedido cancelado: não pague.'; end if;
  select * into cfg from public.fornecedor_config where id = 1;
  if cfg.chave_pix is null then raise exception 'O fornecedor ainda não cadastrou a chave PIX.'; end if;
  v := round(coalesce(o.cost, 0) + coalesce(o.taxa_embalagem, 0), 2);
  if o.repasse_id is not null then
    select * into r from public.repasses where id = o.repasse_id and status = 'aberto';
  end if;
  if r.id is null then
    insert into public.repasses (user_id, valor, txid)
    values (o.user_id, v, 'FBX' || upper(substring(replace(gen_random_uuid()::text, '-', '') from 1 for 22)))
    returning * into r;
    update public.orders set repasse_id = r.id where id = o.id;
  else
    update public.repasses set valor = v where id = r.id returning * into r;
  end if;
  return jsonb_build_object('ok', true, 'txid', r.txid, 'valor', r.valor,
    'chave', cfg.chave_pix, 'nome', coalesce(cfg.pix_nome, cfg.nome_empresa, 'FORNECEDOR'),
    'cidade', coalesce(cfg.pix_cidade, cfg.cidade, 'SAO PAULO'));
end $$;

-- O vendedor diz que pagou (com o comprovante, quando anexou).
create or replace function public.vendedor_declara_pagamento(p_order_id bigint, p_comprovante text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.orders; caminho text := nullif(btrim(coalesce(p_comprovante, '')), '');
begin
  select * into o from public.orders where id = p_order_id and user_id = auth.uid() for update;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  if o.recebimento_confirmado_em is not null then raise exception 'O fornecedor já confirmou este pagamento.'; end if;
  if caminho is not null and split_part(caminho, '/', 1) <> auth.uid()::text then
    raise exception 'Comprovante inválido.';
  end if;
  update public.orders set pago_em = coalesce(pago_em, now()), comprovante_path = coalesce(caminho, comprovante_path) where id = o.id;
  if o.repasse_id is not null then
    update public.repasses set status = 'pago', pago_em = now() where id = o.repasse_id and status = 'aberto';
  end if;
  insert into public.order_events (order_id, type, payload) values (o.id, 'pagamento_declarado', jsonb_build_object('por', auth.uid()));
  return jsonb_build_object('ok', true);
end $$;

-- Desfazer só enquanto o fornecedor não conferiu.
create or replace function public.desfazer_pagamento_do_pedido(p_order_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.orders;
begin
  select * into o from public.orders where id = p_order_id and user_id = auth.uid() for update;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  if o.recebimento_confirmado_em is not null then raise exception 'O fornecedor já confirmou: fale com ele pela conversa do pedido.'; end if;
  update public.orders set pago_em = null where id = o.id;
  if o.repasse_id is not null then update public.repasses set status = 'aberto', pago_em = null where id = o.repasse_id; end if;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------
-- Comprovantes: pasta fechada. O vendedor grava na própria pasta; ele e o
-- fornecedor leem (por link assinado).
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('comprovantes', 'comprovantes', false, 5242880, array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do update set public = false, file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg','image/png','image/webp','application/pdf'];
drop policy if exists comprovante_envia on storage.objects;
create policy comprovante_envia on storage.objects for insert to authenticated
  with check (bucket_id = 'comprovantes' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists comprovante_le on storage.objects;
create policy comprovante_le on storage.objects for select to authenticated
  using (bucket_id = 'comprovantes' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_supplier()));

-- Permissões
do $$ declare f text; begin
  foreach f in array array[
    'fornecedor_reserva_pedido(bigint,boolean)','fornecedor_atualiza_status(bigint,text)',
    'fornecedor_define_codigo_interno(bigint,text)','fornecedor_marca_reembolso(bigint,boolean)',
    'fornecedor_confirma_recebimento(bigint)','fornecedor_relata_problema(bigint,text)',
    'responde_chamado(bigint,text)','marcar_chamado_lido(bigint)','vendedor_abre_chamado(bigint,text,text)',
    'resolve_chamado(bigint)','fornecedor_salva_config(jsonb)','abrir_repasse_do_pedido(bigint)',
    'vendedor_declara_pagamento(bigint,text)','desfazer_pagamento_do_pedido(bigint)']
  loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
