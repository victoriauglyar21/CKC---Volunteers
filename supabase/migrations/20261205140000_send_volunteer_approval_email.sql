alter table public.volunteer_signup_requests
  add column approval_email_pending boolean not null default false;

grant update (approval_email_pending) on public.volunteer_signup_requests to service_role;

create or replace function public.review_volunteer_signup(p_id uuid, p_decision text)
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
  set decision = p_decision,
      decided_at = now(),
      decided_by = auth.uid(),
      approval_email_pending = p_decision = 'approved'
  where id = p_id and decision is null;
  return found;
end;
$$;
