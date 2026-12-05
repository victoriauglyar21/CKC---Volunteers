alter table public.volunteer_signup_requests
  add column notification_sent_at timestamptz;

-- All new requests go through the email function, including anonymous requests.
drop function public.request_volunteer_signup(text);

create function public.queue_volunteer_signup_request(p_email text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized_email text := lower(btrim(p_email));
  notification jsonb;
begin
  if normalized_email is null or length(normalized_email) > 254
    or normalized_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;

  if exists (select 1 from auth.users where lower(email) = normalized_email) then
    return null;
  end if;

  insert into public.volunteer_signup_requests (email)
  values (normalized_email)
  on conflict (email) do nothing;

  select jsonb_build_object('id', id, 'email', email)
  into notification
  from public.volunteer_signup_requests
  where email = normalized_email and decision is null and notification_sent_at is null;

  return notification;
end;
$$;

revoke all on function public.queue_volunteer_signup_request(text) from public, anon, authenticated;
grant execute on function public.queue_volunteer_signup_request(text) to service_role;
grant select (id), update (notification_sent_at) on public.volunteer_signup_requests to service_role;
