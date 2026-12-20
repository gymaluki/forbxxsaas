-- Trava no banco: impede que uma leitura incompleta do fornecedor esconda o catálogo.
-- Se mais de 50 produtos com estoque forem marcados como indisponíveis em 10 minutos,
-- os seguintes são ignorados (continuam disponíveis) e o caso fica registrado em sync_marcacoes.
-- Motivo: em 18–20/12/2026 a leitura da MS Digital trouxe só 3 produtos e escondeu 470.
create table if not exists public.sync_marcacoes (id bigserial primary key, produto_id bigint, bloqueado boolean not null default false, em timestamptz not null default now());
alter table public.sync_marcacoes enable row level security;

create or replace function public.trava_indisponivel_em_massa() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(old.indisponivel_no_fornecedor,false) = false
     and new.indisponivel_no_fornecedor = true
     and coalesce(new.estoque_manual,false) = false then
    if (select count(*) from public.sync_marcacoes where not bloqueado and em > now() - interval '10 minutes') >= 50 then
      new.indisponivel_no_fornecedor := false;
      insert into public.sync_marcacoes(produto_id, bloqueado) values (new.id, true);
    else
      insert into public.sync_marcacoes(produto_id) values (new.id);
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trava_indisponivel_em_massa on public.supplier_products;
create trigger trava_indisponivel_em_massa before update of indisponivel_no_fornecedor on public.supplier_products
for each row execute function public.trava_indisponivel_em_massa();
