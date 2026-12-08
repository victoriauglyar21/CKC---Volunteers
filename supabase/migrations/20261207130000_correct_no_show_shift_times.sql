-- Match the calendar's standard shift times, even on older instances with stale timestamps.
create function public.resolve_no_show_shift_times(
  shift_title text,
  shift_date date,
  stored_start timestamptz,
  stored_end timestamptz
)
returns table (starts_at timestamptz, ends_at timestamptz)
language sql
stable
set search_path = ''
as $$
  with schedule as (
    select
      coalesce(shift_date, (stored_start at time zone 'America/Denver')::date) as day,
      case
        when shift_title ~* '\m(morning|am)\M' then time '09:00'
        when shift_title ~* '\m(evening|pm)\M' then time '17:00'
      end as start_time
  )
  select
    coalesce((day + start_time) at time zone 'America/Denver', stored_start),
    coalesce((day + start_time + interval '2 hours') at time zone 'America/Denver', stored_end)
  from schedule;
$$;

revoke execute on function public.resolve_no_show_shift_times(text, date, timestamptz, timestamptz)
  from public, anon, authenticated;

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

    select schedule.starts_at, schedule.ends_at into shift_start, shift_end
    from public.shift_instances as shift
    left join public.shift_templates as template on template.id = shift.template_id
    cross join lateral public.resolve_no_show_shift_times(
      template.title, shift.shift_date, shift.starts_at, shift.ends_at
    ) as schedule
    where shift.id = old.shift_instance_id;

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

-- Update notices that have never been claimed so retries keep their original email contents.
with corrected as (
  select log.id, schedule.starts_at, schedule.ends_at
  from public.shift_call_out_logs as log
  join public.shift_no_show_emails as notice on notice.id = log.id
  join public.shift_instances as shift on shift.id = log.shift_instance_id
  left join public.shift_templates as template on template.id = shift.template_id
  cross join lateral public.resolve_no_show_shift_times(
    template.title, shift.shift_date, notice.shift_starts_at, notice.shift_ends_at
  ) as schedule
  where notice.sent_at is null
    and notice.next_attempt_at = log.created_at
    and log.created_at > statement_timestamp() - interval '23 hours'
  for update of notice skip locked
)
update public.shift_no_show_emails as notice
set shift_starts_at = corrected.starts_at, shift_ends_at = corrected.ends_at
from corrected
where notice.id = corrected.id
  and (notice.shift_starts_at, notice.shift_ends_at)
    is distinct from (corrected.starts_at, corrected.ends_at);
