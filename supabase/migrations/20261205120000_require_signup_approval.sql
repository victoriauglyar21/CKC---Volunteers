create table public.volunteer_signup_requests (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  requested_at timestamptz not null default now(),
  decision text check (decision in ('approved', 'declined')),
  decided_at timestamptz,
  decided_by uuid references auth.users(id) on delete set null
);

alter table public.volunteer_signup_requests enable row level security;
revoke all on public.volunteer_signup_requests from public, anon, authenticated;
grant select on public.volunteer_signup_requests to authenticated;

-- Use the same organizer account as PRIMARY_ADMIN_EMAIL in the app.
create function public.can_review_volunteer_signups()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_admin_user(auth.uid()) and exists (
    select 1 from auth.users
    where id = auth.uid()
      and lower(email) = 'victoriauglyar21@gmail.com'
      and email_confirmed_at is not null
  );
$$;

revoke all on function public.can_review_volunteer_signups() from public, anon, authenticated;
grant execute on function public.can_review_volunteer_signups() to authenticated;

create policy "The organizer can read volunteer access requests"
  on public.volunteer_signup_requests for select to authenticated
  using ((select public.can_review_volunteer_signups()));

create function public.request_volunteer_signup(p_email text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized_email text := lower(btrim(p_email));
begin
  if normalized_email is null or length(normalized_email) > 254
    or normalized_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;

  insert into public.volunteer_signup_requests (email)
  select normalized_email
  where not exists (
    select 1 from auth.users where lower(email) = normalized_email
  )
  on conflict (email) do nothing;
end;
$$;

revoke all on function public.request_volunteer_signup(text) from public, anon, authenticated;
grant execute on function public.request_volunteer_signup(text) to anon, authenticated;

create function public.review_volunteer_signup(p_id uuid, p_decision text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.can_review_volunteer_signups() then
    raise exception 'Only the organizer can review access requests.' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('approved', 'declined') then
    raise exception 'Invalid decision.' using errcode = '22023';
  end if;

  update public.volunteer_signup_requests
  set decision = p_decision, decided_at = now(), decided_by = auth.uid()
  where id = p_id and decision is null;
  return found;
end;
$$;

revoke all on function public.review_volunteer_signup(uuid, text) from public, anon, authenticated;
grant execute on function public.review_volunteer_signup(uuid, text) to authenticated;

-- Enable this as the Before User Created Auth hook with email confirmation enabled.
create function public.require_volunteer_signup_approval(event jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if event #>> '{user,app_metadata,provider}' = 'email' and exists (
    select 1 from public.volunteer_signup_requests
    where email = lower(btrim(event #>> '{user,email}')) and decision = 'approved'
  ) then
    return '{}'::jsonb;
  end if;

  return jsonb_build_object('error', jsonb_build_object(
    'http_code', 403,
    'message', 'This email needs approval before you can create an account.'
  ));
end;
$$;

revoke all on function public.require_volunteer_signup_approval(jsonb) from public, anon, authenticated;
grant execute on function public.require_volunteer_signup_approval(jsonb) to supabase_auth_admin;
