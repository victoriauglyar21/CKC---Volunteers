import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

type PendingEmail = { id: string; email: string; reason: string | null };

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
  const { data, error } = await supabase.rpc("claim_volunteer_inactivity_emails");
  if (error) {
    console.error("Could not claim volunteer inactivity emails", error.code);
    return Response.json({ error: "Could not load pending emails." }, { status: 503 });
  }

  let sent = 0;
  let failed = 0;
  for (const notice of (data ?? []) as PendingEmail[]) {
    const delivery = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `volunteer-inactivity/${notice.id}`,
      },
      body: JSON.stringify({
        from,
        to: [notice.email],
        subject: "Your Colorado Kitty Coalition volunteer account is inactive",
        text: [
          "Your Colorado Kitty Coalition volunteer account has been marked inactive.",
          ...(notice.reason ? [`Reason: ${notice.reason}`] : []),
          "To become an active volunteer again, please contact Victoria at 970-485-5211.",
          "Thank you for volunteering with Colorado Kitty Coalition.",
        ].join("\n\n"),
      }),
      signal: AbortSignal.timeout(8000),
    }).catch(() => null);

    if (!delivery?.ok) {
      console.error("Volunteer inactivity email was not accepted", delivery?.status ?? "network error");
      failed++;
      continue;
    }

    const { error: updateError } = await supabase
      .from("volunteer_inactivity_emails")
      .update({ sent_at: new Date().toISOString() })
      .eq("id", notice.id);
    if (updateError) {
      console.error("Could not record volunteer inactivity email", updateError.code);
      failed++;
      continue;
    }
    sent++;
  }

  return Response.json({ sent, failed }, { status: failed ? 503 : 200 });
});
