import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

type PendingEmail = { id: string; email: string; reason: string | null };
type PendingNoShowEmail = {
  id: string;
  email: string;
  shift_starts_at: string;
  shift_ends_at: string | null;
};

const shiftDate = new Intl.DateTimeFormat("en-US", {
  dateStyle: "full",
  timeZone: "America/Denver",
});
const shiftTime = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
  timeZone: "America/Denver",
});

Deno.serve(async (request) => {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed." }, { status: 405 });
  }

  const jobSecret = Deno.env.get("VOLUNTEER_INACTIVITY_EMAIL_JOB_SECRET");
  if (!jobSecret || request.headers.get("Authorization") !== `Bearer ${jobSecret}`) {
    return Response.json({ error: "Unauthorized." }, { status: 401 });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const apiKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("VOLUNTEER_REQUEST_FROM");
  if (!supabaseUrl || !serviceKey || !apiKey || !from) {
    console.error("Volunteer inactivity email is missing configuration.");
    return Response.json({ error: "Email delivery is unavailable." }, { status: 503 });
  }

  const supabase = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  const sendEmail = async (
    table: "volunteer_inactivity_emails" | "shift_no_show_emails",
    notice: { id: string; email: string },
    idempotencyKey: string,
    subject: string,
    text: string,
  ) => {
    const delivery = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        from,
        to: [notice.email],
        subject,
        text,
      }),
      signal: AbortSignal.timeout(8000),
    }).catch(() => null);

    if (!delivery?.ok) {
      console.error("Volunteer email was not accepted", table, delivery?.status ?? "network error");
      return false;
    }

    const { error: updateError } = await supabase
      .from(table)
      .update({ sent_at: new Date().toISOString() })
      .eq("id", notice.id);
    if (updateError) {
      console.error("Could not record volunteer email", table, updateError.code);
      return false;
    }
    return true;
  };

  const [inactivity, noShows] = await Promise.all([
    supabase.rpc("claim_volunteer_inactivity_emails"),
    supabase.rpc("claim_shift_no_show_emails"),
  ]);
  if (inactivity.error) console.error("Could not claim inactivity emails", inactivity.error.code);
  if (noShows.error) console.error("Could not claim no-show emails", noShows.error.code);

  const sendInactivityEmails = async () => {
    let sent = 0;
    for (const notice of (inactivity.data ?? []) as PendingEmail[]) {
      if (await sendEmail(
        "volunteer_inactivity_emails",
        notice,
        `volunteer-inactivity/${notice.id}`,
        "Your Colorado Kitty Coalition volunteer account is inactive",
        [
          "Your Colorado Kitty Coalition volunteer account has been marked inactive.",
          ...(notice.reason ? [`Reason: ${notice.reason}`] : []),
          "To become an active volunteer again, please contact Victoria at 970-485-5211.",
          "Thank you for volunteering with Colorado Kitty Coalition.",
        ].join("\n\n"),
      )) sent++;
    }
    return sent;
  };

  const sendNoShowEmails = async () => {
    let sent = 0;
    for (const notice of (noShows.data ?? []) as PendingNoShowEmail[]) {
      const start = new Date(notice.shift_starts_at);
      const end = notice.shift_ends_at ? new Date(notice.shift_ends_at) : null;
      const time = end ? shiftTime.formatRange(start, end) : shiftTime.format(start);
      if (await sendEmail(
        "shift_no_show_emails",
        notice,
        `shift-no-show/${notice.id}`,
        "Your Colorado Kitty Coalition volunteer shift attendance",
        `You have been marked no call, no show for your volunteer shift on ${shiftDate.format(start)} at ${time}.\n\nPlease reach out to Victoria at 970-485-5211 with any questions.`,
      )) sent++;
    }
    return sent;
  };

  const [inactivitySent, noShowsSent] = await Promise.all([sendInactivityEmails(), sendNoShowEmails()]);
  const sent = inactivitySent + noShowsSent;
  const failed = (inactivity.data?.length ?? 0) + (noShows.data?.length ?? 0) - sent;
  return Response.json({ sent, failed }, { status: failed || inactivity.error || noShows.error ? 503 : 200 });
});
