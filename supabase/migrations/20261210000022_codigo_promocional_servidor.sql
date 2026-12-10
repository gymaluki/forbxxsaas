-- O cadastro via Supabase Auth client-side (signUp) exige confirmação de
-- e-mail neste projeto, então a conta fica sem sessão até confirmar — o que
-- quebrava o código promocional embutido no login (nunca chegava a logar).
-- Agora quem cria a conta e já confirma é a rota de servidor
-- /api/acesso-promocional (chave de serviço, igual ao webhook da ApplyFy);
-- esta função só grava o acesso e consome a vaga, chamada só pelo servidor.
create or replace function public.ativar_codigo_promocional_para(p_codigo text, p_user_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_dias int;
begin
  update public.codigos_promocionais
  set usos_atual = usos_atual + 1
  where codigo = lower(trim(coalesce(p_codigo, ''))) and ativo and usos_atual < usos_max
  returning dias_acesso into v_dias;

  if v_dias is null then
    return jsonb_build_object('ok', false, 'erro', 'código inválido ou esgotado');
  end if;

  update public.profiles
  set acesso_expira_em = now() + (v_dias || ' days')::interval
  where id = p_user_id;

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.ativar_codigo_promocional_para(text, uuid) from public, anon, authenticated;
grant execute on function public.ativar_codigo_promocional_para(text, uuid) to service_role;
