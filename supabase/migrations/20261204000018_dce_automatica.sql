-- DC-e (Declaração de Conteúdo eletrônica) emitida pelo Forboox, como na FORNEXA.
--
-- Desde 06/04/2026 não se transporta mercadoria sem documento eletrônico. Sem a
-- DC-e o envio fica parado em invoice_pending, a etiqueta não existe e, passados
-- 3 dias corridos, o Mercado Livre cancela a venda.
--
-- O Forboox emite sozinho quando a venda chega. É documento fiscal no nome do
-- vendedor, que ele é obrigado a emitir de qualquer jeito: o sistema só aperta o
-- botão que ele teria que apertar. Ele vê no pedido que foi emitida pelo
-- Forboox e pode desligar. Ligado por padrão: quem não sabe o que é DC-e é
-- justamente quem perderia a venda.

alter table public.orders
  add column if not exists dce_emitida_em timestamptz,
  add column if not exists dce_emitida_pelo_sistema boolean not null default false;

alter table public.profiles
  add column if not exists dce_automatica boolean not null default true;

-- O vendedor liga e desliga a própria emissão automática.
create or replace function public.definir_dce_automatica(p_ligada boolean)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'faça login novamente'; end if;
  update public.profiles set dce_automatica = coalesce(p_ligada, true) where id = auth.uid();
  return coalesce(p_ligada, true);
end;
$$;

revoke all on function public.definir_dce_automatica(boolean) from public, anon;
grant execute on function public.definir_dce_automatica(boolean) to authenticated;
