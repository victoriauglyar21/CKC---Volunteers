alter table public.volunteer_inactivity_emails add column reason text;

create or replace function public.queue_volunteer_inactivity_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.volunteer_inactivity_emails (volunteer_id, inactive_at, reason)
  values (
    new.id,
    new.volunteer_inactive_at,
    case
      when auth.uid() is null then 'Our records indicate you have not volunteered in 3 weeks or more.'
      else 'An administrator marked your volunteer account inactive.'
    end
  );
  return new;
end;
$$;

create function public.set_volunteer_inactive(
  target_volunteer_id uuid,
  make_inactive boolean,
  inactivity_reason text
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  clean_reason text := nullif(btrim(inactivity_reason), '');
  previous_inactive_at timestamptz;
  new_inactive_at timestamptz;
begin
  if not public.is_admin_user(auth.uid()) then
    raise exception 'Only admins can change volunteer activity.' using errcode = '42501';
  end if;
  if length(clean_reason) > 300 then
    raise exception 'Use 300 characters or fewer for the reason.' using errcode = '22023';
  end if;

  select volunteer_inactive_at into previous_inactive_at
  from public.profiles
  where id = target_volunteer_id
  for update;

  new_inactive_at := public.set_volunteer_inactive(target_volunteer_id, make_inactive);
  if previous_inactive_at is null and new_inactive_at is not null and clean_reason is not null then
    update public.volunteer_inactivity_emails as notice
    set reason = clean_reason
    where notice.volunteer_id = target_volunteer_id
      and notice.inactive_at = new_inactive_at;
  end if;
  return new_inactive_at;
end;
$$;

revoke execute on function public.set_volunteer_inactive(uuid, boolean, text) from public, anon;
grant execute on function public.set_volunteer_inactive(uuid, boolean, text) to authenticated;

drop function public.claim_volunteer_inactivity_emails();

create function public.claim_volunteer_inactivity_emails()
returns table (id uuid, email text, reason text)
language sql
security definer
set search_path = ''
as $$
  with due as (
    select pending.id, pending.email
    from public.pending_volunteer_inactivity_emails as pending
    join public.volunteer_inactivity_emails as notice on notice.id = pending.id
    order by notice.next_attempt_at, notice.id
    limit 10
    for update of notice skip locked
  )
  update public.volunteer_inactivity_emails as notice
  set next_attempt_at = statement_timestamp() + interval '5 minutes'
  from due
  where notice.id = due.id
  returning notice.id, due.email, notice.reason;
$$;

revoke execute on function public.claim_volunteer_inactivity_emails() from public, anon, authenticated;
grant execute on function public.claim_volunteer_inactivity_emails() to service_role;
