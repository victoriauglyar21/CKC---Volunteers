import { useState, type FormEvent, type ChangeEvent } from "react";
import { signOutSafely, supabase } from "./supabaseClient";
import { FunctionsHttpError, type AuthError, type Session } from "@supabase/supabase-js";

type AuthProps = {
  resetOnly?: boolean;
  onResetDone?: () => void;
  onSignedIn?: (session: Session) => void;
  defaultMode?: "signin" | "signup";
};

type AuthMode = "signin" | "request" | "signup";

function mapSignupError(error: AuthError) {
  const message = error.message.toLowerCase();

  if (
    message.includes("rate limit") ||
    message.includes("over_email_send_rate_limit") ||
    message.includes("too many requests")
  ) {
    return "Too many signup attempts right now. Please wait a few minutes and try again.";
  }

  if (message.includes("already registered") || message.includes("user already registered")) {
    return "That email is already registered. Try signing in instead.";
  }

  if (message.includes("invalid email")) {
    return "Please enter a valid email address.";
  }

  if (message.includes("password")) {
    return "Password requirements were not met. Please use a stronger password and try again.";
  }

  return error.message;
}

export default function Auth({
  resetOnly = false,
  onResetDone,
  onSignedIn,
  defaultMode = "signin",
}: AuthProps) {
  const [mode, setMode] = useState<AuthMode>(defaultMode === "signup" ? "request" : "signin");
  const isSignup = mode === "signup";
  const isRequest = mode === "request";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [signupConfirmPassword, setSignupConfirmPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [msg, setMsg] = useState("");
  const [resetting, setResetting] = useState(false);
  const [updatingPassword, setUpdatingPassword] = useState(false);
  const [submittingSignup, setSubmittingSignup] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showSignupConfirm, setShowSignupConfirm] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const siteUrl =
    (import.meta.env.VITE_SITE_URL as string | undefined) ??
    (typeof window !== "undefined" ? window.location.origin : "");
  const normalizedSiteUrl = siteUrl.replace(/\/+$/, "");

  const changeMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setMsg("");
    setPassword("");
    setSignupConfirmPassword("");
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setMsg("");

    if (resetOnly) {
      const nextPassword = newPassword;
      const confirmNext = confirmPassword;
      if (!nextPassword || !confirmNext) {
        return setMsg("Enter and confirm your new password.");
      }
      if (nextPassword !== confirmNext) {
        return setMsg("Passwords do not match. Try again.");
      }
      setUpdatingPassword(true);
      try {
        const { error } = await supabase.auth.updateUser({ password: nextPassword });
        if (error) return setMsg(error.message);
        setMsg("Password updated. You can sign in with your new password.");
        setNewPassword("");
        setConfirmPassword("");
        try {
          window.history.replaceState({}, "", window.location.pathname);
        } catch {
          // ignore history failures
        }
        onResetDone?.();
        return;
      } finally {
        setUpdatingPassword(false);
      }
    }

    if (isRequest) {
      setSubmittingSignup(true);
      try {
        const { error } = await supabase.functions.invoke("request-volunteer-access", {
          body: { email: email.trim() },
        });
        if (error) {
          const response = error instanceof FunctionsHttpError
            ? await error.context.json().catch(() => null)
            : null;
          return setMsg(typeof response?.error === "string"
            ? response.error
            : "Unable to submit your request. Please try again.");
        }
        return setMsg("Your request has been received. Once your organizer approves your email, return here and select ‘Already approved? Create account’.");
      } finally {
        setSubmittingSignup(false);
      }
    }

    if (isSignup) {
      if (!password || !signupConfirmPassword) {
        return setMsg("Enter and confirm your password.");
      }
      if (password !== signupConfirmPassword) {
        return setMsg("Passwords do not match. Try again.");
      }
      setSubmittingSignup(true);
      try {
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: {
            emailRedirectTo: `${normalizedSiteUrl}/signin`,
          },
        });
        if (error) return setMsg(mapSignupError(error));
        if (data.session) {
          await signOutSafely();
        }
        changeMode("signin");
        if (typeof window !== "undefined" && window.location.pathname !== "/signin") {
          window.history.replaceState({}, "", "/signin");
        }
        return setMsg(
          "Check your inbox or spam folder for the confirmation link, then sign in.",
        );
      } finally {
        setSubmittingSignup(false);
      }
    }

    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) return setMsg(error.message);

    if (!data.session) return setMsg("Signed in, but no session returned.");
    onSignedIn?.(data.session);
    return setMsg("Signed in!");
  };

  const handleForgotPassword = async () => {
    setMsg("");
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      return setMsg("Enter your email above and then click “Forgot your password?”");
    }
    setResetting(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(trimmedEmail, {
        redirectTo: `${normalizedSiteUrl}/reset-password`,
      });
      if (error) return setMsg(error.message);
      return setMsg("Password reset email sent. Check your inbox (and spam).");
    } finally {
      setResetting(false);
    }
  };

  if (resetOnly) {
    return (
      <div className="auth-shell auth-shell--signin">
        <div className="auth-card">
          <div className="auth-header">
            <p className="auth-eyebrow">Reset password</p>
            <h2 className="auth-title">Create a new password</h2>
            <p className="auth-subtitle">
              Enter a new password for your account.
            </p>
          </div>

          <form className="auth-form" onSubmit={handleSubmit}>
            <label className="auth-field">
              <span className="auth-label">New password</span>
              <div className="auth-input-wrap">
                <input
                  className="auth-input"
                  type={showNewPassword ? "text" : "password"}
                  placeholder="••••••••"
                  value={newPassword}
                  onChange={(e: ChangeEvent<HTMLInputElement>) =>
                    setNewPassword(e.target.value)
                  }
                  required
                />
                <button
                  className="auth-password-toggle"
                  type="button"
                  onClick={() => setShowNewPassword((prev) => !prev)}
                >
                  {showNewPassword ? "Hide" : "Show"}
                </button>
              </div>
            </label>

            <label className="auth-field">
              <span className="auth-label">Confirm password</span>
              <div className="auth-input-wrap">
                <input
                  className="auth-input"
                  type={showResetConfirm ? "text" : "password"}
                  placeholder="••••••••"
                  value={confirmPassword}
                  onChange={(e: ChangeEvent<HTMLInputElement>) =>
                    setConfirmPassword(e.target.value)
                  }
                  required
                />
                <button
                  className="auth-password-toggle"
                  type="button"
                  onClick={() => setShowResetConfirm((prev) => !prev)}
                >
                  {showResetConfirm ? "Hide" : "Show"}
                </button>
              </div>
            </label>

            <button className="auth-submit" type="submit" disabled={updatingPassword}>
              {updatingPassword ? "Updating…" : "Update password"}
            </button>
          </form>

          {msg ? <p className="auth-message">{msg}</p> : null}
        </div>
      </div>
    );
  }

  return (
    <div className={`auth-shell ${mode === "signin" ? "auth-shell--signin" : "auth-shell--signup"}`}>
      <div className="auth-card">
        <div className="auth-header">
          <h2 className="auth-title">{isRequest ? "Request access" : isSignup ? "Create account" : "Sign in"}</h2>
          <p className="auth-subtitle">
            {isRequest ? "Your organizer needs to approve your email before you can join."
              : isSignup ? "Use the email your organizer approved."
              : "Sign in to manage your shifts."}
          </p>
        </div>

        {mode === "signin" ? (
          <div className="auth-actions">
            <button className="auth-switch" type="button" onClick={() => changeMode("request")}>
              New volunteer? Request access
            </button>
          </div>
        ) : null}

        <form className="auth-form" onSubmit={handleSubmit}>
          <label className="auth-field">
            <span className="auth-label">Email</span>
            <input
              className="auth-input"
              type="email"
              autoComplete="email"
              maxLength={254}
              placeholder="you@example.com"
              value={email}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setEmail(e.target.value)}
              required
            />
          </label>

          {!isRequest ? (
            <label className="auth-field">
              <span className="auth-label">Password</span>
              <div className="auth-input-wrap">
                <input
                  className="auth-input"
                  type={showPassword ? "text" : "password"}
                  autoComplete={isSignup ? "new-password" : "current-password"}
                  placeholder="••••••••"
                  value={password}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => setPassword(e.target.value)}
                  required
                />
                <button
                  className="auth-password-toggle"
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                >
                  {showPassword ? "Hide" : "Show"}
                </button>
              </div>
            </label>
          ) : null}

          {isSignup ? (
            <label className="auth-field">
              <span className="auth-label">Confirm password</span>
              <div className="auth-input-wrap">
                <input
                  className="auth-input"
                  type={showSignupConfirm ? "text" : "password"}
                  autoComplete="new-password"
                  placeholder="••••••••"
                  value={signupConfirmPassword}
                  onChange={(e: ChangeEvent<HTMLInputElement>) =>
                    setSignupConfirmPassword(e.target.value)
                  }
                  required
                />
                <button
                  className="auth-password-toggle"
                  type="button"
                  onClick={() => setShowSignupConfirm((prev) => !prev)}
                >
                  {showSignupConfirm ? "Hide" : "Show"}
                </button>
              </div>
            </label>
          ) : null}

          <button
            className="auth-submit"
            type="submit"
            disabled={submittingSignup || (isSignup && password !== signupConfirmPassword)}
          >
            {submittingSignup ? "Submitting…" : isRequest ? "Send request" : isSignup ? "Create account" : "Sign in"}
          </button>
        </form>

        <div className="auth-actions">
          {mode === "signin" ? (
            <button
              className="auth-switch"
              type="button"
              onClick={handleForgotPassword}
              disabled={resetting}
            >
              {resetting ? "Sending reset email…" : "Forgot your password?"}
            </button>
          ) : null}

          {isRequest ? (
            <button className="auth-switch" type="button" disabled={submittingSignup} onClick={() => changeMode("signup")}>
              Already approved? Create account
            </button>
          ) : isSignup ? (
            <button className="auth-switch" type="button" disabled={submittingSignup} onClick={() => changeMode("request")}>
              Request access
            </button>
          ) : null}
          {mode !== "signin" ? (
            <button className="auth-switch" type="button" disabled={submittingSignup} onClick={() => changeMode("signin")}>
              Back to sign in
            </button>
          ) : null}
        </div>

        {msg ? <p className="auth-message" role="status">{msg}</p> : null}
      </div>
    </div>
  );
}
