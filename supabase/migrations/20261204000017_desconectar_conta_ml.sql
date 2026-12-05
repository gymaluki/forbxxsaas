-- Desconectar a conta do Mercado Livre (como o botão Desconectar da FORNEXA).
--
-- A conta não é apagada: fica com status 'removida' e sem token. Assim os
-- anúncios e pedidos continuam ligados a ela, e se o vendedor conectar a
-- mesma conta de novo tudo volta a funcionar (o retorno do OAuth reativa a
-- linha). Sem token, o Forboox para de ler e de mexer na conta: não importa
-- pedido, não pausa anúncio, não renova o acesso.
-- 'removida' é diferente de 'desconectada' (token caído, que o cron tenta renovar).

alter table public.marketplace_accounts drop constraint if exists marketplace_accounts_status_chk;
alter table public.marketplace_accounts
  add constraint marketplace_accounts_status_chk check (status in ('ativa','desconectada','removida'));

create or replace function public.desconectar_conta_ml(p_conta uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'faça login novamente'; end if;
  update public.marketplace_accounts
     set status = 'removida'
   where id = p_conta and user_id = auth.uid() and marketplace = 'mercado_livre';
  if not found then
    return jsonb_build_object('ok', false, 'erro', 'Conta não encontrada.');
  end if;
  delete from public.marketplace_tokens where account_id = p_conta;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.desconectar_conta_ml(uuid) from public, anon;
grant execute on function public.desconectar_conta_ml(uuid) to authenticated;
