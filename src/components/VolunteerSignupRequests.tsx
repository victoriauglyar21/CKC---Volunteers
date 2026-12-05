import { useCallback, useEffect, useState } from "react";
import { supabase } from "../supabaseClient";

type SignupRequest = { id: string; email: string; requested_at: string };
type SignupDecision = "approved" | "declined";

export default function VolunteerSignupRequests() {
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
      .select("id, email, requested_at")
      .is("decision", null)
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
      const { data, error } = await supabase.rpc("review_volunteer_signup", {
        p_id: request.id,
        p_decision: decision,
      });
      if (error) {
        setErrorMessage("Unable to update this request. Please try again.");
        return;
      }
      setRequests((current) => current.filter(({ id }) => id !== request.id));
      setStatusMessage(!data
        ? "This request has already been reviewed."
        : decision === "approved"
          ? `${request.email} was approved. Let them know they can create an account at the same link.`
          : `${request.email} was declined.`);
      await loadRequests();
    } finally {
      setReviewing(null);
    }
  };

  return (
    <section className="volunteer-recurring" aria-labelledby="volunteer-signup-requests-title">
      <div className="volunteer-recurring-header">
        <h4 className="account-section-title" id="volunteer-signup-requests-title">Access requests</h4>
        <button
          className="account-button"
          type="button"
          disabled={loading || reviewing !== null}
          onClick={() => void loadRequests()}
        >
          Refresh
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
            <p className="volunteer-meta">{new Date(request.requested_at).toLocaleDateString()}</p>
          </div>
          <div className="recurring-title-actions">
            <button
              className="account-button"
              type="button"
              aria-label={`Approve ${request.email}`}
              disabled={loading || reviewing !== null}
              onClick={() => void reviewRequest(request, "approved")}
            >
              Approve
            </button>
            <button
              className="nav-button"
              type="button"
              aria-label={`Decline ${request.email}`}
              disabled={loading || reviewing !== null}
              onClick={() => void reviewRequest(request, "declined")}
            >
              Decline
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}
