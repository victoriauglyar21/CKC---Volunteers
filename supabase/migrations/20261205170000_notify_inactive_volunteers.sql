create table public.volunteer_inactivity_emails (
  id uuid primary key default gen_random_uuid(),
  volunteer_id uuid not null references public.profiles(id) on delete cascade,
  inactive_at timestamptz not null,
  next_attempt_at timestamptz not null default now(),
  sent_at timestamptz
);

alter table public.volunteer_inactivity_emails enable row level security;
revoke all on public.volunteer_inactivity_emails from public, anon, authenticated;
grant select (id), update (sent_at) on public.volunteer_inactivity_emails to service_role;

create index volunteer_inactivity_emails_pending_idx
  on public.volunteer_inactivity_emails (next_attempt_at)
  where sent_at is null;

create function public.queue_volunteer_inactivity_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.volunteer_inactivity_emails (volunteer_id, inactive_at)
  values (new.id, new.volunteer_inactive_at);
  return new;
end;
$$;

create trigger queue_volunteer_inactivity_email
after update of volunteer_inactive_at on public.profiles
for each row
when (old.volunteer_inactive_at is null and new.volunteer_inactive_at is not null)
execute function public.queue_volunteer_inactivity_email();

-- Check the current status and sign-in address at send time. Stop retries within
-- Resend's 24-hour idempotency window, including when a response is lost.
create view public.pending_volunteer_inactivity_emails as
select notice.id, account.email::text as email
from public.volunteer_inactivity_emails as notice
join public.profiles as profile
  on profile.id = notice.volunteer_id and profile.volunteer_inactive_at = notice.inactive_at
join auth.users as account on account.id = notice.volunteer_id
where notice.sent_at is null
  and notice.next_attempt_at <= statement_timestamp()
  and notice.inactive_at > statement_timestamp() - interval '23 hours'
  and nullif(btrim(account.email), '') is not null;

revoke all on public.pending_volunteer_inactivity_emails from public, anon, authenticated, service_role;

create function public.claim_volunteer_inactivity_emails()
returns table (id uuid, email text)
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
  returning notice.id, due.email;
$$;

revoke execute on function public.claim_volunteer_inactivity_emails() from public, anon, authenticated;
grant execute on function public.claim_volunteer_inactivity_emails() to service_role;

create function public.invoke_volunteer_inactivity_email_job()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  function_url text;
  job_secret text;
begin
  if not exists (select 1 from public.pending_volunteer_inactivity_emails) then
    return;
  end if;

  select
    max(decrypted_secret) filter (where name = 'volunteer_inactivity_email_url'),
    max(decrypted_secret) filter (where name = 'volunteer_inactivity_email_job_secret')
  into function_url, job_secret
  from vault.decrypted_secrets
  where name in ('volunteer_inactivity_email_url', 'volunteer_inactivity_email_job_secret');

  if coalesce(function_url, '') = '' or coalesce(job_secret, '') = '' then
    raise exception 'Volunteer inactivity email job is missing its Vault configuration.';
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

revoke execute on function public.invoke_volunteer_inactivity_email_job() from public, anon, authenticated;

select cron.schedule(
  'send-volunteer-inactivity-emails',
  '* * * * *',
  'select public.invoke_volunteer_inactivity_email_job();'
);
