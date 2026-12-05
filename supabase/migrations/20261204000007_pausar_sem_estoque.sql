-- Pausar no Mercado Livre o anúncio de produto que a MS Digital não tem, e
-- reativar quando o estoque volta (api/ml/estoque-anuncios.js, cron 2x/dia,
-- logo depois da sincronização do catálogo). Mesma ideia do
-- ml-pausar-sem-estoque da FORNEXA.
--
-- A marca pausado_sem_estoque_em separa a pausa do sistema da pausa que o
-- próprio vendedor fez: o sistema só reativa o que ele mesmo pausou.

alter table public.listings
  add column pausado_sem_estoque_em timestamptz,
  add column pausa_tentada_em timestamptz,
  add column pausa_falha text;

-- Publicado, sem marca, e o produto acabou (zerado, indisponível ou desativado).
-- Quem falhou há pouco espera 6 horas antes da próxima tentativa.
create or replace function public.anuncios_para_pausar(p_limite int)
returns table (id bigint, account_id uuid, external_item_id text)
language sql stable security definer set search_path = public as $$
  select l.id, l.account_id, l.external_item_id
    from public.listings l
    join public.supplier_products p on p.id = l.product_id
   where l.marketplace = 'mercado_livre'
     and l.status = 'publicado'
     and l.external_item_id is not null
     and l.account_id is not null
     and l.pausado_sem_estoque_em is null
     and (p.stock < 1 or p.indisponivel_no_fornecedor or not p.active)
     and (l.pausa_tentada_em is null or l.pausa_tentada_em < now() - interval '6 hours')
   order by l.id
   limit greatest(1, least(p_limite, 500));
$$;

-- Pausado pelo sistema, e o produto voltou.
create or replace function public.anuncios_para_reativar(p_limite int)
returns table (id bigint, account_id uuid, external_item_id text, quantidade int)
language sql stable security definer set search_path = public as $$
  select l.id, l.account_id, l.external_item_id, least(l.quantity, p.stock)
    from public.listings l
    join public.supplier_products p on p.id = l.product_id
   where l.marketplace = 'mercado_livre'
     and l.pausado_sem_estoque_em is not null
     and l.external_item_id is not null
     and l.account_id is not null
     and p.stock > 0 and p.active and not p.indisponivel_no_fornecedor
     and (l.pausa_tentada_em is null or l.pausa_tentada_em < now() - interval '6 hours')
   order by l.id
   limit greatest(1, least(p_limite, 500));
$$;

revoke execute on function public.anuncios_para_pausar(int) from public, anon, authenticated;
revoke execute on function public.anuncios_para_reativar(int) from public, anon, authenticated;
