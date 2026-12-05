import { Suspense, lazy, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import "./App.css";
import type { Session, AuthChangeEvent } from "@supabase/supabase-js";
import type { ProfileRecord } from "./authedApp/types";
import { signOutSafely, supabase } from "./supabaseClient";

const Auth = lazy(() => import("./Auth"));
const AuthedApp = lazy(() => import("./AuthedApp"));
const ProfileOnboarding = lazy(() => import("./ProfileOnboarding"));
const NewUI = lazy(() => import("./NewUI"));

type ThemeMode = "light" | "dark";
type VolunteerAccess = {
  userId: string;
  status: "active" | "inactive" | "no-profile" | "unavailable";
};

const THEME_STORAGE_KEY = "ui-theme";

function readStoredJson<T>(storageKey: string) {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function readStoredSupabaseSession() {
  if (typeof window === "undefined") return null;
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (!key || !key.startsWith("sb-") || !key.includes("-auth-token")) continue;
    const stored = readStoredJson<Session | { currentSession?: Session | null }>(key);
    const session =
      stored && "currentSession" in stored ? stored.currentSession : (stored as Session | null);
    if (session?.access_token && session.user?.id) {
      return session;
    }
  }
  return null;
}

function getInitialTheme(): ThemeMode {
  if (typeof window === "undefined") return "light";
  const savedTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
  if (savedTheme === "light" || savedTheme === "dark") return savedTheme;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function isProfileComplete(profile: ProfileRecord) {
  const hasText = (value: string | null) => Boolean(value && value.trim());

  if (
    profile.role !== "Regular Volunteer" &&
    profile.role !== "Lead" &&
    profile.role !== "Admin"
  )
    return false;
  if (!hasText(profile.full_name)) return false;
  if (!hasText(profile.preferred_name)) return false;
  if (!hasText(profile.phone)) return false;
  if (!profile.joined_at) return false;
  return true;
}

function isNewUiEnabled() {
  if (typeof window === "undefined") {
    return import.meta.env.VITE_ENABLE_NEW_UI === "true";
  }

  const envEnabled = import.meta.env.VITE_ENABLE_NEW_UI === "true";
  const searchParams = new URLSearchParams(window.location.search);
  const queryEnabled =
    searchParams.get("new_ui") === "1" || searchParams.get("new_ui") === "true";
  const storageEnabled = window.localStorage.getItem("feature:new-ui") === "1";
  return envEnabled || queryEnabled || storageEnabled;
}

function canAccessNewUi(role: ProfileRecord["role"] | null | undefined) {
  if (import.meta.env.VITE_ENABLE_NEW_UI_FOR_ALL_USERS === "true") {
    return true;
  }
  return role === "Admin";
}

function LogoLoadingScreen({ visible }: { visible: boolean }) {
  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        background: "var(--app-page-bg)",
        opacity: visible ? 1 : 0,
        transform: visible ? "scale(1)" : "scale(1.015)",
        transition: "opacity 280ms ease, transform 280ms ease",
        pointerEvents: visible ? "auto" : "none",
        zIndex: 999,
      }}
      aria-live="polite"
      aria-busy="true"
    >
      <img
        src="/favicon.png"
        alt="CKC logo"
        style={{
          width: "clamp(160px, 28vw, 260px)",
          height: "auto",
          display: "block",
          opacity: visible ? 1 : 0.92,
          transform: visible ? "translateY(0)" : "translateY(4px)",
          transition: "opacity 240ms ease, transform 240ms ease",
        }}
      />
    </div>
  );
}

function InactiveVolunteerNotice() {
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  return (
    <main className="auth-shell">
      <div
        ref={dialogRef}
        className="auth-card"
        role="alertdialog"
        aria-modal="true"
        aria-label="Volunteer account inactive"
        aria-describedby="inactive-volunteer-message"
        tabIndex={-1}
      >
        <p id="inactive-volunteer-message">
          Our records indicate you have not volunteered in 3 weeks or more, to become an active
          volunteer again please contact Victoria at 970-485-5211.
        </p>
      </div>
    </main>
  );
}

function hasAuthType(targetType: string) {
  if (typeof window === "undefined") return false;
  const searchParams = new URLSearchParams(window.location.search);
  const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  return searchParams.get("type") === targetType || hashParams.get("type") === targetType;
}

function replaceRoute(path: string) {
  if (typeof window === "undefined") return;
  if (window.location.pathname !== path || window.location.search || window.location.hash) {
    window.history.replaceState({}, "", path);
  }
}

function MainApp() {
  const [initialSession] = useState(() => readStoredSupabaseSession());
  const [session, setSession] = useState<Session | null>(initialSession);
  const [loading, setLoading] = useState(!initialSession);
  const [passwordRecovery, setPasswordRecovery] = useState(false);
  const [profileLoading, setProfileLoading] = useState(false);
  const [checkedProfileUserId, setCheckedProfileUserId] = useState<string | null>(null);
  const [profile, setProfile] = useState<ProfileRecord | null>(null);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);
  const [profileMissing, setProfileMissing] = useState(false);
  const [volunteerAccess, setVolunteerAccess] = useState<VolunteerAccess | null>(null);
  const [volunteerAccessRetry, setVolunteerAccessRetry] = useState(0);
  const [startupOverlayMounted, setStartupOverlayMounted] = useState(true);
  const [startupOverlayVisible, setStartupOverlayVisible] = useState(true);
  const startupOverlayStartedAtRef = useRef(Date.now());
  const routePath = typeof window !== "undefined" ? window.location.pathname : "/";
  const isSignupRoute = routePath === "/signup";
  const isCreateAccountRoute = routePath === "/create-account";
  const isCompleteProfileRoute = routePath === "/complete-profile";
  const useNewUi = isNewUiEnabled();
  const userId = session?.user.id;
  const profileChecked = Boolean(userId && checkedProfileUserId === userId);
  const hasUsableProfile = Boolean(profile && profile.id === userId);
  const volunteerStatus = volunteerAccess?.userId === userId ? volunteerAccess?.status : undefined;
  const isInactive = volunteerStatus === "inactive";
  const canOpenApp = volunteerStatus === "active";
  const canOpenOnboarding = canOpenApp || (volunteerStatus === "no-profile" && !hasUsableProfile);
  const accessCheckFailed = volunteerStatus === "unavailable" ||
    (volunteerStatus === "no-profile" && hasUsableProfile);
  const isVerifiedAdmin = canOpenApp && profile?.role === "Admin";

  const handleSignedIn = useCallback((nextSession: Session) => {
    setSession(nextSession);
  }, []);

  const goToCompleteProfile = useCallback(() => {
    if (typeof window === "undefined") return;
    if (window.location.pathname !== "/complete-profile") {
      window.history.replaceState({}, "", "/complete-profile");
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    const signupConfirmation = hasAuthType("signup");
    let signupConfirmationPending = signupConfirmation;

    const isResetRoute =
      typeof window !== "undefined" && window.location.pathname === "/reset-password";

    if (hasAuthType("recovery") || isResetRoute) {
      setPasswordRecovery(true);
    }

    if (signupConfirmation) {
      replaceRoute("/signin");
    }

    supabase.auth.getSession().then(async ({ data }) => {
      if (!mounted) return;

      if (signupConfirmationPending && data.session) {
        signupConfirmationPending = false;
        await signOutSafely();
        if (!mounted) return;
        setSession(null);
      } else {
        signupConfirmationPending = false;
        setSession(data.session ?? null);
      }
      setLoading(false);
    });

    const { data: sub } = supabase.auth.onAuthStateChange(
      (event: AuthChangeEvent, newSession) => {
        // Avoid clearing the UI on transient auth refresh/visibility changes.
        if (event === "PASSWORD_RECOVERY") {
          setPasswordRecovery(true);
        }
        if (event === "SIGNED_IN" && signupConfirmationPending) {
          signupConfirmationPending = false;
          void signOutSafely();
          setSession(null);
          setLoading(false);
          return;
        }
        if (event === "SIGNED_OUT") {
          setSession(null);
        } else if (newSession) {
          setSession(newSession);
        }
        setLoading(false);
      },
    );

    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    let mounted = true;

    const fetchProfile = async () => {
      if (!userId) {
        setProfile(null);
        setNeedsOnboarding(false);
        setProfileMissing(false);
        setCheckedProfileUserId(null);
        setProfileLoading(false);
        return;
      }
      setProfileLoading(true);
      const { data, error } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", userId)
        .maybeSingle();

      if (!mounted) return;

      if (error) {
        setProfile(null);
        setNeedsOnboarding(false);
        setProfileMissing(true);
        setCheckedProfileUserId(userId);
        setProfileLoading(false);
        return;
      }

      if (!data) {
        setProfile(null);
        setNeedsOnboarding(true);
        setProfileMissing(false);
        setCheckedProfileUserId(userId);
        setProfileLoading(false);
        goToCompleteProfile();
        return;
      }

      const fetchedProfile = data as ProfileRecord;
      const profileComplete = isProfileComplete(fetchedProfile);
      setProfile(fetchedProfile);
      setNeedsOnboarding(!profileComplete);
      setProfileMissing(false);
      setCheckedProfileUserId(userId);

      setProfileLoading(false);
      if (!profileComplete && !fetchedProfile.volunteer_inactive_at) {
        goToCompleteProfile();
        return;
      }
      if (isSignupRoute || isCreateAccountRoute || isCompleteProfileRoute) {
        window.history.replaceState({}, "", "/");
      }
    };

    fetchProfile();

    return () => {
      mounted = false;
    };
  }, [goToCompleteProfile, isCompleteProfileRoute, isCreateAccountRoute, isSignupRoute, session, userId]);

  useEffect(() => {
    if (!userId || isVerifiedAdmin) return;
    const controller = new AbortController();
    let refreshing = false;

    const setUnavailable = () => {
      setVolunteerAccess((current) =>
        current?.userId === userId && current.status === "inactive"
          ? current
          : { userId, status: "unavailable" },
      );
    };
    const refreshVolunteerActivity = async () => {
      if (refreshing || controller.signal.aborted) return;
      refreshing = true;
      let timedOut = false;
      const request = new AbortController();
      const abortRequest = () => request.abort();
      controller.signal.addEventListener("abort", abortRequest, { once: true });
      const timeout = window.setTimeout(() => {
        timedOut = true;
        request.abort();
      }, 8000);
      try {
        const { data, error } = await supabase
          .from("profiles")
          .select("volunteer_inactive_at")
          .eq("id", userId)
          .abortSignal(request.signal)
          .maybeSingle();
        if (controller.signal.aborted) return;
        if (timedOut || error || (data && data.volunteer_inactive_at === undefined)) {
          setUnavailable();
          return;
        }
        const status = data ? (data.volunteer_inactive_at ? "inactive" : "active") : "no-profile";
        setVolunteerAccess((current) =>
          current?.userId === userId &&
            (current.status === status || (current.status === "inactive" && !data))
            ? current
            : { userId, status },
        );
        if (data) {
          setProfile((current) =>
            current?.id === userId && current.volunteer_inactive_at !== data.volunteer_inactive_at
              ? { ...current, volunteer_inactive_at: data.volunteer_inactive_at }
              : current,
          );
        }
      } catch {
        if (!controller.signal.aborted) setUnavailable();
      } finally {
        window.clearTimeout(timeout);
        controller.signal.removeEventListener("abort", abortRequest);
        refreshing = false;
      }
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState !== "hidden") void refreshVolunteerActivity();
    };

    void refreshVolunteerActivity();
    const intervalId = window.setInterval(refreshWhenVisible, 10_000);
    window.addEventListener("focus", refreshWhenVisible);
    window.addEventListener("online", refreshWhenVisible);
    window.addEventListener("pageshow", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      controller.abort();
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshWhenVisible);
      window.removeEventListener("online", refreshWhenVisible);
      window.removeEventListener("pageshow", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [isVerifiedAdmin, userId, volunteerAccessRetry]);

  const showStartupLogo =
    loading ||
    (!!session && (!volunteerStatus ||
      (!passwordRecovery && (!profileChecked || (profileLoading && !hasUsableProfile)))));

  useEffect(() => {
    if (showStartupLogo) {
      startupOverlayStartedAtRef.current = Date.now();
      setStartupOverlayMounted(true);
      const frameId = window.requestAnimationFrame(() => {
        setStartupOverlayVisible(true);
      });
      return () => {
        window.cancelAnimationFrame(frameId);
      };
    }

    const minimumVisibleMs = 260;
    const fadeDurationMs = 280;
    const elapsed = Date.now() - startupOverlayStartedAtRef.current;
    const delayBeforeFade = Math.max(0, minimumVisibleMs - elapsed);
    const fadeTimer = window.setTimeout(() => {
      setStartupOverlayVisible(false);
    }, delayBeforeFade);
    const unmountTimer = window.setTimeout(() => {
      setStartupOverlayMounted(false);
    }, delayBeforeFade + fadeDurationMs);

    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(unmountTimer);
    };
  }, [showStartupLogo]);

  if (session && isInactive) {
    return <InactiveVolunteerNotice />;
  }

  let content: ReactNode = null;

  if (!loading && passwordRecovery && (!session || canOpenOnboarding)) {
    content = (
      <Auth
        resetOnly
        onResetDone={() => {
          setPasswordRecovery(false);
        }}
      />
    );
  }

  if (!loading && !passwordRecovery && !session) {
    content = (
      <Auth
        defaultMode={isCreateAccountRoute ? "signup" : isSignupRoute ? "request" : "signin"}
        onSignedIn={handleSignedIn}
      />
    );
  }

  if (!loading && !passwordRecovery && session && profileChecked && profileMissing && !profileLoading) {
    content = <div style={{ padding: 16 }}>Oops Profile Not Found</div>;
  }

  if (!loading && session && accessCheckFailed && !content) {
    content = (
      <main className="auth-shell">
        <div className="auth-card" role="alert">
          <p>Unable to verify your volunteer status.</p>
          <button className="auth-submit" type="button" onClick={() => {
            setVolunteerAccess(null);
            setVolunteerAccessRetry((attempt) => attempt + 1);
          }}>
            Try again
          </button>
        </div>
      </main>
    );
  }

  if (!loading && !passwordRecovery && session && profileChecked && !profileMissing &&
      needsOnboarding && canOpenOnboarding && !content) {
    content = (
      <ProfileOnboarding
        userId={session.user.id}
        initialProfile={profile}
        onCancel={async () => {
          await signOutSafely("local");
          replaceRoute("/signin");
          setSession(null);
        }}
        onComplete={(updated) => {
          setProfile(updated);
          setNeedsOnboarding(false);
          setVolunteerAccessRetry((attempt) => attempt + 1);
          if (typeof window !== "undefined" && window.location.pathname === "/complete-profile") {
            window.history.replaceState({}, "", "/");
          }
        }}
      />
    );
  }

  if (
    !loading &&
    !passwordRecovery &&
    session &&
    profileChecked &&
    canOpenApp &&
    !profileMissing &&
    hasUsableProfile &&
    !needsOnboarding &&
    !content
  ) {
    content = useNewUi && canAccessNewUi(profile?.role)
      ? <NewUI session={session} profile={profile} />
      : <AuthedApp session={session} profile={profile} />;
  }

  return (
    <>
      <div
        style={{
          minHeight: "100vh",
          opacity: showStartupLogo ? 0 : 1,
          transition: "opacity 240ms ease",
        }}
      >
        {content}
      </div>
      {startupOverlayMounted ? <LogoLoadingScreen visible={startupOverlayVisible} /> : null}
    </>
  );
}

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialTheme());

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.classList.toggle("dark", theme === "dark");
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  }, [theme]);

  return (
    <Suspense fallback={<LogoLoadingScreen visible={true} />}>
      <MainApp />
    </Suspense>
  );
}
