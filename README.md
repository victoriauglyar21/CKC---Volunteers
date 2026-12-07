# React + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Babel](https://babeljs.io/) (or [oxc](https://oxc.rs) when used in [rolldown-vite](https://vite.dev/guide/rolldown)) for Fast Refresh
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/) for Fast Refresh

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.
# CKC---Volunteers

## Volunteer signup approval

Apply the signup approval migrations to the hosted database. In **Authentication → Auth Hooks**, enable **Before User Created** with the Postgres function `public.require_volunteer_signup_approval`. Keep **Allow new users to sign up** and **Confirm Email** enabled for the email provider, and verify that the app's `/signin` URL is an allowed auth redirect. Enable the hook before publishing the updated frontend so the approval check runs for direct Auth API requests too. [Supabase Auth Hooks](https://supabase.com/docs/guides/auth/auth-hooks) · [Authentication settings](https://supabase.com/docs/guides/auth/general-configuration)

Set `RESEND_API_KEY`, `VOLUNTEER_REQUEST_FROM` (an address on a verified Resend sending domain), and `VOLUNTEER_APP_URL` (the existing app URL) in Supabase Edge Function secrets. Deploy `request-volunteer-access` and `approve-volunteer-access` using `supabase functions deploy <function-name> --no-verify-jwt`. The approval function authorizes the organizer through the database before sending email. [Resend sending domains](https://resend.com/docs/dashboard/domains/introduction)

Visitors select **New volunteer? Request access** above the sign-in form at the existing app link. Each new request emails `volunteer@coloradokittyco.org` and appears under **All Volunteers → Access requests** for the primary organizer. Approving sends the applicant an email with a link directly to `/create-account`. They use the approved email address, choose a password, and confirm their email. If the approval email fails, the organizer can choose **Retry email** from the request list. Accounts that already exist can continue to sign in.

## Volunteer inactivity emails

The `send-volunteer-inactivity-emails` Edge Function uses the same Resend API key and sender as signup emails. Deploy it with `--no-verify-jwt` so it can authenticate the scheduled job using `VOLUNTEER_INACTIVITY_EMAIL_JOB_SECRET`.

Before applying the notification migration, store that same job secret in Vault as `volunteer_inactivity_email_job_secret` and the deployed function URL as `volunteer_inactivity_email_url`. Work is queued when a volunteer becomes inactive and uses the email on their sign-in account.

## Shift no-show emails

Apply `20261207120000_mark_shift_no_shows.sql` and redeploy `send-volunteer-inactivity-emails` before publishing the updated app. No-show emails use the same scheduled job, Vault configuration, and Resend sender. The call-out log saves immediately and the scheduled job sends the email to the volunteer's sign-in address.
