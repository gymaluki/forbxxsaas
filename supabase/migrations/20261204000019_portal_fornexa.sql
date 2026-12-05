-- Portal do Fornecedor da FORNEXA rodando no Forboox.
--
-- O fornecedor é o mesmo nos dois sistemas e já sabe usar o portal da
-- FORNEXA. Por isso o Forboox passa a servir o próprio código daquele portal
-- (pasta portal-fornecedor/, publicado em /fornecedor), sem redesenho.
--
-- Esta migration é a ponte: o portal pede os dados com os nomes e formatos da
-- FORNEXA, e aqui eles saem das tabelas do Forboox.
--   * visões fx_*: o portal lê `pedidos_do_fornecedor`, `suppliers` e
--     `mensagens_do_fornecedor`; o cliente do portal troca esses nomes por
--     fx_pedidos_do_fornecedor, fx_suppliers e fx_mensagens_do_fornecedor.
--   * funções que só existem na FORNEXA, com a mesma assinatura de lá,
--     chamando as do Forboox por dentro.
-- As funções com o mesmo nome nos dois lados (reservar, código interno,
-- devolução, estoque…) já existiam; diferenças de nome de parâmetro são
-- acertadas no cliente do portal (portal-fornecedor/src/lib/supabase.ts).

-- ---------------------------------------------------------------------------
-- Status: a FORNEXA usa pending/separating/shipped/delivered/cancelled.
-- ---------------------------------------------------------------------------
create or replace function public.fx_status(p text)
returns text language sql immutable as $$
  select case p
    when 'novo' then 'pending'
    when 'em_separacao' then 'separating'
    when 'despachado' then 'shipped'
    when 'entregue' then 'delivered'
    when 'devolvido' then 'delivered'
    when 'cancelado' then 'cancelled'
    else p end;
$$;

-- ---------------------------------------------------------------------------
-- Pedidos, no formato da view da FORNEXA. Lê a view do Forboox, que já filtra
-- por fornecedor e já esconde o preço de venda do vendedor.
-- ---------------------------------------------------------------------------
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

revoke all on public.fx_pedidos_do_fornecedor from anon;
grant select on public.fx_pedidos_do_fornecedor to authenticated;

-- ---------------------------------------------------------------------------
-- O cadastro do fornecedor (a tabela `suppliers` da FORNEXA). O Forboox tem um
-- fornecedor só, em fornecedor_config. auth_user_id é quem está logado, desde
-- que seja fornecedor (ou admin): é assim que o portal descobre o acesso.
-- ---------------------------------------------------------------------------
create or replace view public.fx_suppliers
with (security_invoker = true) as
select
  c.id,
  coalesce(nullif(btrim(c.nome_empresa), ''), 'MS Digital') as name,
  c.nome_empresa as company_name,
  auth.uid() as auth_user_id,
  c.chave_pix,
  c.horario_corte,
  c.horario_corte_flex,
  c.avisos,
  c.cep,
  c.logradouro,
  c.numero,
  c.bairro,
  c.complemento,
  c.cidade as city,
  c.estado as state,
  c.taxa_embalagem,
  c.transportadora_nome,
  c.transportadora_contato,
  c.exige_pagamento_antecipado,
  true as controla_estoque
from public.fornecedor_config c
where c.id = 1 and public.is_supplier();

revoke all on public.fx_suppliers from anon;
grant select on public.fx_suppliers to authenticated;

-- A conversa do pedido: o RLS de ticket_messages continua valendo.
create or replace view public.fx_mensagens_do_fornecedor
with (security_invoker = true) as
select m.id, m.ticket_id, coalesce(m.autor, 'vendedor') as autor, m.body as corpo, m.created_at
from public.ticket_messages m;

revoke all on public.fx_mensagens_do_fornecedor from anon;
grant select on public.fx_mensagens_do_fornecedor to authenticated;

-- ---------------------------------------------------------------------------
-- Funções que só a FORNEXA tem, com a assinatura de lá.
-- ---------------------------------------------------------------------------

-- Andar com o pedido (Separar / Despachado / Entregue). Erro vira exceção,
-- porque lá a função não devolve nada e o portal só olha o erro.
create or replace function public.fornecedor_atualiza_status_pedido(p_pedido_id bigint, p_novo_status text)
returns void
language plpgsql security definer set search_path = public as $$
declare v_status text; v jsonb;
begin
  v_status := case p_novo_status
    when 'pending' then 'novo' when 'sent_to_supplier' then 'novo'
    when 'separating' then 'em_separacao' when 'shipped' then 'despachado'
    when 'delivered' then 'entregue' when 'cancelled' then 'cancelado'
    else p_novo_status end;
  v := public.fornecedor_atualiza_status(p_pedido_id, v_status);
  if coalesce((v->>'ok')::boolean, true) = false then
    raise exception '%', coalesce(v->>'erro', 'Não foi possível atualizar o pedido.');
  end if;
end;
$$;

-- Confirmar o PIX de um lote inteiro: confirmar um pedido do repasse confirma todos.
create or replace function public.fornecedor_confirma_repasse(p_repasse bigint)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_pedido bigint;
begin
  if not public.is_supplier() then raise exception 'apenas fornecedores'; end if;
  select id into v_pedido from public.orders
   where repasse_id = p_repasse and pago_em is not null
   order by id limit 1;
  if v_pedido is null then
    return jsonb_build_object('ok', false, 'erro', 'O vendedor ainda não informou o pagamento deste lote.');
  end if;
  return public.fornecedor_confirma_recebimento(v_pedido);
end;
$$;

create or replace function public.fornecedor_responde_chamado(p_chamado_id bigint, p_mensagem text)
returns void
language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  v := public.responde_chamado(p_chamado_id, p_mensagem);
  if coalesce((v->>'ok')::boolean, true) = false then
    raise exception '%', coalesce(v->>'erro', 'Não foi possível responder.');
  end if;
end;
$$;

-- Configurações em partes, como na tela Recebimento da FORNEXA. Cada uma mexe
-- só no que é dela (o fornecedor_salva_config do Forboox grava tudo de uma vez).
create or replace function public.fornecedor_define_recebimento(p_chave_pix text)
returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_supplier() then raise exception 'apenas fornecedores'; end if;
  insert into public.fornecedor_config (id) values (1) on conflict (id) do nothing;
  update public.fornecedor_config
     set chave_pix = nullif(left(btrim(coalesce(p_chave_pix, '')), 120), ''), updated_at = now()
   where id = 1;
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.fornecedor_define_operacao(p_corte time, p_corte_flex time, p_avisos text)
returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_supplier() then raise exception 'apenas fornecedores'; end if;
  insert into public.fornecedor_config (id) values (1) on conflict (id) do nothing;
  update public.fornecedor_config
     set horario_corte = p_corte, horario_corte_flex = p_corte_flex,
         avisos = nullif(left(btrim(coalesce(p_avisos, '')), 1000), ''), updated_at = now()
   where id = 1;
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.fornecedor_define_taxa_embalagem(p_valor numeric)
returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_supplier() then raise exception 'apenas fornecedores'; end if;
  if coalesce(p_valor, 0) < 0 or p_valor > 50 then
    return jsonb_build_object('ok', false, 'erro', 'A taxa de embalagem vai de R$ 0 a R$ 50.');
  end if;
  insert into public.fornecedor_config (id) values (1) on conflict (id) do nothing;
  update public.fornecedor_config set taxa_embalagem = round(coalesce(p_valor, 0), 2), updated_at = now() where id = 1;
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.fornecedor_define_endereco(
  p_cep text, p_logradouro text, p_numero text, p_bairro text,
  p_complemento text, p_cidade text, p_estado text
)
returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_supplier() then raise exception 'apenas fornecedores'; end if;
  insert into public.fornecedor_config (id) values (1) on conflict (id) do nothing;
  update public.fornecedor_config
     set cep = nullif(left(btrim(coalesce(p_cep, '')), 9), ''),
         logradouro = nullif(left(btrim(coalesce(p_logradouro, '')), 120), ''),
         numero = nullif(left(btrim(coalesce(p_numero, '')), 20), ''),
         bairro = nullif(left(btrim(coalesce(p_bairro, '')), 80), ''),
         complemento = nullif(left(btrim(coalesce(p_complemento, '')), 80), ''),
         cidade = nullif(left(btrim(coalesce(p_cidade, '')), 80), ''),
         estado = nullif(upper(left(btrim(coalesce(p_estado, '')), 2)), ''),
         updated_at = now()
   where id = 1;
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.fornecedor_define_transportadora(p_nome text, p_contato text)
returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_supplier() then raise exception 'apenas fornecedores'; end if;
  insert into public.fornecedor_config (id) values (1) on conflict (id) do nothing;
  update public.fornecedor_config
     set transportadora_nome = nullif(left(btrim(coalesce(p_nome, '')), 80), ''),
         transportadora_contato = nullif(left(btrim(coalesce(p_contato, '')), 120), ''),
         updated_at = now()
   where id = 1;
  return jsonb_build_object('ok', true);
end;
$$;

-- No Forboox o estoque é sempre controlado (vem da MS Digital). A chave não
-- aparece no portal; a função existe só para a chamada não quebrar.
create or replace function public.fornecedor_define_controle_estoque(p_ativo boolean)
returns boolean
language sql security definer set search_path = public as $$
  select true;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'fornecedor_atualiza_status_pedido(bigint,text)', 'fornecedor_confirma_repasse(bigint)',
    'fornecedor_responde_chamado(bigint,text)', 'fornecedor_define_recebimento(text)',
    'fornecedor_define_operacao(time,time,text)', 'fornecedor_define_taxa_embalagem(numeric)',
    'fornecedor_define_endereco(text,text,text,text,text,text,text)',
    'fornecedor_define_transportadora(text,text)', 'fornecedor_define_controle_estoque(boolean)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
