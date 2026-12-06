import { useCallback, useEffect, useState } from "react";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { RefreshCw } from "lucide-react";
import { supabase } from "../supabaseClient";

type SignupRequest = { id: string; email: string; requested_at: string; approval_email_pending: boolean };
type SignupDecision = "approved" | "declined";

export default function VolunteerSignupRequests({ onReviewed }: { onReviewed: () => void }) {
  const [requests, setRequests] = useState<SignupRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [statusMessage, setStatusMessage] = useState("");

  const loadRequests = useCallback(async () => {
    setLoading(true);
    setErrorMessage("");
    const { data, error } = await supabase
      .from("volunteer_signup_requests")
      .select("id, email, requested_at, approval_email_pending")
      .or("decision.is.null,approval_email_pending.eq.true")
      .order("requested_at")
      .order("id")
      .limit(50);
    if (error) {
      setErrorMessage("Unable to load access requests. Try refreshing the list.");
    } else {
      setRequests(data);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  const reviewRequest = async (request: SignupRequest, decision: SignupDecision) => {
    setReviewing(request.id);
    setErrorMessage("");
    setStatusMessage("");
    try {
      if (decision === "approved") {
        const { error } = await supabase.functions.invoke("approve-volunteer-access", {
          body: { id: request.id },
        });
        onReviewed();
        await loadRequests();
        if (error) {
          const response = error instanceof FunctionsHttpError
            ? await error.context.json().catch(() => null)
            : null;
          setErrorMessage(typeof response?.error === "string"
            ? response.error
            : "Could not confirm the approval email. Please try again.");
          return;
        }
        setStatusMessage(`Approved and sent the account setup link to ${request.email}.`);
        return;
      }

      const { data, error } = await supabase.rpc("review_volunteer_signup", {
        p_id: request.id,
        p_decision: decision,
      });
      if (error) {
        setErrorMessage("Unable to update this request. Please try again.");
        return;
      }
      onReviewed();
      setRequests((current) => current.filter(({ id }) => id !== request.id));
      setStatusMessage(!data
        ? "This request has already been reviewed."
        : `${request.email} was declined.`);
      await loadRequests();
    } finally {
      setReviewing(null);
    }
  };

  return (
    <section className="volunteer-recurring" aria-labelledby="volunteer-signup-requests-title">
      <div className="volunteer-recurring-header volunteer-signup-header">
        <h4 className="account-section-title" id="volunteer-signup-requests-title">Access requests</h4>
        <button
          className="account-button volunteer-signup-refresh"
          type="button"
          disabled={loading || reviewing !== null}
          onClick={() => void loadRequests()}
          aria-label="Refresh access requests"
          title="Refresh access requests"
        >
          <RefreshCw size={16} className={loading ? "refresh-spinning" : undefined} aria-hidden="true" />
        </button>
      </div>
      {loading ? <p className="volunteer-meta" role="status">Loading access requests…</p> : null}
      {errorMessage ? <p className="error-banner" role="alert">{errorMessage}</p> : null}
      {statusMessage ? <p className="volunteer-meta" role="status">{statusMessage}</p> : null}
      {!loading && !errorMessage && requests.length === 0 ? (
        <p className="volunteer-meta">No pending access requests.</p>
      ) : null}
      {requests.map((request) => (
        <div className="volunteer-lead-status-card" key={request.id}>
          <div>
            <p className="volunteer-name" style={{ overflowWrap: "anywhere" }}>{request.email}</p>
            <p className="volunteer-meta">
              {request.approval_email_pending ? "Approved · Email pending" : new Date(request.requested_at).toLocaleDateString()}
            </p>
          </div>
          <div className="recurring-title-actions">
            <button
              className="account-button"
              type="button"
              aria-label={`${request.approval_email_pending ? "Retry approval email for" : "Approve"} ${request.email}`}
              disabled={loading || reviewing !== null}
              onClick={() => void reviewRequest(request, "approved")}
            >
              {request.approval_email_pending ? "Retry email" : "Approve"}
            </button>
            {!request.approval_email_pending ? (
              <button
                className="nav-button"
                type="button"
                aria-label={`Decline ${request.email}`}
                disabled={loading || reviewing !== null}
                onClick={() => void reviewRequest(request, "declined")}
              >
                Decline
              </button>
            ) : null}
          </div>
        </div>
      ))}
    </section>
  );
}
