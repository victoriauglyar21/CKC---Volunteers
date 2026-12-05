import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const recipient = "volunteer@coloradokittyco.org";
const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};

function json(body: object, status = 200) {
  return Response.json(body, { status, headers });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);

  const payload = await request.json().catch(() => null);
  const email = typeof payload?.email === "string" ? payload.email.trim() : "";
  if (!email || email.length > 254) return json({ error: "Enter a valid email address." }, 400);

  const apiKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("VOLUNTEER_REQUEST_FROM");
  const appUrl = Deno.env.get("VOLUNTEER_APP_URL");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!apiKey || !from || !appUrl || !supabaseUrl || !serviceKey) {
    console.error("Volunteer access request email is missing configuration.");
    return json({ error: "Access requests are temporarily unavailable." }, 503);
  }

  const supabase = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  const { data: pending, error } = await supabase.rpc("queue_volunteer_signup_request", { p_email: email });
  if (error?.code === "22023") return json({ error: "Enter a valid email address." }, 400);
  if (error) {
    console.error("Could not save volunteer access request", error.code);
    return json({ error: "Could not submit the request. Please try again." }, 503);
  }
  if (!pending) return json({ ok: true });

  const delivery = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `volunteer-access/${pending.id}`,
    },
    body: JSON.stringify({
      from,
      to: [recipient],
      subject: "Volunteer app access request",
      text: `${pending.email} requested access to the Colorado Kitty Coalition volunteer app.\n\nSign in at ${appUrl} and open All Volunteers → Access requests to review it.`,
    }),
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);

  if (!delivery?.ok) {
    console.error("Volunteer access request email was not accepted", delivery?.status ?? "network error");
    return json({ error: "Your request was saved, but the notification email couldn't be sent. Please try again." }, 503);
  }

  const { error: updateError } = await supabase
    .from("volunteer_signup_requests")
    .update({ notification_sent_at: new Date().toISOString() })
    .eq("id", pending.id);
  if (updateError) console.error("Could not record volunteer request email delivery", updateError.code);
  return json({ ok: true });
});
