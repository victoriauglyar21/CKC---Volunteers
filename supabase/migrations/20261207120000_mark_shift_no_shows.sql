alter table public.shift_call_out_logs
  drop constraint shift_call_out_logs_action_check,
  add constraint shift_call_out_logs_action_check
    check (action in ('self_dropped', 'removed_by_admin', 'no_call_no_show'));

create table public.shift_no_show_emails (
  id uuid primary key references public.shift_call_out_logs(id) on delete cascade,
  shift_starts_at timestamptz not null,
  shift_ends_at timestamptz,
  next_attempt_at timestamptz not null default now(),
  sent_at timestamptz
);

alter table public.shift_no_show_emails enable row level security;
revoke all on public.shift_no_show_emails from public, anon, authenticated;
grant select (id), update (sent_at) on public.shift_no_show_emails to service_role;

create index shift_no_show_emails_pending_idx
  on public.shift_no_show_emails (next_attempt_at)
  where sent_at is null;

create or replace function public.log_shift_call_out()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  log_action text;
  log_id uuid;
  shift_start timestamptz;
  shift_end timestamptz;
begin
  if new.status is distinct from 'dropped'
    or old.status = 'dropped'
    or coalesce(new.dropped_reason, '') = 'Recurring shift deleted'
  then
    return new;
  end if;

  if new.dropped_reason = 'No call, no show' then
    if actor is null or old.status is distinct from 'active'
      or old.volunteer_id is null or old.volunteer_id = actor
      or new.volunteer_id is distinct from old.volunteer_id
      or new.shift_instance_id is distinct from old.shift_instance_id
    then
      raise exception 'Only another active volunteer can be marked no call, no show.' using errcode = '42501';
    end if;

    if not coalesce(public.is_admin_user(actor), false) then
      perform 1
      from public.shift_assignments as assignment
      join public.profiles as profile on profile.id = assignment.volunteer_id
      where assignment.shift_instance_id = old.shift_instance_id
        and assignment.volunteer_id = actor
        and assignment.status = 'active'
        and lower(btrim(profile.role::text)) in ('lead', 'lead volunteer', 'new lead')
      for share of assignment, profile;

      if not found then
        raise exception 'Only an admin or an active lead on this shift can mark a no-show.' using errcode = '42501';
      end if;
    end if;

    select starts_at, ends_at into shift_start, shift_end
    from public.shift_instances
    where id = old.shift_instance_id;

    if shift_start is null or shift_start > statement_timestamp() then
      raise exception 'A no-show can only be marked once the shift has started.' using errcode = '23514';
    end if;
    log_action := 'no_call_no_show';
  elsif new.volunteer_id is null then
    return new;
  elsif new.dropped_reason = 'Removed by admin' or starts_with(new.dropped_reason, 'Removed by admin: ') then
    log_action := 'removed_by_admin';
  else
    log_action := 'self_dropped';
  end if;

  insert into public.shift_call_out_logs (
    assignment_id, volunteer_id, actor_id, shift_instance_id, action, reason, dropped_at
  )
  values (
    new.id, new.volunteer_id, actor, new.shift_instance_id, log_action, new.dropped_reason,
    coalesce(new.dropped_at, now())
  )
  returning id into log_id;

  if log_action = 'no_call_no_show' then
    insert into public.shift_no_show_emails (id, shift_starts_at, shift_ends_at)
    values (log_id, shift_start, shift_end);
  end if;

  return new;
end;
$$;

-- The call-out trigger enforces authorization for both this RPC and direct updates.
create function public.mark_shift_no_show(target_assignment_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.shift_assignments
  set status = 'dropped',
      dropped_at = statement_timestamp(),
      dropped_reason = 'No call, no show'
  where id = target_assignment_id and status = 'active';

  if not found then
    raise exception 'This volunteer is no longer active on the shift.' using errcode = 'P0002';
  end if;
end;
$$;

revoke execute on function public.mark_shift_no_show(uuid) from public, anon;
grant execute on function public.mark_shift_no_show(uuid) to authenticated;

-- Keep retries within the email provider's idempotency window.
create view public.pending_shift_no_show_emails as
select notice.id, account.email::text as email
from public.shift_no_show_emails as notice
join public.shift_call_out_logs as log on log.id = notice.id
join auth.users as account on account.id = log.volunteer_id
where notice.sent_at is null
  and notice.next_attempt_at <= statement_timestamp()
  and log.created_at > statement_timestamp() - interval '23 hours'
  and nullif(btrim(account.email), '') is not null;

revoke all on public.pending_shift_no_show_emails from public, anon, authenticated, service_role;

create function public.claim_shift_no_show_emails()
returns table (id uuid, email text, shift_starts_at timestamptz, shift_ends_at timestamptz)
language sql
security definer
set search_path = ''
as $$
  with due as (
    select pending.id, pending.email
    from public.pending_shift_no_show_emails as pending
    join public.shift_no_show_emails as notice on notice.id = pending.id
    order by notice.next_attempt_at, notice.id
    limit 10
    for update of notice skip locked
  )
  update public.shift_no_show_emails as notice
  set next_attempt_at = statement_timestamp() + interval '5 minutes'
  from due
  where notice.id = due.id
  returning notice.id, due.email, notice.shift_starts_at, notice.shift_ends_at;
$$;

revoke execute on function public.claim_shift_no_show_emails() from public, anon, authenticated;
grant execute on function public.claim_shift_no_show_emails() to service_role;

create or replace function public.invoke_volunteer_inactivity_email_job()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  function_url text;
  job_secret text;
begin
  if not exists (select 1 from public.pending_volunteer_inactivity_emails)
    and not exists (select 1 from public.pending_shift_no_show_emails)
  then
    return;
  end if;

  select
    max(decrypted_secret) filter (where name = 'volunteer_inactivity_email_url'),
    max(decrypted_secret) filter (where name = 'volunteer_inactivity_email_job_secret')
  into function_url, job_secret
  from vault.decrypted_secrets
  where name in ('volunteer_inactivity_email_url', 'volunteer_inactivity_email_job_secret');

  if coalesce(function_url, '') = '' or coalesce(job_secret, '') = '' then
    raise exception 'Volunteer email job is missing its Vault configuration.';
  end if;

  perform net.http_post(
    url := function_url,
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || job_secret,
      'Content-Type', 'application/json'
    ),
    timeout_milliseconds := 90000
  );
end;
$$;
