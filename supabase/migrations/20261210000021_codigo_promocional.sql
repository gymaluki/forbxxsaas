-- Código promocional usado como senha no cadastro: quem digita o e-mail que
-- quiser + a senha "raia31" no cadastro normal do painel ganha acesso de
-- vendedor por 1 ano, limitado às 10 primeiras pessoas que usarem esse código.
-- Depois de esgotado, o cadastro continua funcionando normal (conta criada),
-- só não ganha mais o acesso automático.

create table public.codigos_promocionais (
  codigo text primary key,
  usos_max int not null,
  usos_atual int not null default 0,
  dias_acesso int not null default 365,
  ativo boolean not null default true,
  criado_em timestamptz not null default now()
);

alter table public.codigos_promocionais enable row level security;
-- Sem policy de propósito: só a função abaixo (security definer) mexe aqui.

insert into public.codigos_promocionais (codigo, usos_max, dias_acesso)
values ('raia31', 10, 365);

create or replace function public.ativar_codigo_promocional(p_codigo text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_dias int;
begin
  if auth.uid() is null then return jsonb_build_object('ok', false, 'erro', 'faça login novamente'); end if;

  update public.codigos_promocionais
  set usos_atual = usos_atual + 1
  where codigo = lower(trim(coalesce(p_codigo, ''))) and ativo and usos_atual < usos_max
  returning dias_acesso into v_dias;

  if v_dias is null then
    return jsonb_build_object('ok', false, 'erro', 'código inválido ou esgotado');
  end if;

  update public.profiles
  set acesso_expira_em = now() + (v_dias || ' days')::interval
  where id = auth.uid();

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on table public.codigos_promocionais from public, anon, authenticated, service_role;
revoke all on function public.ativar_codigo_promocional(text) from public, anon;
grant execute on function public.ativar_codigo_promocional(text) to authenticated;
grant execute on function public.ativar_codigo_promocional(text) to service_role;
