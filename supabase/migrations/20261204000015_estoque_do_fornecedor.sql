-- Estoque do fornecedor no Portal (como o EstoqueFornecedor da FORNEXA).
--
-- O fornecedor ajusta quantidade, preço de custo e "tenho / não tenho" de
-- cada produto, e cadastra produto próprio que não está na MS Digital.
--
-- O catálogo da MS Digital é sincronizado duas vezes por dia e sobrescreveria
-- o que o fornecedor digitou. Por isso cada ajuste à mão marca o campo como
-- manual (estoque_manual / custo_manual) e a sincronização deixa esse campo
-- em paz até o fornecedor clicar em "Voltar a seguir a MS Digital".

alter table public.supplier_products
  add column if not exists estoque_manual boolean not null default false,
  add column if not exists custo_manual boolean not null default false;

-- O que o fornecedor vê: tudo dele, o mais novo primeiro.
create or replace function public.fornecedor_meus_produtos()
returns table (
  id bigint, nome text, imagem text, categoria text, preco numeric, estoque integer,
  ativo boolean, indisponivel boolean, origem text, estoque_manual boolean,
  custo_manual boolean, anuncios bigint, vendas_30d bigint
)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_supplier() then
    raise exception 'apenas fornecedores podem ver o estoque';
  end if;
  return query
  select p.id, p.name, coalesce(nullif(p.image_url, ''), p.images[1]), coalesce(p.category, 'Diversos'),
         p.cost, coalesce(p.stock, 0), p.active, coalesce(p.indisponivel_no_fornecedor, false),
         p.fornecedor, p.estoque_manual, p.custo_manual,
         (select count(*) from public.listings l where l.product_id = p.id and l.status = 'publicado'),
         (select coalesce(sum(o.qty), 0) from public.orders o
           where o.product_id = p.id and o.created_at > now() - interval '30 days'
             and o.status <> 'cancelado')
    from public.supplier_products p
   order by p.created_at desc nulls last, p.name;
end;
$$;

-- Zerou, não tem. Pôs número, tem. Negativo não existe em prateleira.
create or replace function public.fornecedor_ajusta_estoque(p_produto bigint, p_quantidade integer)
returns integer
language plpgsql security definer set search_path = public as $$
declare v_novo integer;
begin
  if not public.is_supplier() then
    raise exception 'apenas fornecedores podem ajustar estoque';
  end if;
  v_novo := greatest(0, least(coalesce(p_quantidade, 0), 1000000));
  update public.supplier_products
     set stock = v_novo, indisponivel_no_fornecedor = (v_novo = 0), estoque_manual = true
   where id = p_produto;
  if not found then raise exception 'produto não encontrado'; end if;
  return v_novo;
end;
$$;

-- "Não tenho" / "Voltei a ter". Voltando sem número, uma unidade é o mínimo
-- honesto para dizer "tenho"; o fornecedor corrige depois.
create or replace function public.fornecedor_define_disponibilidade(p_produto bigint, p_disponivel boolean)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_supplier() then
    raise exception 'apenas fornecedores podem mudar isto';
  end if;
  update public.supplier_products
     set indisponivel_no_fornecedor = not coalesce(p_disponivel, true),
         stock = case when coalesce(p_disponivel, true) then greatest(1, coalesce(stock, 0)) else 0 end,
         estoque_manual = true
   where id = p_produto;
  if not found then raise exception 'produto não encontrado'; end if;
  return coalesce(p_disponivel, true);
end;
$$;

-- Preço de custo. Produto que entrou sem preço fica inativo; ao receber preço, entra.
create or replace function public.fornecedor_define_preco(p_produto bigint, p_preco numeric)
returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_supplier() then
    raise exception 'apenas fornecedores podem mudar o preço';
  end if;
  if coalesce(p_preco, 0) <= 0 then
    return jsonb_build_object('ok', false, 'erro', 'Informe o preço de custo do produto.');
  end if;
  if p_preco > 100000 then
    return jsonb_build_object('ok', false, 'erro', 'Preço alto demais. Confira a vírgula.');
  end if;
  update public.supplier_products
     set cost = round(p_preco, 2), custo_manual = true,
         active = case when not active and coalesce(cost, 0) = 0 then true else active end
   where id = p_produto;
  if not found then
    return jsonb_build_object('ok', false, 'erro', 'Produto não encontrado.');
  end if;
  return jsonb_build_object('ok', true, 'preco', round(p_preco, 2));
end;
$$;

-- Devolve o produto à sincronização: na próxima rodada a MS Digital volta a
-- mandar no estoque e no preço.
create or replace function public.fornecedor_segue_ms_digital(p_produto bigint)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_supplier() then
    raise exception 'apenas fornecedores';
  end if;
  update public.supplier_products
     set estoque_manual = false, custo_manual = false
   where id = p_produto and fornecedor = 'MS Digital';
  return found;
end;
$$;

-- Produto próprio, fora da MS Digital. Sai já no catálogo dos vendedores.
create or replace function public.fornecedor_cadastra_produto(
  p_nome text, p_preco numeric, p_estoque integer default 0,
  p_foto text default null, p_descricao text default null, p_categoria text default null
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_id bigint; v_nome text := btrim(coalesce(p_nome, '')); v_foto text := nullif(btrim(coalesce(p_foto, '')), '');
begin
  if not public.is_supplier() then
    raise exception 'apenas fornecedores podem cadastrar produto';
  end if;
  if length(v_nome) < 3 then
    return jsonb_build_object('ok', false, 'erro', 'Escreva o nome do produto.');
  end if;
  if length(v_nome) > 200 then
    return jsonb_build_object('ok', false, 'erro', 'Nome longo demais (máximo 200 letras).');
  end if;
  if coalesce(p_preco, 0) <= 0 then
    return jsonb_build_object('ok', false, 'erro', 'Informe o preço de custo do produto.');
  end if;
  if p_preco > 100000 then
    return jsonb_build_object('ok', false, 'erro', 'Preço alto demais. Confira a vírgula.');
  end if;
  if v_foto is not null and v_foto !~* '^https://' then
    return jsonb_build_object('ok', false, 'erro', 'O link da foto precisa começar com https://');
  end if;
  insert into public.supplier_products
    (sku, name, category, cost, stock, image_url, images, description, active,
     indisponivel_no_fornecedor, fornecedor, estoque_manual, custo_manual)
  values
    (null, v_nome, coalesce(nullif(btrim(coalesce(p_categoria, '')), ''), 'Diversos'), round(p_preco, 2),
     greatest(0, coalesce(p_estoque, 0)), v_foto, case when v_foto is null then '{}' else array[v_foto] end,
     nullif(btrim(coalesce(p_descricao, '')), ''), true, coalesce(p_estoque, 0) <= 0, 'Próprio', true, true)
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'fornecedor_meus_produtos()', 'fornecedor_ajusta_estoque(bigint,integer)',
    'fornecedor_define_disponibilidade(bigint,boolean)', 'fornecedor_define_preco(bigint,numeric)',
    'fornecedor_segue_ms_digital(bigint)',
    'fornecedor_cadastra_produto(text,numeric,integer,text,text,text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
