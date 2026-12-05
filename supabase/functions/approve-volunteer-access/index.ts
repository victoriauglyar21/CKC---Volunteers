import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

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

  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return json({ error: "Sign in to approve requests." }, 401);

  const payload = await request.json().catch(() => null);
  const id = payload?.id;
  if (typeof id !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) {
    return json({ error: "Invalid access request." }, 400);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const apiKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("VOLUNTEER_REQUEST_FROM");
  const appUrl = Deno.env.get("VOLUNTEER_APP_URL");
  if (!supabaseUrl || !anonKey || !serviceKey || !apiKey || !from || !appUrl) {
    console.error("Volunteer approval email is missing configuration.");
    return json({ error: "Approvals are temporarily unavailable." }, 503);
  }

  const organizer = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false },
    global: { headers: { Authorization: authorization } },
  });
  const { error: approvalError } = await organizer.rpc("review_volunteer_signup", {
    p_id: id,
    p_decision: "approved",
  });
  if (approvalError?.code === "42501") return json({ error: "Only the organizer can approve access requests." }, 403);
  if (approvalError) {
    console.error("Could not approve volunteer access request", approvalError.code);
    return json({ error: "Could not approve the request. Please try again." }, 503);
  }

  const { data: approved, error: lookupError } = await organizer
    .from("volunteer_signup_requests")
    .select("email, approval_email_pending")
    .eq("id", id)
    .eq("decision", "approved")
    .maybeSingle();
  if (lookupError) {
    console.error("Could not look up approved volunteer request", lookupError.code);
    return json({ error: "Could not check the approval email status. Please refresh and try again." }, 503);
  }
  if (!approved) return json({ error: "This request is no longer available for approval." }, 409);
  if (!approved.approval_email_pending) return json({ ok: true });

  const signupUrl = new URL("/create-account", appUrl).toString();
  const delivery = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `volunteer-approval/${id}`,
    },
    body: JSON.stringify({
      from,
      to: [approved.email],
      subject: "You're approved to join the Colorado Kitty Coalition volunteer app",
      text: `Your access request has been approved.\n\nCreate your account at ${signupUrl}\n\nUse ${approved.email} and choose a password. Then open the confirmation email to verify your address and sign in.`,
    }),
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  if (!delivery?.ok) {
    console.error("Volunteer approval email was not accepted", delivery?.status ?? "network error");
    return json({ error: "Access was approved, but the email couldn't be sent. Select Retry email to try again." }, 503);
  }

  const service = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  const { error: updateError } = await service.from("volunteer_signup_requests")
    .update({ approval_email_pending: false })
    .eq("id", id);
  if (updateError) {
    console.error("Could not record the volunteer approval email", updateError.code);
    return json({ error: "The email was accepted, but its status couldn't be saved. Please retry." }, 503);
  }
  return json({ ok: true });
});
