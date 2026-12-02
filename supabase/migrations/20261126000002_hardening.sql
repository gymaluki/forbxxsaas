alter function public.touch_updated_at() set search_path = public;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.is_supplier() from public, anon;
grant execute on function public.is_supplier() to authenticated;
