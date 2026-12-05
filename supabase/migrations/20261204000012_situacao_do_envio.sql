-- Situação do envio no Mercado Livre, para o portal do fornecedor mostrar o selo
-- certo antes do clique em Etiqueta (DC-e faltando, ML segurando até uma data...).
alter table public.orders add column if not exists ml_substatus text;
alter table public.orders add column if not exists ml_visto_em timestamptz;
alter table public.orders add column if not exists ml_liberacao_em timestamptz;
