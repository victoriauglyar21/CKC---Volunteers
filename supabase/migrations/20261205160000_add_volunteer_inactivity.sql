alter table public.profiles
  add column volunteer_inactive_at timestamptz,
  add column volunteer_reactivated_at timestamptz;

create index if not exists shift_assignments_active_volunteer_idx
  on public.shift_assignments (volunteer_id, shift_instance_id)
  where status = 'active';

-- Profile edits and onboarding use direct table writes. Status changes use the admin function below.
create function public.protect_volunteer_activity()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      if new.volunteer_inactive_at is not null or new.volunteer_reactivated_at is not null then
        raise exception 'Volunteer activity is managed by admins.' using errcode = '42501';
      end if;
    elsif new.volunteer_inactive_at is distinct from old.volunteer_inactive_at
      or new.volunteer_reactivated_at is distinct from old.volunteer_reactivated_at
    then
      raise exception 'Volunteer activity is managed by admins.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create trigger protect_volunteer_activity
before insert or update on public.profiles
for each row execute function public.protect_volunteer_activity();

create function public.set_volunteer_inactive(target_volunteer_id uuid, make_inactive boolean)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  inactive_at timestamptz;
begin
  if not public.is_admin_user(auth.uid()) then
    raise exception 'Only admins can change volunteer activity.' using errcode = '42501';
  end if;
  if make_inactive is null then
    raise exception 'Choose active or inactive.' using errcode = '22004';
  end if;

  update public.profiles
  set
    volunteer_inactive_at = case
      when make_inactive then coalesce(volunteer_inactive_at, statement_timestamp())
      else null
    end,
    volunteer_reactivated_at = case
      when not make_inactive and volunteer_inactive_at is not null then statement_timestamp()
      else volunteer_reactivated_at
    end
  where id = target_volunteer_id
    and role in ('Regular Volunteer', 'Lead')
  returning volunteer_inactive_at into inactive_at;

  if not found then
    raise exception 'Volunteer not found.' using errcode = 'P0002';
  end if;
  return inactive_at;
end;
$$;

revoke execute on function public.set_volunteer_inactive(uuid, boolean) from public, anon;
grant execute on function public.set_volunteer_inactive(uuid, boolean) to authenticated;

create function public.prevent_inactive_shift_assignments()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status not in ('active', 'pending') or new.volunteer_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE'
    and new.volunteer_id is not distinct from old.volunteer_id
    and new.status is not distinct from old.status
    and new.shift_instance_id is not distinct from old.shift_instance_id
  then
    return new;
  end if;
  if exists (
    select 1
    from public.profiles
    where id = new.volunteer_id and volunteer_inactive_at is not null
  ) then
    raise exception 'Reactivate this volunteer before assigning them a shift.' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger prevent_inactive_shift_assignments
before insert or update of volunteer_id, status, shift_instance_id on public.shift_assignments
for each row execute function public.prevent_inactive_shift_assignments();

create function public.deactivate_inactive_volunteers()
returns void
language sql
set search_path = ''
as $$
  update public.profiles as profile
  set volunteer_inactive_at = statement_timestamp()
  where profile.role in ('Regular Volunteer', 'Lead')
    and profile.volunteer_inactive_at is null
    and greatest(
      coalesce(profile.created_at, profile.joined_at::date::timestamp at time zone 'America/Denver'),
      profile.volunteer_reactivated_at
    ) <= statement_timestamp() - interval '504 hours'
    and not exists (
      select 1
      from public.shift_assignments as assignment
      join public.shift_instances as shift on shift.id = assignment.shift_instance_id
      left join public.shift_templates as template on template.id = shift.template_id
      cross join lateral (
        select coalesce(shift.shift_date, (shift.starts_at at time zone 'America/Denver')::date) as day
      ) as shift_day
      cross join lateral (
        select case
          -- Match the calendar's canonical times for older shifts with early or missing end timestamps.
          when template.title ~* '\m(morning|am)\M' then
            greatest(shift.ends_at, (shift_day.day + time '11:00') at time zone 'America/Denver')
          when template.title ~* '\m(evening|pm)\M' then
            greatest(shift.ends_at, (shift_day.day + time '19:00') at time zone 'America/Denver')
          else coalesce(
            shift.ends_at,
            (shift_day.day + coalesce(
              (to_jsonb(template) ->> 'End Time')::time,
              (to_jsonb(template) ->> 'end_time')::time,
              time '11:00'
            )) at time zone 'America/Denver'
          )
        end as ends_at
      ) as completion
      where assignment.volunteer_id = profile.id
        and assignment.status = 'active'
        and coalesce(shift.starts_at, completion.ends_at) <= statement_timestamp()
        and completion.ends_at <= statement_timestamp()
        and completion.ends_at > statement_timestamp() - interval '504 hours'
    );
$$;

revoke execute on function public.deactivate_inactive_volunteers() from public, anon, authenticated;

select cron.schedule(
  'deactivate-inactive-volunteers',
  '*/15 * * * *',
  'select public.deactivate_inactive_volunteers();'
);

select public.deactivate_inactive_volunteers();
