-- Fotos e descrição escolhidas pelo vendedor em cada anúncio.
-- Vazio = usa as do produto do fornecedor.
alter table public.listings add column if not exists description text;
alter table public.listings add column if not exists images text[];

alter table public.listings drop constraint if exists listings_images_max;
alter table public.listings add constraint listings_images_max
  check (images is null or cardinality(images) <= 10);
alter table public.listings drop constraint if exists listings_description_max;
alter table public.listings add constraint listings_description_max
  check (description is null or char_length(description) <= 50000);

-- Pasta pública das fotos que o vendedor envia (o Mercado Livre baixa por link).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('anuncios', 'anuncios', true, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = true, file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg','image/png','image/webp'];

-- Cada vendedor só grava e apaga dentro da própria pasta (<id do usuário>/...).
drop policy if exists anuncios_envia on storage.objects;
create policy anuncios_envia on storage.objects for insert to authenticated
  with check (bucket_id = 'anuncios' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists anuncios_apaga on storage.objects;
create policy anuncios_apaga on storage.objects for delete to authenticated
  using (bucket_id = 'anuncios' and (storage.foldername(name))[1] = auth.uid()::text);
