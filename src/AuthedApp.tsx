import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
} from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Bell, Check, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { signOutSafely, supabase } from "./supabaseClient";
import AppLoader from "./components/AppLoader";
import VolunteerSignupRequests from "./components/VolunteerSignupRequests";
import { assignmentRequest } from "./authedApp/services/assignmentRequest";
import {
  ADMIN_REMOVAL_REASON,
  ADMIN_REMOVAL_REASON_PREFIX,
  APPOINTMENT_COLOR_ADOPTION,
  APPOINTMENT_COLOR_FOSTER,
  APPOINTMENT_COLOR_ORIENTATION,
  APPOINTMENT_COLOR_VAX,
  APPOINTMENT_COLOR_OTHER_DEFAULT,
  dayFormatter,
  monthFormatter,
  monthJumpFormatter,
  NO_SHOW_REASON,
  PRIMARY_ADMIN_EMAIL,
  RECURRING_SHIFT_ADDED_REASON,
  RECURRING_SHIFT_CHANGED_DROP_REASON,
  RECURRING_SHIFT_CONTINUED_REASON,
  RECURRING_SHIFT_DELETED_DROP_REASON,
  SELF_DROP_REASON_PREFIX,
  timeFormatter,
  WEEKDAYS_MONDAY_FIRST,
} from "./authedApp/constants";
import {
  deleteAppointmentById,
  fetchWeekAppointmentsByInstanceIds,
  saveAppointment,
  updateAppointmentChecklist,
} from "./authedApp/services/appointmentService";
import {
  approveNotificationAssignment,
  denyNotificationAssignment,
  fetchAssignmentById,
  fetchNotificationsData,
  fetchPendingNotifications,
  recordAppointmentNotificationEvent,
  recordShiftUpdateNotificationEvent,
} from "./authedApp/services/notificationService";
import {
  isExpectedPushSkip,
  notifyLeadsOnShiftInstance,
  sendAdminPush,
  sendVolunteerPush,
} from "./authedApp/services/pushNotificationService";
import type {
  AppNotificationItem,
  AuthedAppProps,
  AppointmentKind,
  AppointmentNotificationItem,
  PersonalAssignment,
  ProfileRole,
  ProfileRecord,
  RecurringAssignment,
  RecurringAssignmentNotificationItem,
  LeadNeededNotificationItem,
  ShadowFollowUpNotificationItem,
  ShiftCallOutLog,
  ShiftUpdateNotificationItem,
  ShiftAppointment,
  ShiftAssignment,
  ShiftAssignmentDetail,
  ShiftInstance,
  ShiftInstanceRow,
  ShiftTemplate,
  VolunteerHourBaseline,
  VolunteerHoursSummary,
  VolunteerRow,
} from "./authedApp/types";
import {
  addDays,
  addMonths,
  buildOtherAssignmentNote,
  buildShadowShiftAssignmentNote,
  buildVolunteerShadowShiftNote,
  buildMonthCells,
  buildVirtualInstanceId,
  buildWeekCells,
  diffInDays,
  format24HourTime,
  formatByDayLongList,
  formatCompactTemplateTimeRange,
  formatDate,
  formatDateTime,
  formatDateWithWeekday,
  formatPhone,
  formatRepeatPattern,
  formatRepeatPatternFromDays,
  formatResolvedShiftDateTimeRange,
  formatResolvedShiftTimeRange,
  formatTemplateTime,
  formatTimeOnly,
  formatTimeRangeFromInstance,
  formatVolunteerHours,
  getAppointmentKindFromColor,
  getCanonicalShiftTimeRangeForTitle,
  getDateKey,
  getDayCode,
  getMonthKey,
  getNotificationDismissToken,
  getNotificationSortTimestamp,
  getShiftDayStart,
  getShiftPeriodLabel,
  getWeekStart,
  isAdminRemovalReason,
  isAdminRole,
  isLeadAssignmentRole,
  isLeadRole,
  isSelfDropReason,
  normalizeDropReason,
  parseOtherAssignmentNote,
  normalizePhoneLink,
  parseDateOnly,
  rankShiftForDisplay,
  resolveTemplateEndTime,
  resolveTemplateStartTime,
  startOfDay,
  stripShadowShiftAssignmentNote,
  toDateInputValue,
  toIsoForDateAndTime,
  toTimeInputValue,
  urlBase64ToUint8Array,
} from "./authedApp/utils";

const SHIFT_TEMPLATE_CACHE_KEY = "ckc:shift-templates";
const VOLUNTEER_PROFILE_COLUMNS =
  "id, full_name, preferred_name, pronouns, role, joined_at, date_of_birth, phone, emergency_contact_name, emergency_contact_phone, status, internal_notes, interests, training_completed, training_completed_at, notification_pref, created_at";
const SHIFT_INSTANCE_CACHE_PREFIX = "ckc:shift-instances";
const WEEK_ASSIGNMENTS_CACHE_PREFIX = "weekAssignments:";
const RECURRING_ASSIGNMENT_BLACKOUT_DATES = new Set(["2026-07-08", "2026-07-09"]);
const VOLUNTEER_HOURS_AUTOMATIC_START_AT = "2026-07-17T00:00:00-06:00";
const VOLUNTEER_HOURS_HISTORY_START_AT = "1970-01-01T00:00:00Z";
const VOLUNTEER_DROPPED_SHIFTS_TRACKING_START_AT = "2026-07-27T00:00:00-06:00";
const NEW_LEAD_DISPLAY_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const NEW_LEAD_ASSIGNMENT_NOTE = "lead assist";
const NEW_LEAD_MANUAL_DISPLAY_END_DATE = "2026-10-19";
const NEW_LEAD_DISPLAY_NAME_KEYS = new Set([
  "kylee m",
  "kylee mercer",
  "sarah j",
  "sarah john",
  "kristin m",
  "kristin mckay",
  "reyna",
]);
const MIN_WEEK_OFFSET = -52;
const RECENT_CALENDAR_VIEW_STORAGE_PREFIX = "ckc:recent-calendar-view";
const RECENT_CALENDAR_VIEW_MAX_AGE_MS = 6 * 60 * 60 * 1000;

type RecentCalendarView = {
  savedAt: number;
  scrollY: number;
  calendarRangeMode: "week" | "month";
  weekOffset: number;
  monthOffset: number;
};

function formatVolunteerNameWithLastInitial(
  volunteer: { full_name?: string | null; preferred_name?: string | null } | null | undefined,
) {
  const preferredName = volunteer?.preferred_name?.trim();
  const fullName = volunteer?.full_name?.trim();
  if (!fullName) return preferredName || "Volunteer";

  const parts = fullName.split(/\s+/).filter(Boolean);
  const firstName = preferredName || parts[0] || fullName;
  const lastInitial = parts.length > 1 ? parts[parts.length - 1]?.slice(0, 1).toUpperCase() : "";
  return lastInitial ? `${firstName} ${lastInitial}.` : firstName;
}

function normalizeVolunteerNameKey(value: string | null | undefined) {
  return (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/\s+/g, " ");
}

function isMissingShiftCallOutLogsTableError(
  error: { message?: string; code?: string } | string | null | undefined,
) {
  const message = typeof error === "string" ? error : (error?.message ?? "");
  const code = typeof error === "string" ? "" : (error?.code ?? "");
  return (
    code === "PGRST205" ||
    /shift_call_out_logs/i.test(message) ||
    /schema cache/i.test(message)
  );
}

type CachedShiftInstance = {
  id: string;
  title: string;
  start: string;
  end: string;
  templateId: string;
  instanceId: number;
  isVirtual?: boolean;
};

async function fetchShiftCallOutLogsForVolunteer(volunteerId: string) {
  const { data, error } = await supabase
    .from("shift_call_out_logs")
    .select(
      `
      id,
      assignment_id,
      volunteer_id,
      actor_id,
      shift_instance_id,
      action,
      reason,
      dropped_at,
      created_at,
      actor:profiles!shift_call_out_logs_actor_id_fkey (
        id,
        full_name,
        preferred_name
      ),
      shift_instance:shift_instances (
        id,
        shift_date,
        starts_at,
        ends_at,
        template:shift_templates (
          id,
          title
        )
      )
    `,
    )
    .eq("volunteer_id", volunteerId)
    .or(`reason.is.null,reason.neq.${RECURRING_SHIFT_DELETED_DROP_REASON}`)
    .order("dropped_at", { ascending: false })
    .limit(20);

  return { data: (data as unknown as ShiftCallOutLog[] | null) ?? [], error };
}

function getAppointmentStartMs(appointment: ShiftAppointment) {
  if (!appointment.starts_at) return Number.POSITIVE_INFINITY;
  const parsed = new Date(appointment.starts_at).getTime();
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

function compareAppointmentsByTime(left: ShiftAppointment, right: ShiftAppointment) {
  const timeDiff = getAppointmentStartMs(left) - getAppointmentStartMs(right);
  if (timeDiff !== 0) return timeDiff;
  return (left.created_at ?? "").localeCompare(right.created_at ?? "");
}

function shouldShowNewLeadLabel(
  volunteer:
    | {
        full_name?: string | null;
        preferred_name?: string | null;
        role?: string | null;
        joined_at?: string | null;
        lead_started_at?: string | null;
      }
    | null
    | undefined,
  shiftDayStartMs: number,
  assignmentNote?: string | null,
) {
  const manualDisplayEnd = parseDateOnly(NEW_LEAD_MANUAL_DISPLAY_END_DATE);
  const isManualDisplayWindow =
    Boolean(manualDisplayEnd) && shiftDayStartMs < startOfDay(manualDisplayEnd as Date).getTime();
  if (isManualDisplayWindow && (assignmentNote ?? "").trim().toLowerCase() === NEW_LEAD_ASSIGNMENT_NOTE) {
    return true;
  }
  const volunteerNameKeys = [
    normalizeVolunteerNameKey(volunteer?.full_name),
    normalizeVolunteerNameKey(volunteer?.preferred_name),
    normalizeVolunteerNameKey(formatVolunteerNameWithLastInitial(volunteer)),
  ].filter(Boolean);
  if (isManualDisplayWindow && volunteerNameKeys.some((nameKey) => NEW_LEAD_DISPLAY_NAME_KEYS.has(nameKey))) {
    return true;
  }
  const normalizedRole = (volunteer?.role ?? "").trim().toLowerCase();
  if (normalizedRole === "new lead") return isManualDisplayWindow;
  if (!isLeadRole(volunteer?.role)) return false;
  const leadStartedAt = parseDateOnly(volunteer?.lead_started_at);
  if (!leadStartedAt) return false;
  const leadStartedMs = startOfDay(leadStartedAt).getTime();
  return shiftDayStartMs >= leadStartedMs && shiftDayStartMs - leadStartedMs < NEW_LEAD_DISPLAY_WINDOW_MS;
}

function toNotificationVolunteerRole(role: string | null | undefined): ProfileRole | null {
  if (role === "Regular Volunteer" || role === "Lead" || role === "Admin") return role;
  if ((role ?? "").trim().toLowerCase() === "new lead") return "Lead";
  return null;
}

function isMissingLeadStartedAtColumnError(error: { message?: string; code?: string } | null | undefined) {
  const message = error?.message ?? "";
  return /lead_started_at/i.test(message) || /schema cache/i.test(message);
}

function isMissingVolunteerActivityColumnError(error: { message?: string; code?: string } | null) {
  return (error?.code === "42703" || error?.code === "PGRST204") &&
    /\bvolunteer_inactive_at\b/i.test(error.message ?? "");
}

function getShadowShiftSortMs(shiftInstance: {
  ends_at?: string | null;
  starts_at?: string | null;
  shift_date?: string | null;
} | null | undefined) {
  const value = shiftInstance?.ends_at ?? shiftInstance?.starts_at ?? shiftInstance?.shift_date ?? "";
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? Number.POSITIVE_INFINITY : parsed;
}

function getAppointmentKindLabelFromColor(color: string | null | undefined) {
  const kind = getAppointmentKindFromColor(color);
  if (kind === "foster") return "Foster";
  if (kind === "adoption") return "Adoption";
  if (kind === "vax") return "Vax";
  if (kind === "orientation") return "Orientation";
  return "Other";
}

function formatAppointmentDisplayLabel(appointment: {
  title?: string | null;
  color?: string | null;
  starts_at?: string | null;
}) {
  const title = appointment.title?.trim() || "Appointment";
  const kindLabel = getAppointmentKindLabelFromColor(appointment.color);
  const timeLabel = appointment.starts_at ? formatTimeOnly(appointment.starts_at) : null;
  return `${title}, ${kindLabel}${timeLabel ? `, ${timeLabel}` : ""}`;
}

function formatAppointmentNotificationBodyWithNote(
  appointment: {
    title?: string | null;
    color?: string | null;
    starts_at?: string | null;
  },
  note?: string | null,
) {
  const noteText = note?.trim();
  const base = formatAppointmentDisplayLabel(appointment);
  return noteText ? `${base}. Notes: ${noteText}` : base;
}

function formatAppointmentMetaLabel(appointment: {
  color?: string | null;
  starts_at?: string | null;
}) {
  const kindLabel = getAppointmentKindLabelFromColor(appointment.color);
  const timeLabel = appointment.starts_at ? formatTimeOnly(appointment.starts_at) : null;
  return `${kindLabel}${timeLabel ? `, ${timeLabel}` : ""}`;
}

function getOrdinalDay(day: number) {
  if (day >= 11 && day <= 13) return `${day}th`;
  const lastDigit = day % 10;
  if (lastDigit === 1) return `${day}st`;
  if (lastDigit === 2) return `${day}nd`;
  if (lastDigit === 3) return `${day}rd`;
  return `${day}th`;
}

function formatAppointmentNotificationDate(value: Date | string | null | undefined) {
  if (!value) return "upcoming";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "upcoming";
  const month = date.toLocaleDateString("en-US", { month: "long" });
  return `${month} ${getOrdinalDay(date.getDate())}`;
}

function formatAppointmentNotificationTitle(
  action: "added" | "updated" | "deleted" | "completed",
  value: Date | string | null | undefined,
) {
  const actionLabel = action.charAt(0).toUpperCase() + action.slice(1);
  return `Appointment ${actionLabel}, ${formatAppointmentNotificationDate(value)}`;
}

const APPOINTMENT_TIME_WINDOWS = [
  { startHour: 9, endHour: 11 },
  { startHour: 16, endHour: 19 },
];

const APPOINTMENT_TIME_OPTIONS = APPOINTMENT_TIME_WINDOWS.flatMap(({ startHour, endHour }) => {
  const startMinutes = startHour * 60;
  const endMinutes = endHour * 60;
  return Array.from({ length: (endMinutes - startMinutes) / 15 + 1 }, (_, index) => {
    const totalMinutes = startMinutes + index * 15;
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    const value = `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
    const hour12 = hours % 12 || 12;
    const period = hours < 12 ? "AM" : "PM";
    const label = minutes === 0 ? `${hour12} ${period}` : `${hour12}:${String(minutes).padStart(2, "0")} ${period}`;
    return { value, label };
  });
});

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

function getRecentCalendarViewStorageKey(userId: string) {
  return `${RECENT_CALENDAR_VIEW_STORAGE_PREFIX}:${userId}`;
}

function readRecentCalendarView(userId: string) {
  const stored = readStoredJson<Partial<RecentCalendarView>>(getRecentCalendarViewStorageKey(userId));
  if (!stored) return null;
  const now = Date.now();
  if (!Number.isFinite(stored.savedAt) || now - Number(stored.savedAt) > RECENT_CALENDAR_VIEW_MAX_AGE_MS) {
    return null;
  }
  if (stored.calendarRangeMode !== "week" && stored.calendarRangeMode !== "month") return null;
  const scrollY = Number(stored.scrollY);
  const weekOffset = Number(stored.weekOffset);
  const monthOffset = Number(stored.monthOffset);
  if (!Number.isFinite(scrollY) || !Number.isFinite(weekOffset) || !Number.isFinite(monthOffset)) {
    return null;
  }
  return {
    savedAt: Number(stored.savedAt),
    scrollY: Math.max(0, scrollY),
    calendarRangeMode: stored.calendarRangeMode,
    weekOffset,
    monthOffset,
  } satisfies RecentCalendarView;
}

function isQuotaExceededError(error: unknown) {
  return (
    error instanceof DOMException &&
    (error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED")
  );
}

function isPushSubscriptionQuotaError(error: unknown) {
  if (!(error instanceof DOMException)) return false;
  if (error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED") {
    return true;
  }
  const message = error.message.toLowerCase();
  return message.includes("quota") || message.includes("too many");
}

function getPushSubscriptionErrorMessage(error: unknown) {
  if (isPushSubscriptionQuotaError(error)) {
    return "Push notifications quota is full on this phone. Remove this app from Home Screen, clear Safari website data for this site, re-open from Home Screen, then enable notifications again.";
  }
  if (error instanceof DOMException && error.name === "NotAllowedError") {
    return "Notifications are blocked in browser/device settings. Allow notifications, then try again.";
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return "Unable to enable notifications.";
}

function uint8ArrayToBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function pushSubscriptionMatchesVapidKey(subscription: PushSubscription, vapidPublicKey: string) {
  const currentKey = subscription.options.applicationServerKey;
  if (!currentKey) return false;

  const normalizedCurrentKey = uint8ArrayToBase64Url(new Uint8Array(currentKey));
  const normalizedExpectedKey = vapidPublicKey.replace(/=+$/g, "");
  return normalizedCurrentKey === normalizedExpectedKey;
}

async function clearExistingPushSubscriptions() {
  if (!("serviceWorker" in navigator)) return false;
  const registrations = await navigator.serviceWorker.getRegistrations();
  let removedAny = false;
  await Promise.all(
    registrations.map(async (registration) => {
      const existingSubscription = await registration.pushManager.getSubscription();
      if (!existingSubscription) return;
      const unsubscribed = await existingSubscription.unsubscribe();
      removedAny = removedAny || unsubscribed;
    }),
  );
  return removedAny;
}

async function resetPushEnvironment() {
  if (!("serviceWorker" in navigator)) return false;
  const registrations = await navigator.serviceWorker.getRegistrations();
  if (registrations.length === 0) return false;

  let changed = false;
  await Promise.all(
    registrations.map(async (registration) => {
      try {
        const existingSubscription = await registration.pushManager.getSubscription();
        if (existingSubscription) {
          const unsubscribed = await existingSubscription.unsubscribe();
          changed = changed || unsubscribed;
        }
      } catch {
        // Ignore unsubscribe issues during recovery.
      }
      try {
        const unregistered = await registration.unregister();
        changed = changed || unregistered;
      } catch {
        // Ignore unregister issues during recovery.
      }
    }),
  );
  return changed;
}

function safeSetLocalStorageItem(storageKey: string, value: string) {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(storageKey, value);
    return true;
  } catch (error) {
    if (!isQuotaExceededError(error)) {
      return false;
    }
  }
  return false;
}

function removeStoredKeysByPrefix(prefix: string, excludeKey?: string) {
  if (typeof window === "undefined") return;
  const keysToRemove: string[] = [];
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (!key || !key.startsWith(prefix) || key === excludeKey) continue;
    keysToRemove.push(key);
  }
  keysToRemove.forEach((key) => {
    window.localStorage.removeItem(key);
  });
}

function writeStoredJson(storageKey: string, value: unknown, cleanupPrefixes: string[] = []) {
  if (typeof window === "undefined") return false;
  const serialized = JSON.stringify(value);

  try {
    window.localStorage.setItem(storageKey, serialized);
    return true;
  } catch (error) {
    if (!isQuotaExceededError(error)) return false;
  }

  cleanupPrefixes.forEach((prefix) => {
    removeStoredKeysByPrefix(prefix, storageKey);
  });

  try {
    window.localStorage.setItem(storageKey, serialized);
    return true;
  } catch (error) {
    if (!isQuotaExceededError(error)) return false;
  }

  try {
    window.localStorage.removeItem(storageKey);
  } catch {
    // Ignore storage cleanup failures.
  }
  return false;
}

function readCachedTemplates() {
  return readStoredJson<ShiftTemplate[]>(SHIFT_TEMPLATE_CACHE_KEY) ?? [];
}

function getTemplateCacheSignature(templates: ShiftTemplate[]) {
  return JSON.stringify(
    templates
      .map((template) => ({
        id: template.id,
        title: template.title,
        start_time: template.start_time,
        end_time: template.end_time,
        rrule: template.rrule,
        capacity: template.capacity,
        timezone: template.timezone,
        is_active: template.is_active,
      }))
      .sort((left, right) => left.id.localeCompare(right.id)),
  );
}

function serializeShiftInstances(shifts: ShiftInstance[]): CachedShiftInstance[] {
  return shifts.map((shift) => ({
    id: shift.id,
    title: shift.title,
    start: shift.start.toISOString(),
    end: shift.end.toISOString(),
    templateId: shift.templateId,
    instanceId: shift.instanceId,
    isVirtual: shift.isVirtual,
  }));
}

function deserializeShiftInstances(cached: CachedShiftInstance[] | null | undefined) {
  if (!cached) return [] as ShiftInstance[];
  return cached
    .map<ShiftInstance | null>((shift) => {
      const start = new Date(shift.start);
      const end = new Date(shift.end);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
      return {
        id: shift.id,
        title: shift.title,
        start,
        end,
        templateId: shift.templateId,
        instanceId: shift.instanceId,
        isVirtual: shift.isVirtual,
      } satisfies ShiftInstance;
    })
    .filter((shift): shift is ShiftInstance => Boolean(shift));
}

function rankAssignmentForDedupe(assignment: ShiftAssignmentDetail) {
  const statusRank = assignment.status === "active" ? 0 : assignment.status === "pending" ? 1 : 2;
  const roleRank =
    isAdminRole(assignment.volunteer?.role) ||
    isLeadAssignmentRole(assignment.assignment_role) ||
    isLeadRole(assignment.volunteer?.role)
      ? 0
      : 1;
  return statusRank * 10 + roleRank;
}

function dedupeShiftAssignmentsByVolunteer(assignments: ShiftAssignmentDetail[]) {
  const byKey = new Map<string, ShiftAssignmentDetail>();

  assignments.forEach((assignment) => {
    const key = assignment.volunteer?.id ? `volunteer:${assignment.volunteer.id}` : `assignment:${assignment.id}`;
    const existing = byKey.get(key);
    if (!existing || rankAssignmentForDedupe(assignment) < rankAssignmentForDedupe(existing)) {
      byKey.set(key, assignment);
    }
  });

  return Array.from(byKey.values()).sort(
    (left, right) => (left.created_at ?? "").localeCompare(right.created_at ?? ""),
  );
}

type VolunteerHoursShiftInstance = {
  id?: number | null;
  shift_date: string | null;
  starts_at: string | null;
  ends_at: string | null;
  template?: {
    id?: string | null;
    title?: string | null;
    start_time?: string | null;
    end_time?: string | null;
  } | null;
};

type VolunteerHoursAssignmentRow = {
  shift_instance: VolunteerHoursShiftInstance | VolunteerHoursShiftInstance[] | null;
};

function isMissingVolunteerHourBaselinesTableError(error: { code?: string; message?: string } | null | undefined) {
  const message = error?.message?.toLowerCase() ?? "";
  return (
    error?.code === "PGRST205" ||
    error?.code === "42P01" ||
    (message.includes("volunteer_hour_baselines") &&
      (message.includes("schema cache") || message.includes("does not exist")))
  );
}

function getCompletedShiftEndMs(shiftInstance: VolunteerHoursShiftInstance) {
  // Match the morning/evening times displayed on the calendar. Some stored
  // timestamps use an earlier time, so they cannot decide completion on their own.
  const canonicalRange = getCanonicalShiftTimeRangeForTitle(shiftInstance.template?.title);
  if (canonicalRange) {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Denver",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
    const partsOf = (date: Date) => {
      const parts = formatter.formatToParts(date);
      const part = (type: string) => Number(parts.find((value) => value.type === type)?.value);
      return { year: part("year"), month: part("month"), day: part("day"), hour: part("hour"), minute: part("minute"), second: part("second") };
    };
    let dayKey = shiftInstance.shift_date;
    if (!dayKey && shiftInstance.starts_at) {
      const start = new Date(shiftInstance.starts_at);
      if (!Number.isNaN(start.getTime())) {
        const parts = partsOf(start);
        dayKey = `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
      }
    }
    if (dayKey && /^\d{4}-\d{2}-\d{2}$/.test(dayKey)) {
      const [year, month, day] = dayKey.split("-").map(Number);
      const [hour, minute] = canonicalRange.end.split(":").map(Number);
      const wallTimeMs = Date.UTC(year, month - 1, day, hour, minute);
      let endMs = wallTimeMs;
      // Resolve Denver's offset for this date, including daylight saving time.
      for (let pass = 0; pass < 2; pass += 1) {
        const parts = partsOf(new Date(endMs));
        const representedMs = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
        endMs += wallTimeMs - representedMs;
      }
      const storedEndMs = shiftInstance.ends_at ? Date.parse(shiftInstance.ends_at) : NaN;
      return Number.isFinite(storedEndMs) ? Math.max(endMs, storedEndMs) : endMs;
    }
    return null;
  }
  if (shiftInstance.ends_at) {
    const endMs = Date.parse(shiftInstance.ends_at);
    return Number.isFinite(endMs) ? endMs : null;
  }
  if (!shiftInstance.shift_date || !shiftInstance.template) return null;
  const day = parseDateOnly(shiftInstance.shift_date);
  if (!day) return null;
  const template = {
    id: shiftInstance.template.id ?? "",
    title: shiftInstance.template.title ?? "Shift",
    start_time:
      shiftInstance.template.start_time ??
      (/evening/i.test(shiftInstance.template.title ?? "") ? "16:00" : "09:00"),
    end_time:
      shiftInstance.template.end_time ??
      (/evening/i.test(shiftInstance.template.title ?? "") ? "19:00" : "11:00"),
    rrule: null,
    capacity: null,
    timezone: null,
    description: null,
    is_active: true,
  } satisfies ShiftTemplate;
  const endIso = toIsoForDateAndTime(day, resolveTemplateEndTime(template));
  if (!endIso) return null;
  const endMs = Date.parse(endIso);
  return Number.isFinite(endMs) ? endMs : null;
}

function calculateVolunteerHoursSummary(
  rows: VolunteerHoursAssignmentRow[],
  baselineHours: number,
  automaticStartAt: string,
): VolunteerHoursSummary {
  const completedSlots = new Set<string>();
  let lastAttendedShift: VolunteerHoursSummary["lastAttendedShift"] = null;
  let lastAttendedEndMs = Number.NEGATIVE_INFINITY;
  const nowMs = Date.now();
  const automaticStartMs = Date.parse(automaticStartAt);
  const normalizedAutomaticStartMs = Number.isFinite(automaticStartMs)
    ? automaticStartMs
    : Number.NEGATIVE_INFINITY;

  const addCompletedSlot = ({
    templateId,
    instanceId,
    dayKey,
  }: {
    templateId?: string | null;
    instanceId?: number | null;
    dayKey: string | null;
  }) => {
    if (!dayKey) return;
    const day = parseDateOnly(dayKey);
    if (!day) return;
    completedSlots.add(templateId ? `template:${templateId}:${dayKey}` : `instance:${instanceId ?? dayKey}`);
  };

  rows.forEach((row) => {
    const shiftInstance = Array.isArray(row.shift_instance)
      ? (row.shift_instance[0] ?? null)
      : row.shift_instance;
    if (!shiftInstance) return;
    const startMs = shiftInstance.starts_at ? Date.parse(shiftInstance.starts_at) : NaN;
    if (Number.isFinite(startMs) && startMs > nowMs) return;
    const endMs = getCompletedShiftEndMs(shiftInstance);
    if (endMs == null || endMs > nowMs) return;
    const dayKey =
      shiftInstance.shift_date ??
      (shiftInstance.starts_at ? getDateKey(new Date(shiftInstance.starts_at)) : null);
    // Last attended shift uses all recorded history, independently of the hours baseline.
    if (dayKey && endMs > lastAttendedEndMs) {
      lastAttendedEndMs = endMs;
      lastAttendedShift = { date: dayKey, title: shiftInstance.template?.title ?? "Shift" };
    }
    if (Number.isFinite(normalizedAutomaticStartMs) && endMs < normalizedAutomaticStartMs) return;
    addCompletedSlot({
      templateId: shiftInstance.template?.id ?? null,
      instanceId: shiftInstance.id ?? null,
      dayKey,
    });
  });

  const completedShiftCount = completedSlots.size;
  const automaticHours = completedShiftCount * 2;
  const normalizedBaselineHours = Number.isFinite(baselineHours) ? baselineHours : 0;

  return {
    totalHours: normalizedBaselineHours + automaticHours,
    totalShiftCount: (normalizedBaselineHours + automaticHours) / 2,
    baselineHours: normalizedBaselineHours,
    automaticHours,
    completedShiftCount,
    droppedShiftCount: 0,
    automaticStartAt,
    lastAttendedShift,
  };
}

function formatVolunteerShiftCount(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "—";
  const rounded = Math.round(value * 10) / 10;
  return rounded.toLocaleString("en-US", {
    minimumFractionDigits: Number.isInteger(rounded) ? 0 : 1,
    maximumFractionDigits: 1,
  });
}

export default function AuthedApp({ session, profile }: AuthedAppProps) {
  const [recentCalendarView] = useState(() => readRecentCalendarView(session.user.id));
  const [today, setToday] = useState(() => startOfDay(new Date()));
  const [templates, setTemplates] = useState<ShiftTemplate[]>(() => readCachedTemplates());
  const [loading, setLoading] = useState(() => readCachedTemplates().length === 0);
  const [initialCalendarLoading, setInitialCalendarLoading] = useState(!recentCalendarView);
  const [visibleRealInstanceIdsBySlot, setVisibleRealInstanceIdsBySlot] = useState<Record<string, number>>({});
  const [activeShiftInstanceId, setActiveShiftInstanceId] = useState<number | null>(null);
  const [instanceShifts, setInstanceShifts] = useState<ShiftInstance[]>([]);
  const [weekAssignments, setWeekAssignments] = useState<
    Record<number, ShiftAssignmentDetail[]>
  >({});
  const [shadowShiftNumbersByAssignmentId, setShadowShiftNumbersByAssignmentId] = useState<Record<string, number>>({});
  const [showTakeShiftPrompt, setShowTakeShiftPrompt] = useState(false);
  const [takeShiftInactiveNotice, setTakeShiftInactiveNotice] = useState(false);
  const [isTakeShiftClosing, setIsTakeShiftClosing] = useState(false);
  const [takeShiftLoading, setTakeShiftLoading] = useState(false);
  const takeShiftInFlightRef = useRef(false);
  const [takeShiftMessage, setTakeShiftMessage] = useState("");
  const [shiftSlotError, setShiftSlotError] = useState<{ shiftId: string; message: string } | null>(null);
  const [takeShiftMode, setTakeShiftMode] = useState<"request" | "join">("request");
  const [showNotifications, setShowNotifications] = useState(false);
  const [pendingAccessRequests, setPendingAccessRequests] = useState<{ userId: string; count: number } | null>(null);
  const pendingAccessRequestsFetch = useRef<AbortController | null>(null);
  const [notificationsLoading, setNotificationsLoading] = useState(false);
  const [bulkApprovalProgress, setBulkApprovalProgress] = useState<{
    completed: number;
    total: number;
  } | null>(null);
  const notificationApprovalInFlightRef = useRef(false);
  const [notificationsMessage, setNotificationsMessage] = useState("");
  const [notifications, setNotifications] = useState<AppNotificationItem[]>([]);
  const [adminNotificationTab, setAdminNotificationTab] = useState<"requests" | "notifications">("requests");
  const [notificationShiftFallbacks, setNotificationShiftFallbacks] = useState<
    Record<
      number,
      {
        id: number;
        shift_date: string | null;
        starts_at: string | null;
        ends_at: string | null;
        template: { id: string; title: string } | null;
      }
    >
  >({});
  const [dismissedNotificationTokens, setDismissedNotificationTokens] = useState<Set<string>>(new Set());
  const [dismissedNotificationTokensLoaded, setDismissedNotificationTokensLoaded] = useState(false);
  const [hasLoadedNotifications, setHasLoadedNotifications] = useState(false);
  const [notificationSwipeOffsets, setNotificationSwipeOffsets] = useState<Record<string, number>>({});
  const [showAssignVolunteer, setShowAssignVolunteer] = useState(false);
  const [assignShiftInstanceId, setAssignShiftInstanceId] = useState<number | null>(null);
  const [assignLoading, setAssignLoading] = useState(false);
  const assignInFlightRef = useRef(false);
  const [assignMessage, setAssignMessage] = useState("");
  const [assignmentNotice, setAssignmentNotice] = useState("");
  useEffect(() => {
    if (!assignmentNotice) return;
    const timer = window.setTimeout(() => setAssignmentNotice(""), 6000);
    return () => window.clearTimeout(timer);
  }, [assignmentNotice]);
  const [showAssignOtherForm, setShowAssignOtherForm] = useState(false);
  const [assignOtherMode, setAssignOtherMode] = useState<"other" | "shadow">("other");
  const [assignOtherName, setAssignOtherName] = useState("");
  const [assignOtherDetails, setAssignOtherDetails] = useState("");
  const [assignOtherLoading, setAssignOtherLoading] = useState(false);
  const [showDenyPrompt, setShowDenyPrompt] = useState(false);
  const [denyReason, setDenyReason] = useState("");
  const [denyTargetId, setDenyTargetId] = useState<string | null>(null);
  const [showPendingDecisionPrompt, setShowPendingDecisionPrompt] = useState(false);
  const [pendingDecisionTarget, setPendingDecisionTarget] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [showDropConfirm, setShowDropConfirm] = useState(false);
  const [showDropReason, setShowDropReason] = useState(false);
  const [dropReason, setDropReason] = useState("");
  const [dropMessage, setDropMessage] = useState("");
  const [dropLoading, setDropLoading] = useState(false);
  const dropInFlightRef = useRef(false);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [dropTargetShiftContext, setDropTargetShiftContext] = useState<{
    shift_instance_id: number | null;
    starts_at?: string | null;
    shift_date?: string | null;
    title?: string | null;
  } | null>(null);
  const [showRemovePrompt, setShowRemovePrompt] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<ShiftAssignmentDetail | null>(null);
  const [removeReason, setRemoveReason] = useState("");
  const [customRemoveReason, setCustomRemoveReason] = useState("");
  const [removeLoading, setRemoveLoading] = useState(false);
  const [removeMessage, setRemoveMessage] = useState("");
  const [showAssignmentNotes, setShowAssignmentNotes] = useState(false);
  const [notesTarget, setNotesTarget] = useState<ShiftAssignmentDetail | null>(null);
  const [notesDraft, setNotesDraft] = useState("");
  const [notesSaving, setNotesSaving] = useState(false);
  const [notesMessage, setNotesMessage] = useState("");
  const [showProfile, setShowProfile] = useState(false);
  const [showVolunteers, setShowVolunteers] = useState(false);
  const [volunteersLoading, setVolunteersLoading] = useState(false);
  const [volunteersMessage, setVolunteersMessage] = useState("");
  const [volunteers, setVolunteers] = useState<VolunteerRow[]>([]);
  const [directoryActivityAvailable, setDirectoryActivityAvailable] = useState<boolean | null>(null);
  const volunteerDirectoryRequestRef = useRef(0);
  const [myHoursSummary, setMyHoursSummary] = useState<VolunteerHoursSummary | null>(null);
  const [myHoursLoading, setMyHoursLoading] = useState(false);
  const [myHoursMessage, setMyHoursMessage] = useState("");
  const [volunteerSearchInput, setVolunteerSearchInput] = useState("");
  const [volunteerRoleFilter, setVolunteerRoleFilter] = useState<
    "All" | "Admin" | "Lead" | "Regular Volunteer" | "Inactive"
  >("All");
  const [assignVolunteerRoleFilter, setAssignVolunteerRoleFilter] = useState<
    "All" | "Admin" | "Lead" | "Regular Volunteer"
  >("All");
  const [assignVolunteerSearchInput, setAssignVolunteerSearchInput] = useState("");
  const [volunteerRecurringStatusById, setVolunteerRecurringStatusById] = useState<Record<string, boolean>>({});
  const [selectedVolunteer, setSelectedVolunteer] = useState<VolunteerRow | null>(null);
  const [volunteerActivitySaving, setVolunteerActivitySaving] = useState(false);
  const [volunteerActivityMessage, setVolunteerActivityMessage] = useState("");
  const [volunteerInactivityReason, setVolunteerInactivityReason] = useState("");
  const [selectedVolunteerHours, setSelectedVolunteerHours] = useState<VolunteerHoursSummary | null>(null);
  const [selectedVolunteerHoursLoading, setSelectedVolunteerHoursLoading] = useState(false);
  const [selectedVolunteerHoursMessage, setSelectedVolunteerHoursMessage] = useState("");
  const [selectedVolunteerCallOutLogs, setSelectedVolunteerCallOutLogs] = useState<ShiftCallOutLog[]>([]);
  const [selectedVolunteerCallOutLogsLoading, setSelectedVolunteerCallOutLogsLoading] = useState(false);
  const [selectedVolunteerCallOutLogsMessage, setSelectedVolunteerCallOutLogsMessage] = useState("");
  const [volunteerLeadStatusSaving, setVolunteerLeadStatusSaving] = useState(false);
  const [volunteerLeadStatusMessage, setVolunteerLeadStatusMessage] = useState("");
  const [myCallOutLogs, setMyCallOutLogs] = useState<ShiftCallOutLog[]>([]);
  const [myCallOutLogsLoading, setMyCallOutLogsLoading] = useState(false);
  const [myCallOutLogsMessage, setMyCallOutLogsMessage] = useState("");
  const [isEditingVolunteerBaselineHours, setIsEditingVolunteerBaselineHours] = useState(false);
  const [volunteerBaselineHoursDraft, setVolunteerBaselineHoursDraft] = useState("");
  const [volunteerBaselineHoursSaving, setVolunteerBaselineHoursSaving] = useState(false);
  const [volunteerRecurring, setVolunteerRecurring] = useState<RecurringAssignment[]>([]);
  const [recurringLoading, setRecurringLoading] = useState(false);
  const [recurringMessage, setRecurringMessage] = useState("");
  const [showAddRecurring, setShowAddRecurring] = useState(false);
  const [recurringForm, setRecurringForm] = useState({
    templateId: "",
    startsOn: "",
    endsOn: "",
    repeatEveryWeeks: "1" as "1" | "2",
  });
  const [recurringSaving, setRecurringSaving] = useState(false);
  const [recurringDeleteId, setRecurringDeleteId] = useState<string | null>(null);
  const [recurringEditId, setRecurringEditId] = useState<string | null>(null);
  const [recurringDays, setRecurringDays] = useState<string[]>([]);
  const recurringContinuationSyncedRef = useRef(false);
  const [showMyShifts, setShowMyShifts] = useState(false);
  const [showWeekGlance, setShowWeekGlance] = useState(false);
  const [weekGlanceMode, setWeekGlanceMode] = useState<"volunteers" | "appointments">("volunteers");
  const [calendarViewMode, setCalendarViewMode] = useState<"volunteers" | "appointments">(
    "volunteers",
  );
  const [showMonthDayDetails, setShowMonthDayDetails] = useState(false);
  const [monthDayDetailsDate, setMonthDayDetailsDate] = useState<Date | null>(null);
  const [showAppointments, setShowAppointments] = useState(false);
  const [appointmentsShift, setAppointmentsShift] = useState<ShiftInstance | null>(null);
  const [appointmentsShiftInstanceId, setAppointmentsShiftInstanceId] = useState<number | null>(null);
  const [appointmentsByShift, setAppointmentsByShift] = useState<Record<number, ShiftAppointment[]>>({});
  const [appointmentsLoading, setAppointmentsLoading] = useState(false);
  const [appointmentsMessage, setAppointmentsMessage] = useState("");
  const [mobileAppointmentsShiftId, setMobileAppointmentsShiftId] = useState<number | null>(null);
  const [appointmentForm, setAppointmentForm] = useState({
    id: null as string | null,
    kind: "other" as AppointmentKind,
    title: "",
    description: "",
    color: APPOINTMENT_COLOR_OTHER_DEFAULT,
    starts_at: "",
  });
  const [appointmentSaving, setAppointmentSaving] = useState(false);
  const [appointmentDeleteId, setAppointmentDeleteId] = useState<string | null>(null);
  const [appointmentChecklistSavingId, setAppointmentChecklistSavingId] = useState<string | null>(null);
  const [appointmentNoteDrafts, setAppointmentNoteDrafts] = useState<Record<string, string>>({});
  const [appointmentChecklistTarget, setAppointmentChecklistTarget] = useState<ShiftAppointment | null>(null);
  const [appointmentChecklistNoteDraft, setAppointmentChecklistNoteDraft] = useState("");
  const [expandedAppointmentIds, setExpandedAppointmentIds] = useState<Set<string>>(new Set());
  const [assignmentsLoading, setAssignmentsLoading] = useState(false);
  const [assignments, setAssignments] = useState<ShiftAssignment[]>([]);
  const [assignmentsMessage, setAssignmentsMessage] = useState("");
  const [myRecurring, setMyRecurring] = useState<RecurringAssignment[]>([]);
  const [myShiftsPage, setMyShiftsPage] = useState(0);
  const [calendarRangeMode, setCalendarRangeMode] = useState<"week" | "month">(
    () => recentCalendarView?.calendarRangeMode ?? "week",
  );
  const [isMobile, setIsMobile] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(max-width: 600px)").matches,
  );
  const [weekOffset, setWeekOffset] = useState(() => recentCalendarView?.weekOffset ?? 0);
  const [monthOffset, setMonthOffset] = useState(() => recentCalendarView?.monthOffset ?? 0);
  const [collapsedDayKeys, setCollapsedDayKeys] = useState<Set<string>>(new Set());
  const [manuallyToggledDayKeys, setManuallyToggledDayKeys] = useState<Set<string>>(new Set());
  const [personalShiftKeys, setPersonalShiftKeys] = useState<Set<string>>(new Set());
  const [profileOverride, setProfileOverride] = useState<Partial<ProfileRecord> | null>(null);
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [profileForm, setProfileForm] = useState({
    full_name: "",
    pronouns: "",
    phone: "",
    joined_at: "",
  });
  const [profileSaveMessage, setProfileSaveMessage] = useState("");
  const [profileSaveLoading, setProfileSaveLoading] = useState(false);
  const [notificationMessage, setNotificationMessage] = useState("");
  const [notificationLoading, setNotificationLoading] = useState(false);
  const [notificationAction, setNotificationAction] = useState<"enable" | "disable" | null>(null);
  const [pushSubscriptionHealthy, setPushSubscriptionHealthy] = useState<boolean | null>(null);
  const [pendingNotificationUrlAction, setPendingNotificationUrlAction] = useState<{
    action: "approve" | "deny";
    assignmentId: string;
  } | null>(null);
  const [notificationFocusAssignmentId, setNotificationFocusAssignmentId] = useState<string | null>(null);
  const [calendarFocusDateKeyFromUrl, setCalendarFocusDateKeyFromUrl] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [todayJumpToken, setTodayJumpToken] = useState(0);
  const [shiftInstancesRefreshToken, setShiftInstancesRefreshToken] = useState(0);
  const scrollYRef = useRef(recentCalendarView?.scrollY ?? 0);
  const liveRefreshInFlightRef = useRef(false);
  const weekAssignmentsFetchSeqRef = useRef(0);
  const weekAssignmentsHydratedKeyRef = useRef<string | null>(null);
  const weekAppointmentsFetchSeqRef = useRef(0);
  const weekAppointmentsHydratedKeyRef = useRef<string | null>(null);
  const pushSubscriptionSyncInFlightRef = useRef(false);
  const initialCalendarHydratedRef = useRef(false);
  const initialTodayScrollDoneRef = useRef(Boolean(recentCalendarView));
  const recentCalendarRestoreDoneRef = useRef(!recentCalendarView);
  const mobileRangeResetInitializedRef = useRef(false);
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);
  const swipeTriggeredRef = useRef(false);
  const todayCellRef = useRef<HTMLDivElement | null>(null);
  const todayKey = getDateKey(today);
  const maxWeekOffset = Math.max(0, Math.floor(diffInDays(today, addMonths(today, 12)) / 7));
  const [showMenu, setShowMenu] = useState(false);
  const [showInfoMenu, setShowInfoMenu] = useState(false);
  const [menuThemeMode, setMenuThemeMode] = useState<"light" | "dark">(() => {
    if (typeof document === "undefined") return "light";
    return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  });
  const [showHelpfulLinks, setShowHelpfulLinks] = useState(false);
  const [showFloatingViewToggle, setShowFloatingViewToggle] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const takeShiftCloseTimerRef = useRef<number | null>(null);
  const baseDocumentTitleRef = useRef<string>("CKC Volunteers");
  const displayProfile = profileOverride ? { ...profile, ...profileOverride } : profile;
  const isAdminAccount = profile?.role === "Admin";
  const isInactiveVolunteer = !isAdminAccount && Boolean(profile?.volunteer_inactive_at);
  const showInactiveShiftNotice = isInactiveVolunteer || takeShiftInactiveNotice;
  const profileActivityAvailable = profile?.volunteer_inactive_at !== undefined;
  const volunteerActivityAvailable = directoryActivityAvailable ?? profileActivityAvailable;
  const canManageVolunteerLeadStatus =
    session.user.email?.trim().toLowerCase() === PRIMARY_ADMIN_EMAIL.toLowerCase();
  const canReviewAccessRequests = isAdminAccount && canManageVolunteerLeadStatus;
  const canSeeVolunteerRecurringFlag = isAdminRole(displayProfile?.role);
  const prefersReducedMotion = useReducedMotion();
  const [notificationDeletingIds, setNotificationDeletingIds] = useState<Set<string>>(new Set());
  const notificationsEnabled = displayProfile?.notification_pref === "push_and_email";
  const notificationPermission =
    typeof window !== "undefined" && "Notification" in window
      ? Notification.permission
      : "default";
  const notificationStatusLabel = notificationsEnabled
    ? pushSubscriptionHealthy === false
      ? "Needs re-enable"
      : "Enabled"
    : notificationPermission === "granted"
      ? "Allowed on device (tap Enable to finish setup)"
      : "Disabled";
  const canUpdateAppointmentChecklist = isAdminAccount || isLeadRole(displayProfile?.role);
  const canManageAppointments = canUpdateAppointmentChecklist;
  const canModifyAppointments = isAdminAccount;
  const vapidPublicKey = import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined;
  if (import.meta.env.DEV && !vapidPublicKey) {
    console.warn("Missing VITE_VAPID_PUBLIC_KEY");
  }

  const syncPushSubscription = useCallback(
    async ({
      requestPermission = false,
      persistPreference = false,
      showFeedback = false,
    }: {
      requestPermission?: boolean;
      persistPreference?: boolean;
      showFeedback?: boolean;
    } = {}) => {
      if (!vapidPublicKey) {
        if (showFeedback) {
          setNotificationMessage("Missing VAPID public key configuration.");
        }
        return false;
      }
      if (
        !("serviceWorker" in navigator) ||
        !("PushManager" in window) ||
        !("Notification" in window)
      ) {
        if (showFeedback) {
          setNotificationMessage("Push notifications are not supported on this device.");
        }
        return false;
      }

      const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
      const isStandalone =
        window.matchMedia?.("(display-mode: standalone)").matches ||
        (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
      if (isIOS && !isStandalone) {
        if (showFeedback) {
          setNotificationMessage(
            "On iPhone, open this app from the Home Screen icon first (Safari -> Share -> Add to Home Screen), then tap Enable notifications again.",
          );
        }
        return false;
      }

      if (Notification.permission === "denied") {
        if (showFeedback) {
          setNotificationMessage(
            "Notifications are blocked in iPhone/browser settings. Re-enable them in Settings, then try again.",
          );
        }
        return false;
      }

      let permission: NotificationPermission = Notification.permission;
      if (permission !== "granted") {
        if (!requestPermission) {
          return false;
        }
        permission = await Notification.requestPermission();
      }
      if (permission !== "granted") {
        if (showFeedback) {
          setNotificationMessage(
            "Notification permission was not granted. If no popup appeared, permissions are already set for this app.",
          );
        }
        return false;
      }

      const registration = await navigator.serviceWorker.register("/sw.js");
      const readyRegistration = await navigator.serviceWorker.ready;
      await registration.update().catch(() => {
        // Ignore update failures; an existing worker can still receive push.
      });

      let subscription = await readyRegistration.pushManager.getSubscription();
      if (subscription && !pushSubscriptionMatchesVapidKey(subscription, vapidPublicKey)) {
        try {
          await subscription.unsubscribe();
        } catch {
          // Ignore stale subscription cleanup failures and attempt a fresh subscribe below.
        }
        subscription = null;
      }

      if (!subscription) {
        try {
          subscription = await readyRegistration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
          });
        } catch (error) {
          if (isPushSubscriptionQuotaError(error)) {
            await clearExistingPushSubscriptions().catch(() => {
              // Ignore cleanup failures and fall through to user-facing guidance.
            });
            subscription = await readyRegistration.pushManager.getSubscription();
            if (!subscription) {
              try {
                subscription = await readyRegistration.pushManager.subscribe({
                  userVisibleOnly: true,
                  applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
                });
              } catch (retryError) {
                if (isPushSubscriptionQuotaError(retryError)) {
                  await resetPushEnvironment().catch(() => {
                    // Ignore environment reset failures and surface guidance below.
                  });
                  const freshRegistration = await navigator.serviceWorker.register("/sw.js");
                  const freshReadyRegistration = await navigator.serviceWorker.ready;
                  await freshRegistration.update().catch(() => {
                    // Ignore update failures; an existing worker can still receive push.
                  });
                  subscription = await freshReadyRegistration.pushManager.getSubscription();
                  if (!subscription) {
                    try {
                      subscription = await freshReadyRegistration.pushManager.subscribe({
                        userVisibleOnly: true,
                        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
                      });
                    } catch (finalRetryError) {
                      if (showFeedback) {
                        setNotificationMessage(getPushSubscriptionErrorMessage(finalRetryError));
                      }
                      return false;
                    }
                  }
                } else {
                  if (showFeedback) {
                    setNotificationMessage(getPushSubscriptionErrorMessage(retryError));
                  }
                  return false;
                }
              }
            }
          } else {
            if (showFeedback) {
              setNotificationMessage(getPushSubscriptionErrorMessage(error));
            }
            return false;
          }
        }
      }

      const json = subscription.toJSON();
      const p256dh = json.keys?.p256dh;
      const authKey = json.keys?.auth;
      if (!p256dh || !authKey) {
        if (showFeedback) {
          setNotificationMessage("Unable to read subscription keys.");
        }
        return false;
      }

      const { error: subscriptionError } = await supabase.from("push_subscriptions").upsert(
        {
          user_id: session.user.id,
          endpoint: subscription.endpoint,
          p256dh,
          auth: authKey,
        },
        { onConflict: "user_id,endpoint" },
      );
      if (subscriptionError) {
        setPushSubscriptionHealthy(false);
        if (showFeedback) {
          setNotificationMessage(subscriptionError.message);
        }
        return false;
      }
      setPushSubscriptionHealthy(true);

      if (persistPreference) {
        const { error: prefError } = await supabase
          .from("profiles")
          .update({ notification_pref: "push_and_email" })
          .eq("id", session.user.id);
        if (prefError) {
          if (showFeedback) {
            setNotificationMessage(prefError.message);
          }
          return false;
        }

        setProfileOverride((previous) => ({
          ...(previous ?? {}),
          notification_pref: "push_and_email",
        }));
      }

      if (showFeedback) {
        setNotificationMessage("Notifications enabled!");
      }
      return true;
    },
    [session.user.id, vapidPublicKey],
  );

  const ensurePushSubscription = useCallback(async () => {
    if (!notificationsEnabled || typeof window === "undefined" || pushSubscriptionSyncInFlightRef.current) {
      return;
    }

    pushSubscriptionSyncInFlightRef.current = true;
    try {
      await syncPushSubscription();
    } finally {
      pushSubscriptionSyncInFlightRef.current = false;
    }
  }, [notificationsEnabled, syncPushSubscription]);

  useEffect(() => {
    if (!notificationsEnabled || typeof window === "undefined") {
      setPushSubscriptionHealthy(null);
      return;
    }
    let cancelled = false;
    (async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
        if (!cancelled) setPushSubscriptionHealthy(false);
        return;
      }
      try {
        const registration = await navigator.serviceWorker.ready;
        const subscription = await registration.pushManager.getSubscription();
        if (!subscription) {
          if (!cancelled) setPushSubscriptionHealthy(false);
          return;
        }
        const { data, error } = await supabase
          .from("push_subscriptions")
          .select("endpoint")
          .eq("user_id", session.user.id)
          .eq("endpoint", subscription.endpoint)
          .maybeSingle();
        if (!cancelled) setPushSubscriptionHealthy(Boolean(data?.endpoint && !error));
      } catch {
        if (!cancelled) setPushSubscriptionHealthy(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [notificationsEnabled, session.user.id]);
  const helpfulLinks = useMemo(
    () => [
      {
        label: "Medical Report Form",
        url: "https://forms.gle/grAvV1s3xraMXAUW9",
      },
      {
        label: "Photos and Personality Form",
        url: "https://forms.gle/nzvEKXq687bgejUE6",
      },
    ],
    [],
  );
  const reportIssueGmailComposeUrl = useMemo(() => {
    const reporter =
      displayProfile?.preferred_name || displayProfile?.full_name || session.user.email || "Volunteer";
    const page =
      typeof window !== "undefined"
        ? `${window.location.pathname}${window.location.search}${window.location.hash}`
        : "/";
    const subject = encodeURIComponent("CKC Volunteers bug/issues report");
    const body = encodeURIComponent(
      [
        "Hi,",
        "",
        "I found a bug/issue:",
        "",
        "Steps to reproduce:",
        "1. ",
        "2. ",
        "",
        "Expected result:",
        "",
        "Actual result:",
        "",
        `Reporter: ${reporter}`,
        `Page: ${page}`,
      ].join("\n"),
    );
    return `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(
      PRIMARY_ADMIN_EMAIL,
    )}&su=${subject}&body=${body}`;
  }, [displayProfile?.preferred_name, displayProfile?.full_name, session.user.email]);
  const handleReportIssueClick = useCallback(() => {
    if (typeof window === "undefined") return;
    window.open(reportIssueGmailComposeUrl, "_blank", "noopener,noreferrer");
  }, [reportIssueGmailComposeUrl]);
  const dismissedStorageKey = `notificationsDismissed:${session.user.id}`;
  const deferredVolunteerSearch = useDeferredValue(volunteerSearchInput);
  const deferredAssignVolunteerSearch = useDeferredValue(assignVolunteerSearchInput);
  const accessRequestCount = canReviewAccessRequests && pendingAccessRequests?.userId === session.user.id
    ? pendingAccessRequests.count
    : 0;
  const notificationCount = notifications.length + accessRequestCount;
  const isAnyModalOpen =
    showMyShifts ||
    showWeekGlance ||
    showMonthDayDetails ||
    showAppointments ||
    showTakeShiftPrompt ||
    showNotifications ||
    showAssignVolunteer ||
    showHelpfulLinks ||
    showDropConfirm ||
    showDropReason ||
    showDenyPrompt ||
    showPendingDecisionPrompt ||
    showRemovePrompt ||
    showAssignmentNotes ||
    showVolunteers ||
    showProfile ||
    showAddRecurring;

  const closeTakeShiftPrompt = useCallback(() => {
    if (!showTakeShiftPrompt) return;
    setIsTakeShiftClosing(true);
    if (takeShiftCloseTimerRef.current !== null) {
      window.clearTimeout(takeShiftCloseTimerRef.current);
    }
    takeShiftCloseTimerRef.current = window.setTimeout(() => {
      setShowTakeShiftPrompt(false);
      setIsTakeShiftClosing(false);
      takeShiftCloseTimerRef.current = null;
    }, 340);
  }, [showTakeShiftPrompt]);

  const openTakeShiftPrompt = useCallback((inactiveNotice = false) => {
    if (takeShiftCloseTimerRef.current !== null) {
      window.clearTimeout(takeShiftCloseTimerRef.current);
      takeShiftCloseTimerRef.current = null;
    }
    setIsTakeShiftClosing(false);
    setTakeShiftInactiveNotice(inactiveNotice);
    setShowTakeShiftPrompt(true);
  }, []);

  useEffect(() => {
    return () => {
      if (takeShiftCloseTimerRef.current !== null) {
        window.clearTimeout(takeShiftCloseTimerRef.current);
      }
    };
  }, []);

  const finishInitialCalendarLoad = useCallback(() => {
    if (initialCalendarHydratedRef.current) return;
    initialCalendarHydratedRef.current = true;
    setInitialCalendarLoading(false);
  }, []);

  useEffect(() => {
    let mounted = true;

    const fetchTemplates = async () => {
      setLoading(templates.length === 0);
      const { data, error } = await supabase.from("shift_templates").select("*");

      if (!mounted) return;

      if (error || !data) {
        setLoading(false);
        return;
      } else {
        const nextTemplates = data as unknown as ShiftTemplate[];
        const templatesChanged =
          getTemplateCacheSignature(templates) !== getTemplateCacheSignature(nextTemplates);
        setTemplates(nextTemplates);
        if (typeof window !== "undefined") {
          writeStoredJson(
            SHIFT_TEMPLATE_CACHE_KEY,
            nextTemplates,
            templatesChanged ? [WEEK_ASSIGNMENTS_CACHE_PREFIX, SHIFT_INSTANCE_CACHE_PREFIX] : [],
          );
        }
      }

      setLoading(false);
    };

    fetchTemplates();

    return () => {
      mounted = false;
    };
  }, [templates.length]);

  useEffect(() => {
    let mounted = true;

    const fetchShiftInstances = async () => {
      const templateById = new Map(templates.map((template) => [template.id, template]));
      const buildFallbackShifts = () => {
        const fallback: ShiftInstance[] = [];
        visibleDates.forEach((day) => {
          const dayKey = getDateKey(day);
          templates.forEach((template) => {
            if (template.is_active === false) return;
            const startIso = toIsoForDateAndTime(day, resolveTemplateStartTime(template));
            const endIso = toIsoForDateAndTime(day, resolveTemplateEndTime(template));
            if (!startIso || !endIso) return;
            fallback.push({
              id: `virtual-${template.id}-${dayKey}`,
              instanceId: buildVirtualInstanceId(template.id, dayKey),
              title: template.title,
              start: new Date(startIso),
              end: new Date(endIso),
              templateId: template.id,
              isVirtual: true,
            });
          });
        });
        return fallback.sort((left, right) => {
          const startDiff = left.start.getTime() - right.start.getTime();
          if (startDiff !== 0) return startDiff;
          return left.title.localeCompare(right.title);
        });
      };

      const rangeAnchorDate =
        calendarRangeMode === "month"
          ? addMonths(today, monthOffset)
          : addDays(today, weekOffset * 7);
      const normalizedAnchor = startOfDay(rangeAnchorDate);
      let visibleDates: Date[] = [];
      if (calendarRangeMode === "month") {
        const firstOfMonth = new Date(
          normalizedAnchor.getFullYear(),
          normalizedAnchor.getMonth(),
          1,
        );
        const gridStart = getWeekStart(firstOfMonth, true);
        for (let i = 0; i < 42; i += 1) {
          visibleDates.push(addDays(gridStart, i));
        }
      } else {
        const weekStart = getWeekStart(normalizedAnchor, true);
        for (let i = 0; i < 7; i += 1) {
          visibleDates.push(addDays(weekStart, i));
        }
      }
      if (visibleDates.length === 0) {
        setInstanceShifts([]);
        setVisibleRealInstanceIdsBySlot({});
        finishInitialCalendarLoad();
        return;
      }

      const fallbackShifts = buildFallbackShifts();

      if (templates.length > 0) {
        setInstanceShifts((previous) => {
          // Keep the current visible shifts during background refreshes so assignment
          // cards do not disappear while real instance rows are reloaded.
          if (previous.length > 0) return previous;
          return fallbackShifts;
        });
      }

      const rangeStart = visibleDates[0];
      const lastVisibleDate = visibleDates[visibleDates.length - 1];
      const rangeEndExclusive = addDays(lastVisibleDate, 1);
      const rangeStartDate = getDateKey(rangeStart);
      const rangeEndDate = getDateKey(rangeEndExclusive);
      const shiftInstanceCacheKey = `${SHIFT_INSTANCE_CACHE_PREFIX}:${calendarRangeMode}:${rangeStartDate}:${rangeEndDate}`;

      const cachedShiftPayload = readStoredJson<{
        visibleRealIdsBySlot: Record<string, number>;
        shifts: CachedShiftInstance[];
      }>(shiftInstanceCacheKey);

      if (cachedShiftPayload) {
        const cachedShifts = deserializeShiftInstances(cachedShiftPayload.shifts);
        if (cachedShifts.length > 0) {
          setVisibleRealInstanceIdsBySlot(cachedShiftPayload.visibleRealIdsBySlot ?? {});
          setInstanceShifts(cachedShifts);
        }
      }

      const { data, error } = await supabase
        .from("shift_instances")
        .select(
          `
          id,
          starts_at,
          ends_at,
          shift_date,
          template:shift_templates (
            id,
            title
          )
        `,
        )
        .or(
          `starts_at.gte.${rangeStart.toISOString()},starts_at.lt.${rangeEndExclusive.toISOString()},shift_date.gte.${rangeStartDate},shift_date.lt.${rangeEndDate}`,
        )
        .order("starts_at", { ascending: true });

      if (!mounted) return;

      if (error || !data) {
        setInstanceShifts([]);
        setVisibleRealInstanceIdsBySlot({});
        finishInitialCalendarLoad();
        return;
      }

      const rows = data as unknown as ShiftInstanceRow[];
      const visibleRealIdsBySlot: Record<string, number> = {};
      const existingKeys = new Set<string>();
      rows.forEach((row) => {
        const templateId = row.template?.id ?? "";
        const dayKey = row.shift_date ?? (row.starts_at ? getDateKey(new Date(row.starts_at)) : "");
        if (!templateId || !dayKey) return;
        const slotKey = `${templateId}-${dayKey}`;
        visibleRealIdsBySlot[slotKey] = row.id;
        existingKeys.add(slotKey);
      });
      const shifts = rows
        .map((row) => {
          const startValue = row.starts_at ?? row.shift_date;
          const endValue = row.ends_at ?? row.shift_date;
          if (!startValue) return null;
          const start = row.starts_at ? new Date(row.starts_at) : parseDateOnly(startValue);
          const end = row.ends_at ? new Date(row.ends_at) : start;
          if (!start || Number.isNaN(start.getTime())) return null;
          const safeEnd = end && !Number.isNaN(end.getTime()) ? end : start;
          const title = row.template?.title ?? "Shift";
          const normalizedStart = new Date(start);
          const normalizedEnd = new Date(safeEnd);

          const templateForTimeNormalization = row.template?.id
            ? (templateById.get(row.template.id) ?? null)
            : null;
          const baseDayForTemplateTime =
            row.shift_date ? parseDateOnly(row.shift_date) : start ? startOfDay(start) : null;

          if (templateForTimeNormalization && baseDayForTemplateTime) {
            const normalizedStartIso = toIsoForDateAndTime(
              baseDayForTemplateTime,
              resolveTemplateStartTime(templateForTimeNormalization),
            );
            const normalizedEndIso = toIsoForDateAndTime(
              baseDayForTemplateTime,
              resolveTemplateEndTime(templateForTimeNormalization),
            );
            if (normalizedStartIso) {
              const parsedNormalizedStart = new Date(normalizedStartIso);
              if (!Number.isNaN(parsedNormalizedStart.getTime())) {
                normalizedStart.setTime(parsedNormalizedStart.getTime());
              }
            }
            if (normalizedEndIso) {
              const parsedNormalizedEnd = new Date(normalizedEndIso);
              if (!Number.isNaN(parsedNormalizedEnd.getTime())) {
                normalizedEnd.setTime(parsedNormalizedEnd.getTime());
              }
            }
          }
          return {
            id: `${row.id}`,
            instanceId: row.id,
            title,
            start: normalizedStart,
            end: normalizedEnd,
            templateId: row.template?.id ?? "",
          } satisfies ShiftInstance;
        })
        .filter((item): item is ShiftInstance => Boolean(item));

      const fallbackShiftsWithoutRealRows = fallbackShifts.filter(
        (shift) => !existingKeys.has(`${shift.templateId}-${getDateKey(shift.start)}`),
      );

      setVisibleRealInstanceIdsBySlot(visibleRealIdsBySlot);
      const mergedShifts = [...shifts, ...fallbackShiftsWithoutRealRows].sort((left, right) => {
          const startDiff = left.start.getTime() - right.start.getTime();
          if (startDiff !== 0) return startDiff;
          return left.title.localeCompare(right.title);
        });
      setInstanceShifts(mergedShifts);
      if (typeof window !== "undefined") {
        writeStoredJson(
          shiftInstanceCacheKey,
          {
            visibleRealIdsBySlot,
            shifts: serializeShiftInstances(mergedShifts),
          },
          [WEEK_ASSIGNMENTS_CACHE_PREFIX, SHIFT_INSTANCE_CACHE_PREFIX],
        );
      }

      if (templates.length === 0) return;

      const rowsToInsert: {
        template_id: string;
        shift_date: string;
        starts_at: string;
        ends_at: string;
      }[] = [];

      visibleDates.forEach((day) => {
        const dayKey = getDateKey(day);
        templates.forEach((template) => {
          if (template.is_active === false) return;
          const slotKey = `${template.id}-${dayKey}`;
          if (existingKeys.has(slotKey)) return;
          const startsAt = toIsoForDateAndTime(day, resolveTemplateStartTime(template));
          const endsAt = toIsoForDateAndTime(day, resolveTemplateEndTime(template));
          if (!startsAt || !endsAt) return;
          rowsToInsert.push({
            template_id: template.id,
            shift_date: dayKey,
            starts_at: startsAt,
            ends_at: endsAt,
          });
          existingKeys.add(slotKey);
        });
      });

      if (rowsToInsert.length === 0) return;

      if (!initialCalendarHydratedRef.current) {
        const { error: insertError } = await supabase
          .from("shift_instances")
          .upsert(rowsToInsert, { onConflict: "template_id,shift_date" });
        if (insertError) {
          if (import.meta.env.DEV) {
            console.warn("Unable to generate visible shift instances", insertError.message);
          }
          finishInitialCalendarLoad();
          return;
        }
        if (!mounted) return;
        setShiftInstancesRefreshToken((value) => value + 1);
        return;
      }

      void supabase
        .from("shift_instances")
        .upsert(rowsToInsert, { onConflict: "template_id,shift_date" })
        .then(({ error: insertError }) => {
          if (insertError) {
            if (import.meta.env.DEV) {
              console.warn("Unable to generate visible shift instances", insertError.message);
            }
            return;
          }
          if (!mounted) return;
          setShiftInstancesRefreshToken((value) => value + 1);
        });
    };

    fetchShiftInstances();

    return () => {
      mounted = false;
    };
  }, [today, weekOffset, monthOffset, calendarRangeMode, templates, shiftInstancesRefreshToken, finishInitialCalendarLoad]);

  useEffect(() => {
    if (!loading && templates.length === 0) {
      finishInitialCalendarLoad();
    }
  }, [finishInitialCalendarLoad, loading, templates.length]);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 600px)");
    const handleChange = () => setIsMobile(media.matches);
    handleChange();
    media.addEventListener("change", handleChange);
    return () => {
      media.removeEventListener("change", handleChange);
    };
  }, []);

  useEffect(() => {
    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(() => {
        ticking = false;
        const shouldShow = window.scrollY > 220;
        setShowFloatingViewToggle((current) => (current === shouldShow ? current : shouldShow));
      });
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  useEffect(() => {
    setProfileOverride(null);
  }, [profile?.id]);

  useEffect(() => {
    if (!isEditingProfile) return;
    setProfileForm({
      full_name: displayProfile?.full_name ?? "",
      pronouns: displayProfile?.pronouns ?? "",
      phone: displayProfile?.phone ?? "",
      joined_at: toDateInputValue(displayProfile?.joined_at),
    });
    setProfileSaveMessage("");
  }, [
    isEditingProfile,
    displayProfile?.full_name,
    displayProfile?.pronouns,
    displayProfile?.phone,
    displayProfile?.joined_at,
  ]);

  useEffect(() => {
    if (showProfile) return;
    setIsEditingProfile(false);
    setProfileSaveMessage("");
  }, [showProfile]);

  useEffect(() => {
    const now = new Date();
    const nextMidnight = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
      0,
      0,
      0,
      0,
    );
    const timeout = window.setTimeout(() => {
      setToday(startOfDay(new Date()));
    }, nextMidnight.getTime() - now.getTime());
    return () => {
      window.clearTimeout(timeout);
    };
  }, [today]);

  useEffect(() => {
    if (!mobileRangeResetInitializedRef.current) {
      mobileRangeResetInitializedRef.current = true;
      return;
    }
    if (isMobile) {
      setWeekOffset(0);
    }
  }, [isMobile]);

  // Shift assignments are shown inline per shift; no modal fetch needed.

  const fetchWeekAssignments = useCallback(async () => {
    const fetchSeq = (weekAssignmentsFetchSeqRef.current += 1);
    if (instanceShifts.length === 0) {
      if (!weekAssignmentsHydratedKeyRef.current) {
        setWeekAssignments({});
      }
      finishInitialCalendarLoad();
      return;
    }

    const visibleShiftKeys = new Map<string, number>();
    const visibleTemplateIds = new Set<string>();
    let rangeStart = startOfDay(instanceShifts[0].start);
    let rangeEnd = startOfDay(instanceShifts[0].start);
    instanceShifts.forEach((shift) => {
      const dayStart = startOfDay(shift.start);
      if (dayStart.getTime() < rangeStart.getTime()) rangeStart = dayStart;
      if (dayStart.getTime() > rangeEnd.getTime()) rangeEnd = dayStart;
      if (!shift.templateId) return;
      visibleTemplateIds.add(shift.templateId);
      visibleShiftKeys.set(`${shift.templateId}-${getDateKey(shift.start)}`, shift.instanceId);
    });

    const rangeEndExclusive = addDays(rangeEnd, 1);
    const rangeStartDate = getDateKey(rangeStart);
    const rangeEndDate = getDateKey(rangeEndExclusive);
    const sortedTemplateIds = Array.from(visibleTemplateIds).sort();
    const assignmentCacheKey = `weekAssignments:${session.user.id}:${rangeStartDate}:${rangeEndDate}:${sortedTemplateIds.join(",")}`;
    const hasHydratedCurrentAssignments = weekAssignmentsHydratedKeyRef.current === assignmentCacheKey;

    if (typeof window !== "undefined" && !hasHydratedCurrentAssignments) {
      const cachedValue = window.localStorage.getItem(assignmentCacheKey);
      if (cachedValue) {
        try {
          const parsed = JSON.parse(cachedValue) as Record<string, ShiftAssignmentDetail[]>;
          const cachedMap: Record<number, ShiftAssignmentDetail[]> = {};
          visibleShiftKeys.forEach((instanceId, slotKey) => {
            const cachedAssignments = parsed[slotKey];
            if (cachedAssignments?.length) {
              cachedMap[instanceId] = dedupeShiftAssignmentsByVolunteer(cachedAssignments);
            }
          });
          if (Object.keys(cachedMap).length > 0 && fetchSeq === weekAssignmentsFetchSeqRef.current) {
            setWeekAssignments(cachedMap);
          }
        } catch {
          // Ignore invalid cached payloads and continue with live fetch.
        }
      }
    }

    const realInstanceIdToVisibleInstanceId = new Map<number, number>();
    const instanceIds = Array.from(visibleShiftKeys.entries())
      .map(([slotKey, visibleInstanceId]) => {
        const realInstanceId = visibleRealInstanceIdsBySlot[slotKey] ?? null;
        if (!realInstanceId) return null;
        realInstanceIdToVisibleInstanceId.set(realInstanceId, visibleInstanceId);
        return realInstanceId;
      })
      .filter((id): id is number => Boolean(id) && id > 0);
    if (instanceIds.length === 0) {
      if (fetchSeq === weekAssignmentsFetchSeqRef.current && !hasHydratedCurrentAssignments) {
        setWeekAssignments({});
      }
      return;
    }

    const assignmentSelectBase = `
        id,
        shift_instance_id,
        volunteer_id,
        created_at,
        status,
        assignment_role,
        notes,
        volunteer:profiles (
          id,
          full_name,
          preferred_name,
          phone,
          role,
          joined_at
        ),
        shift_instance:shift_instances (
          id,
          starts_at,
          shift_date,
          ends_at,
          template:shift_templates (
            id,
            title
          )
        )
      `;
    const assignmentSelectWithLeadStartedAt = assignmentSelectBase.replace("joined_at", "joined_at,\n          lead_started_at");
    const pageSize = 1000;
    let from = 0;
    const allAssignments: ShiftAssignmentDetail[] = [];
    let assignmentSelect = assignmentSelectWithLeadStartedAt;
    while (true) {
      const { data, error } = await supabase
        .from("shift_assignments")
        .select(assignmentSelect)
        .in("shift_instance_id", instanceIds)
        .in("status", ["active", "pending"])
        .order("created_at", { ascending: true })
        .range(from, from + pageSize - 1);
      if (error || !data) {
        if (assignmentSelect === assignmentSelectWithLeadStartedAt && isMissingLeadStartedAtColumnError(error)) {
          assignmentSelect = assignmentSelectBase;
          from = 0;
          allAssignments.length = 0;
          continue;
        }
        if (fetchSeq === weekAssignmentsFetchSeqRef.current) {
          finishInitialCalendarLoad();
        }
        return;
      }
      allAssignments.push(...(data as unknown as ShiftAssignmentDetail[]));
      if (data.length < pageSize) break;
      from += pageSize;
    }

    const assignmentIdsInView = new Set(allAssignments.map((assignment) => assignment.id));
    const volunteerIdsInView = Array.from(
      new Set(
        allAssignments
          .map((assignment) => {
            const normalizedVolunteer = Array.isArray((assignment as { volunteer?: unknown }).volunteer)
              ? ((((assignment as { volunteer?: unknown }).volunteer ?? null) as unknown as Array<
                  ShiftAssignmentDetail["volunteer"]
                >)?.[0] ?? null)
              : assignment.volunteer;
            return normalizedVolunteer?.id ?? (assignment as ShiftAssignmentDetail & { volunteer_id?: string | null }).volunteer_id ?? null;
          })
          .filter((id): id is string => Boolean(id)),
      ),
    );
    if (volunteerIdsInView.length > 0) {
      const { data: shadowRows } = await supabase
        .from("shift_assignments")
        .select(
          `
          id,
          volunteer_id,
          notes,
          shift_instance:shift_instances (
            shift_date,
            starts_at,
            ends_at
          )
        `,
        )
        .in("volunteer_id", volunteerIdsInView)
        .eq("status", "active")
        .ilike("notes", "Shadow Shift:%");

      const shadowNumbers: Record<string, number> = {};
      const rowsByVolunteer = new Map<
        string,
        Array<{
          id: string;
          volunteer_id: string | null;
          notes: string | null;
          shift_instance:
            | { shift_date: string | null; starts_at: string | null; ends_at: string | null }
            | Array<{ shift_date: string | null; starts_at: string | null; ends_at: string | null }>
            | null;
        }>
      >();
      ((shadowRows ?? []) as Array<{
        id: string;
        volunteer_id: string | null;
        notes: string | null;
        shift_instance:
          | { shift_date: string | null; starts_at: string | null; ends_at: string | null }
          | Array<{ shift_date: string | null; starts_at: string | null; ends_at: string | null }>
          | null;
      }>).forEach((row) => {
        if (!row.volunteer_id || !parseOtherAssignmentNote(row.notes).isShadowShift) return;
        const rows = rowsByVolunteer.get(row.volunteer_id) ?? [];
        rows.push(row);
        rowsByVolunteer.set(row.volunteer_id, rows);
      });
      rowsByVolunteer.forEach((rows) => {
        rows
          .sort((left, right) => {
            const leftShift = Array.isArray(left.shift_instance)
              ? (left.shift_instance[0] ?? null)
              : left.shift_instance;
            const rightShift = Array.isArray(right.shift_instance)
              ? (right.shift_instance[0] ?? null)
              : right.shift_instance;
            const timeDiff = getShadowShiftSortMs(leftShift) - getShadowShiftSortMs(rightShift);
            return timeDiff || left.id.localeCompare(right.id);
          })
          .forEach((row, index) => {
            if (assignmentIdsInView.has(row.id)) {
              shadowNumbers[row.id] = index + 1;
            }
          });
      });
      if (fetchSeq !== weekAssignmentsFetchSeqRef.current) return;
      setShadowShiftNumbersByAssignmentId(shadowNumbers);
    } else {
      if (fetchSeq !== weekAssignmentsFetchSeqRef.current) return;
      setShadowShiftNumbersByAssignmentId({});
    }

    const map: Record<number, ShiftAssignmentDetail[]> = {};
    const cacheMap: Record<string, ShiftAssignmentDetail[]> = {};
    allAssignments.forEach((rawAssignment) => {
      const rawShiftInstanceId =
        (rawAssignment as ShiftAssignmentDetail & { shift_instance_id?: number | null }).shift_instance_id ?? null;
      const fallbackVolunteerId =
        (rawAssignment as ShiftAssignmentDetail & { volunteer_id?: string | null }).volunteer_id ?? null;
      const normalizedVolunteer = Array.isArray((rawAssignment as { volunteer?: unknown }).volunteer)
        ? ((((rawAssignment as { volunteer?: unknown }).volunteer ?? null) as unknown as Array<
            ShiftAssignmentDetail["volunteer"]
          >)?.[0] ?? null)
        : rawAssignment.volunteer;
      const normalizedAssignment = {
        ...rawAssignment,
        volunteer:
          normalizedVolunteer ??
          (fallbackVolunteerId
            ? {
                id: fallbackVolunteerId,
                full_name: "Assigned Volunteer",
                preferred_name: null,
                role: null,
              }
            : null),
        shift_instance: Array.isArray((rawAssignment as { shift_instance?: unknown }).shift_instance)
          ? ((((rawAssignment as { shift_instance?: unknown }).shift_instance ?? null) as unknown as Array<
              ShiftAssignmentDetail["shift_instance"]
            >)?.[0] ?? null)
          : rawAssignment.shift_instance,
      } as ShiftAssignmentDetail;

      const directInstanceId = normalizedAssignment.shift_instance?.id ?? null;
      let targetInstanceId =
        (rawShiftInstanceId ? realInstanceIdToVisibleInstanceId.get(rawShiftInstanceId) : null) ??
        (directInstanceId ? realInstanceIdToVisibleInstanceId.get(directInstanceId) : null) ??
        null;
      if (!targetInstanceId && directInstanceId) {
        const templateId = normalizedAssignment.shift_instance?.template?.id ?? null;
        const dayKey =
          normalizedAssignment.shift_instance?.shift_date ??
          (normalizedAssignment.shift_instance?.starts_at
            ? getDateKey(new Date(normalizedAssignment.shift_instance.starts_at))
            : null);
        if (templateId && dayKey) {
          targetInstanceId = visibleShiftKeys.get(`${templateId}-${dayKey}`) ?? null;
        }
      }
      if (!targetInstanceId) {
        return;
      }
      if (!map[targetInstanceId]) map[targetInstanceId] = [];
      map[targetInstanceId].push(normalizedAssignment);

      const templateId = normalizedAssignment.shift_instance?.template?.id ?? null;
      const dayKey =
        normalizedAssignment.shift_instance?.shift_date ??
        (normalizedAssignment.shift_instance?.starts_at
          ? getDateKey(new Date(normalizedAssignment.shift_instance.starts_at))
          : null);
      if (templateId && dayKey) {
        const slotKey = `${templateId}-${dayKey}`;
        if (!cacheMap[slotKey]) cacheMap[slotKey] = [];
        cacheMap[slotKey].push(normalizedAssignment);
      }
    });

    const dedupedMap = Object.fromEntries(
      Object.entries(map).map(([instanceId, assignments]) => [
        Number(instanceId),
        dedupeShiftAssignmentsByVolunteer(assignments),
      ]),
    );
    const dedupedCacheMap = Object.fromEntries(
      Object.entries(cacheMap).map(([slotKey, assignments]) => [
        slotKey,
        dedupeShiftAssignmentsByVolunteer(assignments),
      ]),
    );

    if (fetchSeq !== weekAssignmentsFetchSeqRef.current) return;
    weekAssignmentsHydratedKeyRef.current = assignmentCacheKey;
    setWeekAssignments(dedupedMap);
    finishInitialCalendarLoad();
    if (typeof window !== "undefined") {
      writeStoredJson(assignmentCacheKey, dedupedCacheMap, [
        WEEK_ASSIGNMENTS_CACHE_PREFIX,
        SHIFT_INSTANCE_CACHE_PREFIX,
      ]);
    }
  }, [finishInitialCalendarLoad, instanceShifts, session.user.id, visibleRealInstanceIdsBySlot]);

  const fetchWeekAppointments = useCallback(async () => {
    const fetchSeq = (weekAppointmentsFetchSeqRef.current += 1);
    if (instanceShifts.length === 0) {
      if (!weekAppointmentsHydratedKeyRef.current) {
        setAppointmentsByShift({});
      }
      setAppointmentsLoading(false);
      return;
    }

    const appointmentsCacheKey = instanceShifts.map((shift) => shift.instanceId).sort((left, right) => left - right).join(",");
    const hasHydratedCurrentAppointments = weekAppointmentsHydratedKeyRef.current === appointmentsCacheKey;
    if (!hasHydratedCurrentAppointments) {
      setAppointmentsLoading(true);
    }
    const instanceIds = instanceShifts.map((shift) => shift.instanceId).filter((id) => id > 0);
    const { data, error } = await fetchWeekAppointmentsByInstanceIds(instanceIds);
    if (fetchSeq !== weekAppointmentsFetchSeqRef.current) return;

    if (error) {
      setAppointmentsMessage(error);
      setAppointmentsLoading(false);
      return;
    }

    weekAppointmentsHydratedKeyRef.current = appointmentsCacheKey;
    setAppointmentsByShift(data);
    setAppointmentsLoading(false);
  }, [instanceShifts]);

  const ensureShiftInstance = useCallback(async (
    shift: ShiftInstance,
    onError: (message: string) => void = setAssignmentsMessage,
  ) => {
    const syncVisibleShiftToRealInstance = (realInstanceId: number) => {
      setInstanceShifts((previous) =>
        previous.map((item) => {
          const sameVirtualSlot =
            item.instanceId === shift.instanceId ||
            (item.templateId === shift.templateId && getDateKey(item.start) === getDateKey(shift.start));
          if (!sameVirtualSlot) return item;
          return {
            ...item,
            id: `${realInstanceId}`,
            instanceId: realInstanceId,
            isVirtual: false,
          };
        }),
      );
    };

    if (!shift.isVirtual && shift.instanceId > 0) {
      return shift.instanceId;
    }

    const shiftDate = getDateKey(shift.start);
    const { data: existing, error: existingError } = await supabase
      .from("shift_instances")
      .select("id")
      .eq("template_id", shift.templateId)
      .eq("shift_date", shiftDate)
      .order("id", { ascending: true })
      .limit(1)
      .maybeSingle();

    if (existingError) {
      onError(existingError.message);
      return null;
    }
    if (existing?.id) {
      syncVisibleShiftToRealInstance(existing.id);
      return existing.id;
    }

    const { data: created, error: createError } = await supabase
      .from("shift_instances")
      .insert({
        template_id: shift.templateId,
        shift_date: shiftDate,
        starts_at: shift.start.toISOString(),
        ends_at: shift.end.toISOString(),
      })
      .select("id")
      .single();

    if (createError || !created?.id) {
      onError(createError?.message ?? "Unable to open this shift yet.");
      return null;
    }

    syncVisibleShiftToRealInstance(created.id as number);
    return created.id as number;
  }, []);

  useEffect(() => {
    fetchWeekAssignments();
  }, [fetchWeekAssignments]);

  useEffect(() => {
    fetchWeekAppointments();
  }, [fetchWeekAppointments]);


  const handleProfileSave = useCallback(async () => {
    if (!displayProfile) return;
    setProfileSaveMessage("");

    if (!profileForm.full_name.trim()) {
      setProfileSaveMessage("Name is required.");
      return;
    }
    if (!profileForm.phone.trim()) {
      setProfileSaveMessage("Phone number is required.");
      return;
    }
    if (!profileForm.joined_at.trim()) {
      setProfileSaveMessage("Joined date is required.");
      return;
    }

    setProfileSaveLoading(true);

    const { data, error } = await supabase
      .from("profiles")
      .update({
        full_name: profileForm.full_name.trim(),
        pronouns: profileForm.pronouns.trim() || null,
        phone: profileForm.phone.trim(),
        joined_at: profileForm.joined_at.trim(),
      })
      .eq("id", session.user.id)
      .select("*")
      .single();

    if (error || !data) {
      setProfileSaveMessage(error?.message ?? "Unable to save profile.");
      setProfileSaveLoading(false);
      return;
    }

    setProfileOverride(data as ProfileRecord);
    setIsEditingProfile(false);
    setProfileSaveLoading(false);
  }, [displayProfile, profileForm, session.user.id]);

  const fetchVolunteers = useCallback(async () => {
    const requestId = ++volunteerDirectoryRequestRef.current;
    setVolunteersLoading(true);
    setVolunteersMessage("");
    const loadProfiles = async (includeActivity: boolean) => {
      const columns = includeActivity
        ? `${VOLUNTEER_PROFILE_COLUMNS}, volunteer_inactive_at`
        : VOLUNTEER_PROFILE_COLUMNS;
      const load = (select: string) => {
        const query = supabase
          .from("profiles")
          .select(select)
          .order("joined_at", { ascending: false, nullsFirst: false });
        return includeActivity && !isAdminAccount ? query.is("volunteer_inactive_at", null) : query;
      };
      const result = await load(`${columns}, lead_started_at`);
      return isMissingLeadStartedAtColumnError(result.error) && !isMissingVolunteerActivityColumnError(result.error)
        ? load(columns)
        : result;
    };
    const [profilesWithActivityResult, recurringResult] = await Promise.all([
      loadProfiles(true),
      supabase.from("recurring_assignments").select("volunteer_id"),
    ]);

    const activityMissing = isMissingVolunteerActivityColumnError(profilesWithActivityResult.error);
    const profilesResult = activityMissing ? await loadProfiles(false) : profilesWithActivityResult;
    if (requestId !== volunteerDirectoryRequestRef.current) return;

    if (profilesResult.error || !profilesResult.data) {
      setVolunteers([]);
      setVolunteerRecurringStatusById({});
      setVolunteersMessage(profilesResult.error?.message ?? "Unable to load volunteers.");
      setVolunteersLoading(false);
      return;
    }

    setDirectoryActivityAvailable(!activityMissing);
    setVolunteers(profilesResult.data as unknown as VolunteerRow[]);
    const recurringRows = recurringResult.data;
    const recurringStatusMap: Record<string, boolean> = {};
    (recurringRows ?? []).forEach((row) => {
      const volunteerId = (row as { volunteer_id?: string | null }).volunteer_id;
      if (!volunteerId) return;
      recurringStatusMap[volunteerId] = true;
    });
    setVolunteerRecurringStatusById(recurringStatusMap);
    setVolunteersLoading(false);
  }, [isAdminAccount]);

  const fetchVolunteerHoursSummary = useCallback(async (volunteerId: string) => {
    // Fetch every page so long-serving volunteers are not capped by the API row limit.
    const fetchAssignments = async () => {
      const rows: VolunteerHoursAssignmentRow[] = [];
      const pageSize = 500;
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabase
          .from("shift_assignments")
          .select(
            `
            id,
            shift_instance:shift_instances (
              id,
              shift_date,
              starts_at,
              ends_at,
              template:shift_templates (
                id,
                title
              )
            )
          `,
          )
          .eq("volunteer_id", volunteerId)
          .eq("status", "active")
          .order("id", { ascending: true })
          .range(offset, offset + pageSize - 1);

        if (error || !data) return { data: null, error };
        rows.push(...(data as unknown as VolunteerHoursAssignmentRow[]));
        if (data.length < pageSize) return { data: rows, error: null };
      }
    };
    const [assignmentsResult, baselineResult, droppedResult] = await Promise.all([
      fetchAssignments(),
      supabase
        .from("volunteer_hour_baselines")
        .select("volunteer_id, baseline_hours, automatic_start_at, updated_at, updated_by")
        .eq("volunteer_id", volunteerId)
        .maybeSingle(),
      supabase
        .from("shift_assignments")
        .select("id", { count: "exact", head: true })
        .eq("volunteer_id", volunteerId)
        .eq("status", "dropped")
        .gte("dropped_at", VOLUNTEER_DROPPED_SHIFTS_TRACKING_START_AT)
        .like("dropped_reason", `${SELF_DROP_REASON_PREFIX}%`)
        .neq("dropped_reason", RECURRING_SHIFT_DELETED_DROP_REASON),
    ]);

    if (assignmentsResult.error || !assignmentsResult.data) {
      throw new Error(assignmentsResult.error?.message ?? "Unable to load volunteer hours.");
    }
    if (
      baselineResult.error &&
      !isMissingVolunteerHourBaselinesTableError(baselineResult.error)
    ) {
      throw new Error(baselineResult.error.message);
    }
    if (droppedResult.error) {
      throw new Error(droppedResult.error.message);
    }

    const baseline = baselineResult.error
      ? null
      : (baselineResult.data as VolunteerHourBaseline | null);
    const baselineHours = Number(baseline?.baseline_hours ?? 0);
    // A saved starting total covers older history. Without one, count all recorded shifts.
    const automaticStartAt = baseline
      ? baseline.automatic_start_at ?? VOLUNTEER_HOURS_AUTOMATIC_START_AT
      : VOLUNTEER_HOURS_HISTORY_START_AT;

    return {
      ...calculateVolunteerHoursSummary(
        assignmentsResult.data,
        baselineHours,
        automaticStartAt,
      ),
      droppedShiftCount: droppedResult.count ?? 0,
    };
  }, []);

  const fetchMyHoursSummary = useCallback(async () => {
    setMyHoursLoading(true);
    setMyHoursMessage("");
    try {
      const summary = await fetchVolunteerHoursSummary(session.user.id);
      setMyHoursSummary(summary);
    } catch (error) {
      setMyHoursSummary(null);
      setMyHoursMessage(error instanceof Error ? error.message : "Unable to load volunteer hours.");
    } finally {
      setMyHoursLoading(false);
    }
  }, [fetchVolunteerHoursSummary, session.user.id]);

  const fetchSelectedVolunteerHoursSummary = useCallback(
    async (volunteer: VolunteerRow) => {
      if (!isAdminAccount) return;
      setSelectedVolunteerHoursLoading(true);
      setSelectedVolunteerHours(null);
      setSelectedVolunteerHoursMessage("");
      try {
        const summary = await fetchVolunteerHoursSummary(volunteer.id);
        setSelectedVolunteerHours(summary);
      } catch (error) {
        setSelectedVolunteerHours(null);
        setSelectedVolunteerHoursMessage(
          error instanceof Error ? error.message : "Unable to load volunteer hours.",
        );
      } finally {
        setSelectedVolunteerHoursLoading(false);
      }
    },
    [fetchVolunteerHoursSummary, isAdminAccount],
  );

  const fetchVolunteerCallOutLogs = useCallback(
    async (volunteerId: string) => {
      if (!isAdminAccount) return;
      setSelectedVolunteerCallOutLogsLoading(true);
      setSelectedVolunteerCallOutLogsMessage("");

      const { data, error } = await fetchShiftCallOutLogsForVolunteer(volunteerId);

      if (error || !data) {
        setSelectedVolunteerCallOutLogs([]);
        setSelectedVolunteerCallOutLogsMessage(
          error && isMissingShiftCallOutLogsTableError(error)
            ? "Call-out log setup is pending. Apply the shift_call_out_logs migration."
            : error?.message ?? "Unable to load call-out log.",
        );
        setSelectedVolunteerCallOutLogsLoading(false);
        return;
      }

      setSelectedVolunteerCallOutLogs(data as unknown as ShiftCallOutLog[]);
      setSelectedVolunteerCallOutLogsLoading(false);
    },
    [isAdminAccount],
  );

  const fetchMyCallOutLogs = useCallback(async () => {
    setMyCallOutLogsLoading(true);
    setMyCallOutLogsMessage("");

    const { data, error } = await fetchShiftCallOutLogsForVolunteer(session.user.id);

    if (error || !data) {
      setMyCallOutLogs([]);
      setMyCallOutLogsMessage(
        error && isMissingShiftCallOutLogsTableError(error)
          ? "Call-out log setup is pending. Apply the shift_call_out_logs migration."
          : error?.message ?? "Unable to load your call-out log.",
      );
      setMyCallOutLogsLoading(false);
      return;
    }

    setMyCallOutLogs(data);
    setMyCallOutLogsLoading(false);
  }, [session.user.id]);

  const handleVolunteerBaselineHoursSave = useCallback(async () => {
    if (!isAdminAccount || !selectedVolunteer) return;
    const nextTotalHours = Number(volunteerBaselineHoursDraft);
    if (!Number.isFinite(nextTotalHours) || nextTotalHours < 0) {
      setSelectedVolunteerHoursMessage("Enter a valid number of total hours.");
      return;
    }
    if (!selectedVolunteerHours || selectedVolunteerHoursLoading) return;
    const automaticHours = selectedVolunteerHours.automaticHours;
    if (nextTotalHours < automaticHours) {
      setSelectedVolunteerHoursMessage(
        `Recorded completed shifts already account for ${formatVolunteerHours(automaticHours)}. Total hours cannot be lower than that.`,
      );
      return;
    }
    const nextBaselineHours = nextTotalHours - automaticHours;

    setVolunteerBaselineHoursSaving(true);
    setSelectedVolunteerHoursMessage("");

    const { error } = await supabase
      .from("volunteer_hour_baselines")
      .upsert(
        {
          volunteer_id: selectedVolunteer.id,
          baseline_hours: nextBaselineHours,
          automatic_start_at: selectedVolunteerHours.automaticStartAt,
          updated_by: session.user.id,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "volunteer_id" },
      );

    if (error) {
      setSelectedVolunteerHoursMessage(
        isMissingVolunteerHourBaselinesTableError(error)
          ? "Run the volunteer_hour_baselines Supabase migration before saving starting hours."
          : error.message,
      );
      setVolunteerBaselineHoursSaving(false);
      return;
    }

    const completedShiftCount = selectedVolunteerHours?.completedShiftCount ?? 0;
    const droppedShiftCount = selectedVolunteerHours?.droppedShiftCount ?? 0;
    const nextSummary = {
      lastAttendedShift: selectedVolunteerHours?.lastAttendedShift ?? null,
      baselineHours: nextBaselineHours,
      automaticHours,
      completedShiftCount,
      droppedShiftCount,
      automaticStartAt: selectedVolunteerHours.automaticStartAt,
      totalHours: nextTotalHours,
      totalShiftCount: nextTotalHours / 2,
    };

    setSelectedVolunteerHours(nextSummary);
    if (selectedVolunteer.id === session.user.id) {
      setMyHoursSummary(nextSummary);
    }
    setIsEditingVolunteerBaselineHours(false);
    setVolunteerBaselineHoursSaving(false);
  }, [
    isAdminAccount,
    selectedVolunteer,
    selectedVolunteerHours,
    selectedVolunteerHoursLoading,
    session.user.id,
    volunteerBaselineHoursDraft,
  ]);

  const handleVolunteerLeadStatusChange = useCallback(
    async (nextRole: Exclude<ProfileRole, "Admin">) => {
      if (!canManageVolunteerLeadStatus || !selectedVolunteer || selectedVolunteer.role === "Admin") return;
      const leadStartedAt = nextRole === "Lead" ? getDateKey(today) : null;

      setVolunteerLeadStatusSaving(true);
      setVolunteerLeadStatusMessage("");

      const { data, error } = await supabase
        .from("profiles")
        .update({
          role: nextRole,
          lead_started_at: leadStartedAt,
        })
        .eq("id", selectedVolunteer.id)
        .select(
          `${VOLUNTEER_PROFILE_COLUMNS}, lead_started_at${volunteerActivityAvailable ? ", volunteer_inactive_at" : ""}`,
        )
        .single();

      if (error || !data) {
        setVolunteerLeadStatusMessage(
          isMissingLeadStartedAtColumnError(error)
            ? "Apply the lead_started_at Supabase migration before changing lead status."
            : error?.message ?? "Unable to update lead status.",
        );
        setVolunteerLeadStatusSaving(false);
        return;
      }

      const updatedVolunteer = data as unknown as VolunteerRow;
      setSelectedVolunteer(updatedVolunteer);
      setVolunteers((current) =>
        current.map((volunteer) => (volunteer.id === updatedVolunteer.id ? updatedVolunteer : volunteer)),
      );
      setWeekAssignments((current) => {
        const next: typeof current = {};
        Object.entries(current).forEach(([instanceId, assignments]) => {
          next[Number(instanceId)] = assignments.map((assignment) =>
            assignment.volunteer?.id === updatedVolunteer.id
              ? {
                  ...assignment,
                  volunteer: {
                    ...assignment.volunteer,
                    role: updatedVolunteer.role,
                    lead_started_at: updatedVolunteer.lead_started_at ?? null,
                  },
                }
              : assignment,
          );
        });
        return next;
      });
      if (updatedVolunteer.id === session.user.id) {
        setProfileOverride(updatedVolunteer);
      }
      setVolunteerLeadStatusMessage(
        nextRole === "Lead"
          ? "Lead status added. New Lead will show for two weeks."
          : "Lead status removed.",
      );
      setVolunteerLeadStatusSaving(false);
    },
    [canManageVolunteerLeadStatus, selectedVolunteer, session.user.id, today, volunteerActivityAvailable],
  );

  const handleVolunteerActivityChange = async () => {
    if (!isAdminAccount || !volunteerActivityAvailable || !selectedVolunteer ||
      selectedVolunteer.role === "Admin" || volunteerActivitySaving) {
      return;
    }
    const volunteerId = selectedVolunteer.id;
    const makeInactive = !selectedVolunteer.volunteer_inactive_at;
    const reason = makeInactive ? volunteerInactivityReason.trim() : "";
    setVolunteerActivitySaving(true);
    setVolunteerActivityMessage("");
    try {
      const { data, error } = await supabase.rpc("set_volunteer_inactive", {
        target_volunteer_id: volunteerId,
        make_inactive: makeInactive,
        ...(reason ? { inactivity_reason: reason } : {}),
      });
      if (error) {
        setVolunteerActivityMessage(error.message);
        return;
      }
      const inactiveAt = data as string | null;
      setVolunteers((current) =>
        current.map((volunteer) =>
          volunteer.id === volunteerId ? { ...volunteer, volunteer_inactive_at: inactiveAt } : volunteer,
        ),
      );
      setSelectedVolunteer((current) =>
        current?.id === volunteerId ? { ...current, volunteer_inactive_at: inactiveAt } : current,
      );
      setVolunteerRoleFilter(inactiveAt ? "Inactive" : "All");
      setVolunteerInactivityReason("");
      setShowAddRecurring(false);
      setRecurringEditId(null);
    } catch {
      setVolunteerActivityMessage("Unable to change volunteer status. Please try again.");
    } finally {
      setVolunteerActivitySaving(false);
    }
  };

  useEffect(() => {
    if (!showAssignVolunteer) return;
    fetchVolunteers();
  }, [showAssignVolunteer, fetchVolunteers]);

  const handleSignOut = useCallback(async () => {
    await signOutSafely();
    if (typeof window !== "undefined") {
      window.location.assign("/signin");
    }
  }, []);

  const fetchVolunteerRecurring = useCallback(async (volunteerId: string) => {
    setRecurringLoading(true);
    setRecurringMessage("");
    const { data, error } = await supabase
      .from("recurring_assignments")
      .select(
        `
        id,
        volunteer_id,
        template_id,
        starts_on,
        ends_on,
        byday,
        repeat_interval_weeks,
        template:shift_templates (
          id,
          title
        )
      `,
      )
      .eq("volunteer_id", volunteerId)
      .order("starts_on", { ascending: true });

    if (error || !data) {
      setVolunteerRecurring([]);
      setRecurringMessage(error?.message ?? "Unable to load recurring shifts.");
      setRecurringLoading(false);
      return;
    }

    setVolunteerRecurring(data as unknown as RecurringAssignment[]);
    setRecurringLoading(false);
  }, []);

  const fetchPersonalAssignments = useCallback(async () => {
    const rangeStart = new Date();
    const rangeEnd = addMonths(rangeStart, 12);
    const { data, error } = await supabase
      .from("shift_assignments")
      .select(
        `
        shift_instance:shift_instances (
          shift_date,
          starts_at,
          template_id
        )
      `,
      )
      .eq("volunteer_id", session.user.id)
      .eq("status", "active")
      .or(
        `starts_at.gte.${rangeStart.toISOString()},starts_at.lt.${rangeEnd.toISOString()},shift_date.gte.${getDateKey(
          rangeStart,
        )},shift_date.lt.${getDateKey(rangeEnd)}`,
        { foreignTable: "shift_instances" },
      );

    if (error || !data) {
      setPersonalShiftKeys(new Set());
      return;
    }

    const keys = new Set<string>();
    (data as unknown as { shift_instance: PersonalAssignment | null }[]).forEach((row) => {
      const instance = row.shift_instance;
      if (!instance || !instance.template_id) return;
      let date: Date | null = null;
      if (instance.shift_date) {
        date = parseDateOnly(instance.shift_date);
      } else if (instance.starts_at) {
        const parsed = new Date(instance.starts_at);
        if (!Number.isNaN(parsed.getTime())) {
          date = parsed;
        }
      }
      if (!date) return;
      keys.add(`${getDateKey(date)}-${instance.template_id}`);
    });
    setPersonalShiftKeys(keys);
  }, [session.user.id]);

  const fetchMyRecurring = useCallback(async () => {
    const { data, error } = await supabase
      .from("recurring_assignments")
      .select("id, volunteer_id, template_id, starts_on, ends_on, byday, repeat_interval_weeks")
      .eq("volunteer_id", session.user.id);

    if (error || !data) {
      setMyRecurring([]);
      return;
    }

    setMyRecurring(data as unknown as RecurringAssignment[]);
  }, [session.user.id]);

  useEffect(() => {
    fetchPersonalAssignments();
  }, [fetchPersonalAssignments]);

  useEffect(() => {
    fetchMyRecurring();
  }, [fetchMyRecurring]);

  const fetchMyShifts = useCallback(async () => {
    setAssignmentsLoading(true);
    setAssignmentsMessage("");
    const rangeStart = getWeekStart(startOfDay(new Date()), true);
    const rangeEnd = addDays(rangeStart, 7);
    const rangeStartDate = getDateKey(rangeStart);
    const rangeEndDate = getDateKey(rangeEnd);

    const { data, error } = await supabase
      .from("shift_assignments")
      .select(
        `
        id,
        status,
        assignment_role,
        shift_instance:shift_instances (
          id,
          shift_date,
          starts_at,
          ends_at,
          notes,
          template:shift_templates (
            id,
            title
          )
        )
      `,
      )
      .eq("volunteer_id", session.user.id)
      .eq("status", "active")
      .or(
        `starts_at.gte.${rangeStart.toISOString()},starts_at.lt.${rangeEnd.toISOString()},shift_date.gte.${rangeStartDate},shift_date.lt.${rangeEndDate}`,
        { foreignTable: "shift_instances" },
      )
      .order("starts_at", { ascending: true, foreignTable: "shift_instances" });

    if (!data || error) {
      setAssignments([]);
      setAssignmentsMessage(error?.message ?? "");
    } else {
      const sorted = ((data as unknown as ShiftAssignment[]) ?? [])
        .filter((assignment) => {
          const instance = assignment.shift_instance;
          if (!instance) return false;
          let date: Date | null = null;
          if (instance.shift_date) {
            date = parseDateOnly(instance.shift_date);
          } else if (instance.starts_at) {
            const parsed = new Date(instance.starts_at);
            if (!Number.isNaN(parsed.getTime())) {
              date = parsed;
            }
          }
          if (!date) return false;
          const dayStart = startOfDay(date);
          return dayStart >= rangeStart && dayStart < rangeEnd;
        })
        .sort((left, right) => {
          const leftDate = left.shift_instance?.shift_date ?? "";
          const rightDate = right.shift_instance?.shift_date ?? "";
          if (leftDate && rightDate && leftDate !== rightDate) {
            return leftDate.localeCompare(rightDate);
          }
          const leftValue =
            left.shift_instance?.starts_at ??
            `${left.shift_instance?.shift_date ?? ""}T00:00:00`;
          const rightValue =
            right.shift_instance?.starts_at ??
            `${right.shift_instance?.shift_date ?? ""}T00:00:00`;
          const leftMs = Date.parse(leftValue);
          const rightMs = Date.parse(rightValue);
          if (Number.isNaN(leftMs) || Number.isNaN(rightMs)) {
            return leftValue.localeCompare(rightValue);
          }
          return leftMs - rightMs;
        });
      setAssignments(sorted);
    }

    setAssignmentsLoading(false);
  }, [session.user.id]);

  const getRecurringIntervalWeeks = useCallback(
    (recurring: Pick<RecurringAssignment, "repeat_interval_weeks"> | null | undefined) =>
      recurring?.repeat_interval_weeks === 2 ? 2 : 1,
    [],
  );

  const matchesRecurringWeek = useCallback(
    (
      dateValue: string | null | undefined,
      startsOn: string,
      repeatIntervalWeeks: number | null | undefined,
    ) => {
      const intervalWeeks = repeatIntervalWeeks === 2 ? 2 : 1;
      if (intervalWeeks === 1) return true;
      const anchor = parseDateOnly(startsOn);
      const candidate = dateValue
        ? dateValue.includes("T")
          ? new Date(dateValue)
          : parseDateOnly(dateValue)
        : null;
      if (!anchor || !candidate || Number.isNaN(candidate.getTime())) return false;
      const dayDiff = diffInDays(startOfDay(anchor), startOfDay(candidate));
      if (dayDiff < 0) return false;
      return Math.floor(dayDiff / 7) % intervalWeeks === 0;
    },
    [],
  );

  const syncRecurringAssignmentsForward = useCallback(async () => {
    if (!isAdminAccount || templates.length === 0) return;

    const { data: recurringRows, error: recurringError } = await supabase
      .from("recurring_assignments")
      .select("id, volunteer_id, template_id, starts_on, ends_on, byday, repeat_interval_weeks");

    if (recurringError || !recurringRows || recurringRows.length === 0) {
      if (recurringError && import.meta.env.DEV) {
        console.warn("Unable to load recurring assignments for continuation", recurringError.message);
      }
      return;
    }

    const recurringAssignments = recurringRows as unknown as RecurringAssignment[];
    const volunteerIds = Array.from(
      new Set(recurringAssignments.map((row) => row.volunteer_id).filter(Boolean)),
    );
    if (volunteerIds.length === 0) return;

    const profileQuery = supabase
      .from("profiles")
      .select("id, role")
      .in("id", volunteerIds);
    const { data: profileRows, error: profilesError } = await (
      volunteerActivityAvailable ? profileQuery.is("volunteer_inactive_at", null) : profileQuery
    );

    if (profilesError) {
      if (import.meta.env.DEV) {
        console.warn("Unable to load recurring volunteer roles", profilesError.message);
      }
      return;
    }

    const roleByVolunteerId = new Map(
      ((profileRows ?? []) as Pick<VolunteerRow, "id" | "role">[]).map((row) => [row.id, row.role]),
    );
    const templateById = new Map(templates.map((template) => [template.id, template]));
    const todayKey = getDateKey(today);
    const horizonKey = getDateKey(addMonths(today, 12));
    const targetByTemplate = new Map<string, Set<string>>();
    const assignmentTargets: {
      recurring: RecurringAssignment;
      dayKey: string;
      assignment_role: "lead" | "regular";
    }[] = [];

    recurringAssignments.forEach((recurring) => {
      if (!roleByVolunteerId.has(recurring.volunteer_id)) return;
      const template = templateById.get(recurring.template_id);
      if (!template || template.is_active === false) return;
      const startsOn = parseDateOnly(recurring.starts_on);
      if (!startsOn) return;
      const endsOn = recurring.ends_on ? parseDateOnly(recurring.ends_on) : parseDateOnly(horizonKey);
      if (!endsOn) return;

      const rangeStart = startsOn > today ? startsOn : parseDateOnly(todayKey);
      const rangeEnd = endsOn < (parseDateOnly(horizonKey) ?? endsOn) ? endsOn : parseDateOnly(horizonKey);
      if (!rangeStart || !rangeEnd || rangeStart > rangeEnd) return;

      const allowedDays = recurring.byday ?? [];
      const repeatIntervalWeeks = getRecurringIntervalWeeks(recurring);
      const assignmentRole = roleByVolunteerId.get(recurring.volunteer_id) === "Lead" ? "lead" : "regular";
      let cursor: Date | null = rangeStart;
      while (cursor && cursor <= rangeEnd) {
        const dayKey = getDateKey(cursor);
        if (RECURRING_ASSIGNMENT_BLACKOUT_DATES.has(dayKey)) {
          cursor = addDays(cursor, 1);
          continue;
        }
        const dayCode = getDayCode(dayKey);
        const matchesDay = allowedDays.length === 0 || (dayCode ? allowedDays.includes(dayCode) : false);
        if (matchesDay && matchesRecurringWeek(dayKey, recurring.starts_on, repeatIntervalWeeks)) {
          if (!targetByTemplate.has(recurring.template_id)) {
            targetByTemplate.set(recurring.template_id, new Set());
          }
          targetByTemplate.get(recurring.template_id)?.add(dayKey);
          assignmentTargets.push({ recurring, dayKey, assignment_role: assignmentRole });
        }
        cursor = addDays(cursor, 1);
      }
    });

    if (assignmentTargets.length === 0) return;

    const templateIds = Array.from(targetByTemplate.keys());
    const startIso = new Date(`${todayKey}T00:00:00`).toISOString();
    const horizonEndExclusive = addDays(parseDateOnly(horizonKey) ?? today, 1).toISOString();
    const { data: existingInstances, error: instancesError } = await supabase
      .from("shift_instances")
      .select("id, template_id, shift_date, starts_at")
      .in("template_id", templateIds)
      .or(
        `starts_at.gte.${startIso},starts_at.lt.${horizonEndExclusive},shift_date.gte.${todayKey},shift_date.lte.${horizonKey}`,
      );

    if (instancesError) {
      if (import.meta.env.DEV) {
        console.warn("Unable to load recurring shift instances", instancesError.message);
      }
      return;
    }

    type ExistingInstance = {
      id: number;
      template_id: string;
      shift_date: string | null;
      starts_at: string | null;
    };
    let instancesForRange = ((existingInstances ?? []) as ExistingInstance[]).filter((instance) => {
      const dayKey = instance.shift_date ?? (instance.starts_at ? getDateKey(new Date(instance.starts_at)) : null);
      return Boolean(dayKey && targetByTemplate.get(instance.template_id)?.has(dayKey));
    });
    const existingSlotKeys = new Set(
      instancesForRange
        .map((instance) => {
          const dayKey = instance.shift_date ?? (instance.starts_at ? getDateKey(new Date(instance.starts_at)) : null);
          return dayKey ? `${instance.template_id}:${dayKey}` : null;
        })
        .filter((slotKey): slotKey is string => Boolean(slotKey)),
    );
    const instanceRowsToInsert: {
      template_id: string;
      shift_date: string;
      starts_at: string;
      ends_at: string;
    }[] = [];

    targetByTemplate.forEach((dayKeys, templateId) => {
      const template = templateById.get(templateId);
      if (!template) return;
      dayKeys.forEach((dayKey) => {
        if (existingSlotKeys.has(`${templateId}:${dayKey}`)) return;
        const day = parseDateOnly(dayKey);
        if (!day) return;
        const startsAt = toIsoForDateAndTime(day, resolveTemplateStartTime(template));
        const endsAt = toIsoForDateAndTime(day, resolveTemplateEndTime(template));
        if (!startsAt || !endsAt) return;
        existingSlotKeys.add(`${templateId}:${dayKey}`);
        instanceRowsToInsert.push({
          template_id: templateId,
          shift_date: dayKey,
          starts_at: startsAt,
          ends_at: endsAt,
        });
      });
    });

    if (instanceRowsToInsert.length > 0) {
      const { data: insertedInstances, error: insertError } = await supabase
        .from("shift_instances")
        .upsert(instanceRowsToInsert, { onConflict: "template_id,shift_date" })
        .select("id, template_id, shift_date, starts_at");

      if (insertError) {
        if (import.meta.env.DEV) {
          console.warn("Unable to create recurring shift instances", insertError.message);
        }
        return;
      }
      instancesForRange = [...instancesForRange, ...((insertedInstances ?? []) as ExistingInstance[])];
    }

    const instanceIdBySlot = new Map<string, number>();
    instancesForRange.forEach((instance) => {
      const dayKey = instance.shift_date ?? (instance.starts_at ? getDateKey(new Date(instance.starts_at)) : null);
      if (!dayKey) return;
      instanceIdBySlot.set(`${instance.template_id}:${dayKey}`, instance.id);
    });

    const targetShiftInstanceIds = Array.from(new Set(Array.from(instanceIdBySlot.values())));
    const existingAssignmentKeys = new Set<string>();
    if (targetShiftInstanceIds.length > 0) {
      const { data: existingAssignments, error: existingAssignmentsError } = await supabase
        .from("shift_assignments")
        .select("shift_instance_id, volunteer_id")
        .in("shift_instance_id", targetShiftInstanceIds)
        .in("volunteer_id", volunteerIds);

      if (existingAssignmentsError) {
        if (import.meta.env.DEV) {
          console.warn("Unable to load existing recurring assignments", existingAssignmentsError.message);
        }
        return;
      }

      ((existingAssignments ?? []) as Array<{ shift_instance_id: number | null; volunteer_id: string | null }>)
        .forEach((assignment) => {
          if (!assignment.shift_instance_id || !assignment.volunteer_id) return;
          existingAssignmentKeys.add(`${assignment.shift_instance_id}:${assignment.volunteer_id}`);
        });
    }

    const assignmentRowsBySlot = new Map<
      string,
      {
        shift_instance_id: number;
        volunteer_id: string;
        status: "active";
        assignment_role: "lead" | "regular";
        dropped_at: null;
        dropped_reason: string;
      }
    >();
    assignmentTargets.forEach((target) => {
      const shiftInstanceId = instanceIdBySlot.get(`${target.recurring.template_id}:${target.dayKey}`);
      if (!shiftInstanceId) return;
      const assignmentKey = `${shiftInstanceId}:${target.recurring.volunteer_id}`;
      if (existingAssignmentKeys.has(assignmentKey)) return;
      assignmentRowsBySlot.set(assignmentKey, {
        shift_instance_id: shiftInstanceId,
        volunteer_id: target.recurring.volunteer_id,
        status: "active",
        assignment_role: target.assignment_role,
        dropped_at: null,
        dropped_reason: RECURRING_SHIFT_CONTINUED_REASON,
      });
    });
    const assignmentRows = Array.from(assignmentRowsBySlot.values());

    for (let index = 0; index < assignmentRows.length; index += 500) {
      const chunk = assignmentRows.slice(index, index + 500);
      const { error: assignmentError } = await supabase
        .from("shift_assignments")
        .upsert(chunk, { onConflict: "shift_instance_id,volunteer_id", ignoreDuplicates: true });
      if (assignmentError) {
        if (import.meta.env.DEV) {
          console.warn("Unable to continue recurring shift assignments", assignmentError.message);
        }
        return;
      }
    }

    setShiftInstancesRefreshToken((value) => value + 1);
    fetchMyShifts();
    fetchWeekAssignments();
    fetchPersonalAssignments();
  }, [
    isAdminAccount,
    volunteerActivityAvailable,
    templates,
    today,
    getRecurringIntervalWeeks,
    matchesRecurringWeek,
    fetchMyShifts,
    fetchWeekAssignments,
    fetchPersonalAssignments,
  ]);

  useEffect(() => {
    if (recurringContinuationSyncedRef.current || !isAdminAccount || templates.length === 0) return;
    recurringContinuationSyncedRef.current = true;
    void syncRecurringAssignmentsForward();
  }, [isAdminAccount, templates.length, syncRecurringAssignmentsForward]);

  const handleRecurringSave = useCallback(async () => {
    if (!isAdminAccount) {
      setRecurringMessage("Only admins can add or edit recurring shifts.");
      return;
    }
    if (!selectedVolunteer || selectedVolunteer.volunteer_inactive_at) return;
    setRecurringMessage("");
    if (!recurringForm.templateId) {
      setRecurringMessage("Select a shift template.");
      return;
    }
    if (!recurringForm.startsOn) {
      setRecurringMessage("Start date is required.");
      return;
    }
    if (recurringDays.length === 0) {
      setRecurringMessage("Select at least one weekday.");
      return;
    }

    setRecurringSaving(true);

    const rangeStart = recurringForm.startsOn;
    const rangeEnd = recurringForm.endsOn || getDateKey(addMonths(today, 12));
    const startIso = new Date(`${rangeStart}T00:00:00`).toISOString();
    const endDate = parseDateOnly(rangeEnd) ?? new Date();
    const endExclusive = addDays(endDate, 1).toISOString();

    const { data: instances, error: instanceError } = await supabase
      .from("shift_instances")
      .select("id, shift_date, starts_at")
      .eq("template_id", recurringForm.templateId)
      .or(
        `starts_at.gte.${startIso},starts_at.lt.${endExclusive},shift_date.gte.${rangeStart},shift_date.lte.${rangeEnd}`,
      );

    if (instanceError) {
      setRecurringMessage(instanceError.message);
      setRecurringSaving(false);
      return;
    }

    const allowedDays = recurringDays;
    const repeatIntervalWeeks = Number(recurringForm.repeatEveryWeeks) === 2 ? 2 : 1;
    const targetDateKeys: string[] = [];
    let cursor = parseDateOnly(rangeStart);
    const endCursor = parseDateOnly(rangeEnd);
    while (cursor && endCursor && cursor.getTime() <= endCursor.getTime()) {
      const dayKey = getDateKey(cursor);
      if (RECURRING_ASSIGNMENT_BLACKOUT_DATES.has(dayKey)) {
        cursor = addDays(cursor, 1);
        continue;
      }
      const dayCode = getDayCode(dayKey);
      const matchesDay = allowedDays.length === 0 || (dayCode ? allowedDays.includes(dayCode) : false);
      if (
        matchesDay &&
        matchesRecurringWeek(dayKey, recurringForm.startsOn, repeatIntervalWeeks)
      ) {
        targetDateKeys.push(dayKey);
      }
      cursor = addDays(cursor, 1);
    }

    let instancesForRange = instances ?? [];
    const selectedTemplate = templates.find((template) => template.id === recurringForm.templateId);
    if (selectedTemplate && targetDateKeys.length > 0) {
      const targetDateKeySet = new Set(targetDateKeys);
      const existingByDay = new Map<string, { id: number; shift_date: string | null; starts_at: string | null }>();
      instancesForRange.forEach((instance) => {
        const dayKey = instance.shift_date
          ? instance.shift_date
          : instance.starts_at
            ? (() => {
                const parsed = new Date(instance.starts_at);
                return Number.isNaN(parsed.getTime()) ? null : getDateKey(parsed);
              })()
            : null;
        if (!dayKey || !targetDateKeySet.has(dayKey) || existingByDay.has(dayKey)) return;
        existingByDay.set(dayKey, instance);
      });

      const rowsToInsert: {
        template_id: string;
        shift_date: string;
        starts_at: string;
        ends_at: string;
      }[] = [];

      targetDateKeys.forEach((dayKey) => {
        if (existingByDay.has(dayKey)) return;
        const dayDate = parseDateOnly(dayKey);
        if (!dayDate) return;
        const startsAt = toIsoForDateAndTime(dayDate, resolveTemplateStartTime(selectedTemplate));
        const endsAt = toIsoForDateAndTime(dayDate, resolveTemplateEndTime(selectedTemplate));
        if (!startsAt || !endsAt) return;
        rowsToInsert.push({
          template_id: recurringForm.templateId,
          shift_date: dayKey,
          starts_at: startsAt,
          ends_at: endsAt,
        });
      });

      if (rowsToInsert.length > 0) {
        const { data: insertedInstances, error: insertInstanceError } = await supabase
          .from("shift_instances")
          .upsert(rowsToInsert, { onConflict: "template_id,shift_date" })
          .select("id, shift_date, starts_at");
        if (insertInstanceError) {
          setRecurringMessage(insertInstanceError.message);
          setRecurringSaving(false);
          return;
        }
        if (insertedInstances && insertedInstances.length > 0) {
          instancesForRange = [...instancesForRange, ...insertedInstances];
        }
      }
    }

    const targetDateKeySet = new Set(targetDateKeys);
    if (targetDateKeys.length > 0) {
      const { data: targetInstances, error: targetInstancesError } = await supabase
        .from("shift_instances")
        .select("id, shift_date, starts_at")
        .eq("template_id", recurringForm.templateId)
        .or(
          `starts_at.gte.${startIso},starts_at.lt.${endExclusive},shift_date.gte.${rangeStart},shift_date.lte.${rangeEnd}`,
        );
      if (targetInstancesError) {
        setRecurringMessage(targetInstancesError.message);
        setRecurringSaving(false);
        return;
      }
      if (targetInstances) {
        instancesForRange = targetInstances;
      }
    }

    const filteredInstances = instancesForRange.filter((instance) => {
      const dayKey = instance.shift_date
        ? instance.shift_date
        : instance.starts_at
          ? (() => {
              const parsed = new Date(instance.starts_at);
              return Number.isNaN(parsed.getTime()) ? null : getDateKey(parsed);
            })()
          : null;
      return Boolean(dayKey && targetDateKeySet.has(dayKey));
    });

    if (recurringEditId) {
      const targetRecurring = volunteerRecurring.find((item) => item.id === recurringEditId);
      if (!targetRecurring) {
        setRecurringMessage("Recurring shift not found.");
        setRecurringSaving(false);
        return;
      }

      const oldRangeStart = targetRecurring.starts_on;
      const oldRangeEnd = targetRecurring.ends_on || getDateKey(addMonths(today, 12));
      const oldStartIso = new Date(`${oldRangeStart}T00:00:00`).toISOString();
      const oldEndDate = parseDateOnly(oldRangeEnd) ?? new Date();
      const oldEndExclusive = addDays(oldEndDate, 1).toISOString();

      const { data: oldInstances, error: oldInstancesError } = await supabase
        .from("shift_instances")
        .select("id, shift_date, starts_at")
        .eq("template_id", targetRecurring.template_id)
        .or(
          `starts_at.gte.${oldStartIso},starts_at.lt.${oldEndExclusive},shift_date.gte.${oldRangeStart},shift_date.lte.${oldRangeEnd}`,
        );

      if (oldInstancesError) {
        setRecurringMessage(oldInstancesError.message);
        setRecurringSaving(false);
        return;
      }

      const oldRepeatIntervalWeeks = getRecurringIntervalWeeks(targetRecurring);
      const oldAllowedDays = targetRecurring.byday ?? [];
      const nextInstanceIds = new Set(filteredInstances.map((item) => item.id));
      const oldInstanceIds = (oldInstances ?? [])
        .filter((item) => {
          const dayCode = getDayCode(item.shift_date ?? item.starts_at ?? undefined);
          if (oldAllowedDays.length > 0 && (!dayCode || !oldAllowedDays.includes(dayCode))) {
            return false;
          }
          return matchesRecurringWeek(
            item.shift_date ?? item.starts_at ?? undefined,
            targetRecurring.starts_on,
            oldRepeatIntervalWeeks,
          );
        })
        .filter((item) => !nextInstanceIds.has(item.id))
        .map((item) => item.id);
      if (oldInstanceIds.length > 0) {
        const { error: oldAssignmentDeleteError } = await supabase
          .from("shift_assignments")
          .update({
            status: "dropped",
            dropped_at: new Date().toISOString(),
            dropped_reason: RECURRING_SHIFT_CHANGED_DROP_REASON,
          })
          .eq("volunteer_id", selectedVolunteer.id)
          .in("shift_instance_id", oldInstanceIds)
          .eq("status", "active")
          .in("dropped_reason", [
            RECURRING_SHIFT_ADDED_REASON,
            RECURRING_SHIFT_CONTINUED_REASON,
          ]);
        if (oldAssignmentDeleteError) {
          setRecurringMessage(oldAssignmentDeleteError.message);
          setRecurringSaving(false);
          return;
        }
      }

      const { error: updateRecurringError } = await supabase
        .from("recurring_assignments")
        .update({
          template_id: recurringForm.templateId,
          starts_on: recurringForm.startsOn,
          ends_on: recurringForm.endsOn || null,
          byday: recurringDays,
          repeat_interval_weeks: repeatIntervalWeeks,
        })
        .eq("id", recurringEditId)
        .eq("volunteer_id", selectedVolunteer.id);

      if (updateRecurringError) {
        setRecurringMessage(updateRecurringError.message);
        setRecurringSaving(false);
        return;
      }
    } else {
      const { data, error } = await supabase
        .from("recurring_assignments")
        .insert({
          volunteer_id: selectedVolunteer.id,
          template_id: recurringForm.templateId,
          starts_on: recurringForm.startsOn,
          ends_on: recurringForm.endsOn || null,
          byday: recurringDays,
          repeat_interval_weeks: repeatIntervalWeeks,
        })
        .select("*")
        .single();

      if (error || !data) {
        setRecurringMessage(error?.message ?? "Unable to save recurring shifts.");
        setRecurringSaving(false);
        return;
      }
    }

    if (filteredInstances.length > 0) {
      const assignmentRole = selectedVolunteer.role === "Lead" ? "lead" : "regular";
      let assignedCount = 0;
      let skippedFullCount = 0;
      let skippedExistingCount = 0;
      const assignmentErrors: string[] = [];

      for (const instance of filteredInstances) {
        const { data: existingAssignment, error: existingAssignmentError } = await supabase
          .from("shift_assignments")
          .select("id,status,dropped_reason")
          .eq("shift_instance_id", instance.id)
          .eq("volunteer_id", selectedVolunteer.id)
          .maybeSingle();

        if (existingAssignmentError) {
          assignmentErrors.push(existingAssignmentError.message);
          continue;
        }

        if (existingAssignment?.id) {
          skippedExistingCount += 1;
          continue;
        }

        const { data: savedAssignment, error: assignmentError } = await supabase
          .from("shift_assignments")
          .insert({
              shift_instance_id: instance.id,
              volunteer_id: selectedVolunteer.id,
              status: "active",
              assignment_role: assignmentRole,
              dropped_at: null,
              dropped_reason: RECURRING_SHIFT_ADDED_REASON,
            })
          .select("id")
          .maybeSingle();

        if (!assignmentError) {
          if (savedAssignment?.id) {
            assignedCount += 1;
          } else {
            skippedExistingCount += 1;
          }
          continue;
        }

        if (assignmentError.message.toLowerCase().includes("shift is full")) {
          skippedFullCount += 1;
          continue;
        }

        assignmentErrors.push(assignmentError.message);
      }

      if (assignmentErrors.length > 0) {
        setRecurringMessage(
          `Recurring shifts saved, but some assignments failed: ${assignmentErrors.join(" | ")}`,
        );
      } else if (skippedFullCount > 0 || skippedExistingCount > 0) {
        const assignedLabel =
          assignedCount > 0
            ? `${assignedCount} shift${assignedCount === 1 ? "" : "s"} added`
            : "no shifts added yet";
        const skippedParts = [
          skippedFullCount > 0
            ? `${skippedFullCount} full shift${skippedFullCount === 1 ? " was" : "s were"} skipped`
            : null,
          skippedExistingCount > 0
            ? `${skippedExistingCount} existing shift${skippedExistingCount === 1 ? " was" : "s were"} left unchanged`
            : null,
        ].filter((value): value is string => Boolean(value));
        setRecurringMessage(
          `Recurring shifts saved. ${assignedLabel}; ${skippedParts.join("; ")}.`,
        );
      }
    } else {
      setRecurringMessage("Recurring pattern saved. No matching shift dates were found yet.");
    }

    if (!recurringEditId) {
      const recurringPushError = await sendAdminPush({
        title: "Recurring shifts created",
        body: `${selectedVolunteer.preferred_name || selectedVolunteer.full_name || "A volunteer"} had recurring shifts created.`,
      });
      if (recurringPushError) {
        setRecurringMessage((previous) =>
          previous
            ? `${previous} Admin push notification failed: ${recurringPushError}`
            : `Recurring shifts saved, but admin push notification failed: ${recurringPushError}`,
        );
      }
    }
    void fetchNotificationsRef.current();

    setRecurringForm({ templateId: "", startsOn: "", endsOn: "", repeatEveryWeeks: "1" });
    setRecurringDays([]);
    setRecurringEditId(null);
    setShowAddRecurring(false);
    setRecurringSaving(false);
    setShiftInstancesRefreshToken((value) => value + 1);
    fetchVolunteerRecurring(selectedVolunteer.id);
    fetchMyShifts();
    fetchWeekAssignments();
  }, [
    isAdminAccount,
    selectedVolunteer,
    recurringEditId,
    volunteerRecurring,
    recurringForm,
    recurringDays,
    today,
    templates,
    fetchVolunteerRecurring,
    fetchMyShifts,
    fetchWeekAssignments,
    getRecurringIntervalWeeks,
    matchesRecurringWeek,
  ]);

  const handleRecurringDelete = useCallback(
    async (recurringId: string) => {
      if (!isAdminAccount) {
        setRecurringMessage("Only admins can delete recurring shifts.");
        return;
      }
      if (!selectedVolunteer) return;
      setRecurringMessage("");
      setRecurringDeleteId(recurringId);
      const target = volunteerRecurring.find((item) => item.id === recurringId);
      if (!target) {
        setRecurringMessage("Recurring shift not found.");
        setRecurringDeleteId(null);
        return;
      }
      setVolunteerRecurring((prev) => prev.filter((item) => item.id !== recurringId));

      const rangeStart = target.starts_on;
      const rangeEnd = target.ends_on || getDateKey(addMonths(today, 12));
      const startIso = new Date(`${rangeStart}T00:00:00`).toISOString();
      const endDate = parseDateOnly(rangeEnd) ?? new Date();
      const endExclusive = addDays(endDate, 1).toISOString();

      const { data: instances, error: instanceError } = await supabase
        .from("shift_instances")
        .select("id, shift_date, starts_at")
        .eq("template_id", target.template_id)
        .or(
          `starts_at.gte.${startIso},starts_at.lt.${endExclusive},shift_date.gte.${rangeStart},shift_date.lte.${rangeEnd}`,
        );

      if (instanceError) {
        setRecurringMessage(instanceError.message);
        setRecurringDeleteId(null);
        return;
      }

      const targetRepeatIntervalWeeks = getRecurringIntervalWeeks(target);
      const targetAllowedDays = target.byday ?? [];
      const instanceIds = (instances ?? [])
        .filter((item) => {
          const dayCode = getDayCode(item.shift_date ?? item.starts_at ?? undefined);
          if (targetAllowedDays.length > 0 && (!dayCode || !targetAllowedDays.includes(dayCode))) {
            return false;
          }
          return matchesRecurringWeek(
            item.shift_date ?? item.starts_at ?? undefined,
            target.starts_on,
            targetRepeatIntervalWeeks,
          );
        })
        .map((item) => item.id);
      if (instanceIds.length > 0) {
        const { error: assignmentError } = await supabase
          .from("shift_assignments")
          .update({
            status: "dropped",
            dropped_at: new Date().toISOString(),
            dropped_reason: RECURRING_SHIFT_DELETED_DROP_REASON,
          })
          .eq("volunteer_id", selectedVolunteer.id)
          .in("shift_instance_id", instanceIds)
          .eq("status", "active")
          .in("dropped_reason", [
            RECURRING_SHIFT_ADDED_REASON,
            RECURRING_SHIFT_CONTINUED_REASON,
          ]);

        if (assignmentError) {
          setRecurringMessage(assignmentError.message);
          setRecurringDeleteId(null);
          return;
        }
      }

      const { error } = await supabase
        .from("recurring_assignments")
        .delete()
        .eq("id", recurringId);

      if (error) {
        setRecurringMessage(error.message);
        setRecurringDeleteId(null);
        fetchVolunteerRecurring(selectedVolunteer.id);
        return;
      }

      const recurringDeletePushError = await sendAdminPush({
        title: "Recurring shifts removed",
        body: `${selectedVolunteer.preferred_name || selectedVolunteer.full_name || "A volunteer"} had recurring shifts removed.`,
      });
      if (recurringDeletePushError) {
        setRecurringMessage(
          `Recurring shift deleted, but admin push notification failed: ${recurringDeletePushError}`,
        );
      }
      void fetchNotificationsRef.current();

      setRecurringDeleteId(null);
      if (recurringEditId === recurringId) {
        setRecurringEditId(null);
        setRecurringForm({ templateId: "", startsOn: "", endsOn: "", repeatEveryWeeks: "1" });
        setRecurringDays([]);
        setShowAddRecurring(false);
      }
      setShiftInstancesRefreshToken((value) => value + 1);
      fetchVolunteerRecurring(selectedVolunteer.id);
      fetchMyShifts();
      fetchWeekAssignments();
    },
    [
      isAdminAccount,
      selectedVolunteer,
      recurringEditId,
      volunteerRecurring,
      today,
      fetchVolunteerRecurring,
      fetchMyShifts,
      fetchWeekAssignments,
      getRecurringIntervalWeeks,
      matchesRecurringWeek,
    ],
  );

  const handleRecurringEdit = useCallback((recurring: RecurringAssignment) => {
    if (!isAdminAccount) {
      setRecurringMessage("Only admins can edit recurring shifts.");
      return;
    }
    setRecurringEditId(recurring.id);
    setRecurringForm({
      templateId: recurring.template_id,
      startsOn: recurring.starts_on,
      endsOn: recurring.ends_on ?? "",
      repeatEveryWeeks: recurring.repeat_interval_weeks === 2 ? "2" : "1",
    });
    setRecurringDays(recurring.byday ?? []);
    setRecurringMessage("");
    setShowAddRecurring(true);
  }, [isAdminAccount]);

  useEffect(() => {
    if (showMyShifts) void fetchMyShifts();
  }, [showMyShifts, fetchMyShifts]);

  useEffect(() => {
    void fetchMyShifts();
  }, [fetchMyShifts]);

  useEffect(() => {
    const channel = supabase
      .channel("shift-assignments-live")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "shift_assignments" },
        (payload) => {
          const changedRow = (payload.new ?? payload.old ?? null) as {
            id?: string | null;
            status?: string | null;
            volunteer_id?: string | null;
          } | null;
          if (changedRow?.id && (payload.eventType === "DELETE" || changedRow.status === "dropped")) {
            setWeekAssignments((previous) => {
              let didChange = false;
              const next: Record<number, ShiftAssignmentDetail[]> = {};
              Object.entries(previous).forEach(([instanceId, assignments]) => {
                const filtered = assignments.filter((assignment) => assignment.id !== changedRow.id);
                if (filtered.length !== assignments.length) didChange = true;
                if (filtered.length > 0) next[Number(instanceId)] = filtered;
              });
              return didChange ? next : previous;
            });
            setAssignments((previous) => previous.filter((assignment) => assignment.id !== changedRow.id));
          }
          void fetchWeekAssignments();
          void fetchMyShifts();
          void fetchPersonalAssignments();
        },
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchWeekAssignments, fetchMyShifts, fetchPersonalAssignments]);

  const fetchNotifications = useCallback(async () => {
    if (!dismissedNotificationTokensLoaded) return;
    setNotificationsLoading(true);
    setNotificationsMessage("");
    const { items, error } = await fetchNotificationsData({
      sessionUserId: session.user.id,
      role: profile?.role,
      isAdminAccount,
      dismissedTokens: dismissedNotificationTokens,
    });
    const pendingResult = isAdminAccount
      ? await fetchPendingNotifications()
      : { data: [] as ShiftAssignmentDetail[], error: null as string | null };
    const pendingItems = pendingResult.data ?? [];

    if (error) {
      setNotifications(pendingItems);
      setNotificationsMessage(
        pendingItems.length > 0
          ? `Showing pending shift requests. Some other notifications could not load: ${error}`
          : error,
      );
      setNotificationsLoading(false);
      setHasLoadedNotifications(true);
      return;
    }

    if (pendingResult.error) {
      setNotificationsMessage(`Pending shift requests could not load: ${pendingResult.error}`);
    }

    const mergedById = new Map<string, AppNotificationItem>();
    items.forEach((item) => {
      mergedById.set(item.id, item);
    });
    pendingItems.forEach((item) => {
      mergedById.set(item.id, item);
    });
    const mergedItems = Array.from(mergedById.values()).sort(
      (left, right) => getNotificationSortTimestamp(right) - getNotificationSortTimestamp(left),
    );

    setNotifications(mergedItems);
    setNotificationsLoading(false);
    setHasLoadedNotifications(true);
  }, [
    profile?.role,
    session.user.id,
    dismissedNotificationTokens,
    dismissedNotificationTokensLoaded,
    isAdminAccount,
  ]);

  const fetchNotificationsRef = useRef(fetchNotifications);

  const fetchPendingAccessRequestCount = useCallback(async () => {
    if (!canReviewAccessRequests) return;
    pendingAccessRequestsFetch.current?.abort();
    const request = new AbortController();
    pendingAccessRequestsFetch.current = request;
    const { count, error } = await supabase
      .from("volunteer_signup_requests")
      .select("id", { count: "exact", head: true })
      .is("decision", null)
      .abortSignal(request.signal);
    if (!request.signal.aborted && !error && count !== null) {
      setPendingAccessRequests({ userId: session.user.id, count });
    }
  }, [canReviewAccessRequests, session.user.id]);

  useEffect(() => {
    if (!canReviewAccessRequests) return;
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void fetchPendingAccessRequestCount();
    };
    refreshWhenVisible();
    const interval = window.setInterval(refreshWhenVisible, 30_000);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("online", refreshWhenVisible);
    return () => {
      pendingAccessRequestsFetch.current?.abort();
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("online", refreshWhenVisible);
    };
  }, [canReviewAccessRequests, fetchPendingAccessRequestCount]);

  useEffect(() => {
    fetchNotificationsRef.current = fetchNotifications;
  }, [fetchNotifications]);

  useEffect(() => {
    if (!showNotifications) return;
    fetchNotifications();
    void fetchPendingAccessRequestCount();
  }, [showNotifications, fetchNotifications, fetchPendingAccessRequestCount]);

  useEffect(() => {
    if (!showVolunteers) return;
    fetchVolunteers();
  }, [showVolunteers, fetchVolunteers, profileActivityAvailable]);

  useEffect(() => {
    fetchMyHoursSummary();
  }, [fetchMyHoursSummary]);

  useEffect(() => {
    if (!showProfile) return;
    fetchMyCallOutLogs();
    const intervalId = window.setInterval(() => {
      fetchMyHoursSummary();
      fetchMyCallOutLogs();
    }, 60 * 1000);
    return () => window.clearInterval(intervalId);
  }, [fetchMyCallOutLogs, fetchMyHoursSummary, showProfile]);

  useEffect(() => {
    if (!selectedVolunteer) {
      setSelectedVolunteerHours(null);
      setSelectedVolunteerHoursMessage("");
      setSelectedVolunteerHoursLoading(false);
      setSelectedVolunteerCallOutLogs([]);
      setSelectedVolunteerCallOutLogsMessage("");
      setSelectedVolunteerCallOutLogsLoading(false);
      setIsEditingVolunteerBaselineHours(false);
      setVolunteerBaselineHoursDraft("");
      return;
    }
    fetchVolunteerRecurring(selectedVolunteer.id);
    fetchSelectedVolunteerHoursSummary(selectedVolunteer);
    fetchVolunteerCallOutLogs(selectedVolunteer.id);
  }, [fetchSelectedVolunteerHoursSummary, fetchVolunteerCallOutLogs, fetchVolunteerRecurring, selectedVolunteer]);

  useEffect(() => {
    if (!isEditingVolunteerBaselineHours || !selectedVolunteerHours) return;
    setVolunteerBaselineHoursDraft(String(selectedVolunteerHours.totalHours));
  }, [isEditingVolunteerBaselineHours, selectedVolunteerHours]);

  useEffect(() => {
    if (!showVolunteers || !selectedVolunteer || !isAdminAccount) return;
    const intervalId = window.setInterval(() => {
      fetchSelectedVolunteerHoursSummary(selectedVolunteer);
      fetchVolunteerCallOutLogs(selectedVolunteer.id);
    }, 60 * 1000);
    return () => window.clearInterval(intervalId);
  }, [
    fetchSelectedVolunteerHoursSummary,
    fetchVolunteerCallOutLogs,
    isAdminAccount,
    selectedVolunteer,
    showVolunteers,
  ]);

  useEffect(() => {
    if (!session.user.id) return;
    const channel = supabase
      .channel(`notifications:${session.user.id}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "shift_notification_sends",
        },
        () => {
          void fetchNotificationsRef.current();
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "shift_assignments",
        },
        () => {
          void fetchNotificationsRef.current();
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "shift_appointments",
        },
        () => {
          void fetchNotificationsRef.current();
          void fetchWeekAppointments();
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "recurring_assignments",
        },
        () => {
          void fetchNotificationsRef.current();
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "app_notification_events",
        },
        () => {
          void fetchNotificationsRef.current();
        },
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [session.user.id, isAdminAccount, fetchWeekAppointments]);

  useEffect(() => {
    setDismissedNotificationTokensLoaded(false);
    const stored = localStorage.getItem(dismissedStorageKey);
    if (!stored) {
      setDismissedNotificationTokens(new Set());
      setDismissedNotificationTokensLoaded(true);
      return;
    }
    try {
      const parsed = JSON.parse(stored) as string[];
      setDismissedNotificationTokens(new Set(parsed ?? []));
    } catch {
      setDismissedNotificationTokens(new Set());
    } finally {
      setDismissedNotificationTokensLoaded(true);
    }
  }, [dismissedStorageKey]);

  const persistDismissedTokens = useCallback(
    (next: Set<string>) => {
      const latestTokens = Array.from(next).slice(-1000);
      const serialized = JSON.stringify(latestTokens);
      if (!safeSetLocalStorageItem(dismissedStorageKey, serialized)) {
        const reducedSerialized = JSON.stringify(latestTokens.slice(-250));
        safeSetLocalStorageItem(dismissedStorageKey, reducedSerialized);
      }
      setDismissedNotificationTokens(next);
    },
    [dismissedStorageKey],
  );

  const handleDeleteAllNotifications = useCallback(() => {
    if (notifications.length === 0) return;
    const next = new Set(dismissedNotificationTokens);
    notifications.forEach((item) => {
      next.add(getNotificationDismissToken(item));
    });
    persistDismissedTokens(next);
    setNotifications([]);
  }, [notifications, dismissedNotificationTokens, persistDismissedTokens]);

  const handleDismissNotification = useCallback(
    async (item: AppNotificationItem, indexHint?: number) => {
      if (notificationDeletingIds.has(item.id)) return;
      setNotificationsMessage("");
      setNotificationDeletingIds((prev) => new Set(prev).add(item.id));
      setNotificationSwipeOffsets((prev) => {
        if (!(item.id in prev)) return prev;
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      setNotifications((prev) => prev.filter((notification) => notification.id !== item.id));

      try {
        // Keep UI responsive and let exit animation begin before persisting dismissal.
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        const next = new Set(dismissedNotificationTokens);
        next.add(getNotificationDismissToken(item));
        persistDismissedTokens(next);
      } catch (error) {
        setNotifications((prev) => {
          if (prev.some((notification) => notification.id === item.id)) return prev;
          const insertAt = Math.max(0, Math.min(indexHint ?? prev.length, prev.length));
          const next = prev.slice();
          next.splice(insertAt, 0, item);
          return next;
        });
        setNotificationsMessage(
          error instanceof Error ? error.message : "Unable to hide notification. Restored.",
        );
      } finally {
        setNotificationDeletingIds((prev) => {
          const next = new Set(prev);
          next.delete(item.id);
          return next;
        });
      }
    },
    [dismissedNotificationTokens, notificationDeletingIds, persistDismissedTokens],
  );

  const removeNotificationFromList = useCallback((notificationId: string) => {
    setNotificationSwipeOffsets((prev) => {
      if (!(notificationId in prev)) return prev;
      const next = { ...prev };
      delete next[notificationId];
      return next;
    });
    setNotificationDeletingIds((prev) => {
      if (prev.has(notificationId)) return prev;
      const next = new Set(prev);
      next.add(notificationId);
      return next;
    });
    setNotifications((prev) => prev.filter((notification) => notification.id !== notificationId));
    window.setTimeout(() => {
      setNotificationDeletingIds((prev) => {
        if (!prev.has(notificationId)) return prev;
        const next = new Set(prev);
        next.delete(notificationId);
        return next;
      });
    }, 260);
  }, []);

  const getShiftInstanceDayKey = useCallback(
    (shiftInstance: { shift_date?: string | null; starts_at?: string | null } | null | undefined) => {
      if (shiftInstance?.shift_date) return shiftInstance.shift_date;
      if (!shiftInstance?.starts_at) return null;
      const parsed = new Date(shiftInstance.starts_at);
      if (Number.isNaN(parsed.getTime())) return null;
      return getDateKey(startOfDay(parsed));
    },
    [],
  );

  const getPersonalShiftKeyForAssignment = useCallback(
    (
      assignment:
        | { shift_instance?: { template?: { id?: string | null } | null; shift_date?: string | null; starts_at?: string | null } | null }
        | null
        | undefined,
    ) => {
      const templateId = assignment?.shift_instance?.template?.id ?? null;
      const dayKey = getShiftInstanceDayKey(assignment?.shift_instance);
      if (!templateId || !dayKey) return null;
      return `${dayKey}-${templateId}`;
    },
    [getShiftInstanceDayKey],
  );

  const updateWeekAssignmentsLocally = useCallback(
    (
      assignmentId: string,
      updater: (assignment: ShiftAssignmentDetail) => ShiftAssignmentDetail | null,
    ) => {
      setWeekAssignments((previous) => {
        let didChange = false;
        const next: Record<number, ShiftAssignmentDetail[]> = {};

        Object.entries(previous).forEach(([instanceId, items]) => {
          const updatedItems = items
            .map((item) => {
              if (item.id !== assignmentId) return item;
              didChange = true;
              return updater(item);
            })
            .filter((item): item is ShiftAssignmentDetail => Boolean(item));

          if (updatedItems.length > 0) {
            next[Number(instanceId)] = updatedItems;
          }
        });

        return didChange ? next : previous;
      });
    },
    [],
  );

  const addWeekAssignmentLocally = useCallback((assignment: ShiftAssignmentDetail) => {
    const instanceId = assignment.shift_instance?.id ?? assignment.shift_instance_id ?? null;
    if (!instanceId) return;

    setWeekAssignments((previous) => {
      const currentItems = previous[instanceId] ?? [];
      const assignmentVolunteerId = assignment.volunteer?.id ?? null;
      const nextItems = dedupeShiftAssignmentsByVolunteer([
        ...currentItems.filter((item) => {
          if (item.id === assignment.id) return false;
          if (!assignmentVolunteerId) return true;
          return item.volunteer?.id !== assignmentVolunteerId;
        }),
        assignment,
      ]);
      return {
        ...previous,
        [instanceId]: nextItems,
      };
    });
  }, []);

  const removeAssignmentLocally = useCallback(
    (assignmentId: string, personalShiftKey?: string | null) => {
      updateWeekAssignmentsLocally(assignmentId, () => null);
      setAssignments((previous) => previous.filter((assignment) => assignment.id !== assignmentId));
      if (!personalShiftKey) return;
      setPersonalShiftKeys((previous) => {
        if (!previous.has(personalShiftKey)) return previous;
        const next = new Set(previous);
        next.delete(personalShiftKey);
        return next;
      });
    },
    [updateWeekAssignmentsLocally],
  );

  const refreshShiftViewsInBackground = useCallback(() => {
    void Promise.all([fetchWeekAssignments(), fetchPersonalAssignments(), fetchMyShifts()]);
  }, [fetchMyShifts, fetchPersonalAssignments, fetchWeekAssignments]);

  const closeAssignVolunteerModal = useCallback(() => {
    setShowAssignVolunteer(false);
    setAssignVolunteerSearchInput("");
    setAssignShiftInstanceId(null);
    setAssignMessage("");
    setShowAssignOtherForm(false);
    setAssignOtherMode("other");
    setAssignOtherName("");
    setAssignOtherDetails("");
  }, []);

  useEffect(() => {
    const storageKey = `weekOffset:${session.user.id}`;
    const stored = localStorage.getItem(storageKey);
    if (stored) {
      const parsed = Number(stored);
      if (Number.isFinite(parsed)) {
        setWeekOffset(Math.min(maxWeekOffset, Math.max(MIN_WEEK_OFFSET, parsed)));
      }
    }
  }, [session.user.id, maxWeekOffset]);

  useEffect(() => {
    const storageKey = `weekOffset:${session.user.id}`;
    safeSetLocalStorageItem(storageKey, String(weekOffset));
  }, [session.user.id, weekOffset]);

  useEffect(() => {
    setHasLoadedNotifications(false);
  }, [session.user.id]);

  useEffect(() => {
    fetchNotifications();
  }, [fetchNotifications]);

  const shifts = useMemo(() => instanceShifts, [instanceShifts]);
  const sortedVolunteers = useMemo(() => {
    const rankByRole = (role: VolunteerRow["role"]) => {
      if (role === "Admin") return 0;
      if (role === "Lead") return 1;
      if (role === "Regular Volunteer") return 2;
      return 3;
    };
    const nameOf = (volunteer: VolunteerRow) =>
      (volunteer.preferred_name || volunteer.full_name || "").toLowerCase();

    return [...volunteers].sort((left, right) => {
      const roleRank = rankByRole(left.role) - rankByRole(right.role);
      if (roleRank !== 0) return roleRank;
      return nameOf(left).localeCompare(nameOf(right));
    });
  }, [volunteers]);
  const filteredSortedVolunteers = useMemo(() => {
    const query = deferredVolunteerSearch.trim().toLowerCase();
    const showInactive = isAdminAccount && volunteerRoleFilter === "Inactive";
    return sortedVolunteers.filter((volunteer) => {
      if (Boolean(volunteer.volunteer_inactive_at) !== showInactive) return false;
      if (!showInactive && volunteerRoleFilter !== "All" && volunteer.role !== volunteerRoleFilter) {
        return false;
      }
      if (!query) return true;
      const fullName = (volunteer.full_name ?? "").toLowerCase();
      const preferredName = (volunteer.preferred_name ?? "").toLowerCase();
      return fullName.includes(query) || preferredName.includes(query);
    });
  }, [deferredVolunteerSearch, isAdminAccount, sortedVolunteers, volunteerRoleFilter]);
  const filteredAssignableVolunteers = useMemo(() => {
    const query = deferredAssignVolunteerSearch.trim().toLowerCase();
    return sortedVolunteers.filter((volunteer) => {
      if (volunteer.volunteer_inactive_at) return false;
      if (assignVolunteerRoleFilter !== "All" && volunteer.role !== assignVolunteerRoleFilter) {
        return false;
      }
      if (!query) return true;
      const fullName = (volunteer.full_name ?? "").toLowerCase();
      const preferredName = (volunteer.preferred_name ?? "").toLowerCase();
      return fullName.includes(query) || preferredName.includes(query);
    });
  }, [assignVolunteerRoleFilter, deferredAssignVolunteerSearch, sortedVolunteers]);

  useEffect(() => {
    if (typeof document !== "undefined") {
      const canonicalBase = "CKC Volunteers";
      const strippedCurrent = document.title.replace(/^(\(\d+\)\s*)+/, "").trim();
      const base =
        strippedCurrent === canonicalBase || strippedCurrent.length === 0
          ? canonicalBase
          : canonicalBase;
      baseDocumentTitleRef.current = base;
      document.title = notificationCount > 0 ? `(${notificationCount}) ${base}` : base;
    }

    const nav = navigator as Navigator & {
      setAppBadge?: (contents?: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };

    if (typeof nav.setAppBadge === "function") {
      if (notificationCount > 0) {
        void nav.setAppBadge(notificationCount);
      } else if (typeof nav.clearAppBadge === "function") {
        void nav.clearAppBadge();
      }
    }
  }, [notificationCount]);

  const shiftsByDate = useMemo(
    () =>
      shifts.reduce<Record<string, ShiftInstance[]>>((acc, shift) => {
        const key = getDateKey(shift.start);
        if (!acc[key]) acc[key] = [];
        acc[key].push(shift);
        return acc;
      }, {}),
    [shifts],
  );
  const orderedShiftsByDate = useMemo(
    () =>
      Object.entries(shiftsByDate).reduce<Record<string, ShiftInstance[]>>((acc, [dateKey, dayShifts]) => {
        acc[dateKey] = dayShifts.slice().sort((left, right) => {
          const rankDiff = rankShiftForDisplay(left) - rankShiftForDisplay(right);
          if (rankDiff !== 0) return rankDiff;
          const startDiff = left.start.getTime() - right.start.getTime();
          if (startDiff !== 0) return startDiff;
          return left.title.localeCompare(right.title);
        });
        return acc;
      }, {}),
    [shiftsByDate],
  );

  const templateMap = useMemo(
    () =>
      templates.reduce<Record<string, ShiftTemplate>>((acc, template) => {
        acc[template.id] = template;
        return acc;
      }, {}),
    [templates],
  );

  const weekBaseDate = useMemo(() => addDays(today, weekOffset * 7), [today, weekOffset]);
  const monthBaseDate = useMemo(() => addMonths(today, monthOffset), [today, monthOffset]);
  const baseDate = calendarRangeMode === "month" ? monthBaseDate : weekBaseDate;
  const todayStartMs = today.getTime();
  const displayCells = useMemo(
    () => (calendarRangeMode === "month" ? buildMonthCells(baseDate, true) : buildWeekCells(baseDate, true)),
    [baseDate, calendarRangeMode],
  );
  const displayDayKeys = useMemo(
    () =>
      displayCells
        .map((cell) => (cell.date ? getDateKey(cell.date) : null))
        .filter((value): value is string => Boolean(value)),
    [displayCells],
  );
  const allVisibleDaysCollapsed =
    displayDayKeys.length > 0 && displayDayKeys.every((key) => collapsedDayKeys.has(key));
  const monthLabel = monthFormatter.format(baseDate);
  const calendarTitleLabel = baseDate.toLocaleDateString("en-US", { month: "long" });
  const weekStart = getWeekStart(baseDate, true);
  const weekEnd = addDays(weekStart, 6);
  const rangeLabel =
    calendarRangeMode === "month"
      ? baseDate.toLocaleDateString("en-US", { month: "long", year: "numeric" })
      : `${dayFormatter.format(weekStart)} – ${dayFormatter.format(weekEnd)}`;
  const weekdayLabels = WEEKDAYS_MONDAY_FIRST;
  const todayWeekdayIndex = (today.getDay() + 6) % 7;
  const currentMonthKey = getMonthKey(monthBaseDate);
  const monthJumpOptions = useMemo(() => {
    const start = new Date(today.getFullYear(), today.getMonth(), 1);
    const options: { key: string; label: string; weekOffset: number; monthOffset: number }[] = [];
    for (let i = 0; i < 12; i += 1) {
      const monthDate = addMonths(start, i);
      const monthStartWeek = getWeekStart(monthDate, true);
      const calendarStartWeek = getWeekStart(startOfDay(today), true);
      const offset = Math.floor(diffInDays(calendarStartWeek, monthStartWeek) / 7);
      options.push({
        key: getMonthKey(monthDate),
        label: monthJumpFormatter.format(monthDate),
        weekOffset: Math.min(maxWeekOffset, Math.max(MIN_WEEK_OFFSET, offset)),
        monthOffset: i,
      });
    }
    return options;
  }, [today, maxWeekOffset]);

  const showEmptyState = !loading && templates.length === 0;
  const assignmentsForDisplay = assignments.filter(
    (assignment) =>
      assignment.status === "active" &&
      assignment.shift_instance &&
      (assignment.shift_instance.starts_at || assignment.shift_instance.shift_date),
  );
  const recurringTemplates = useMemo(() => {
    const seen = new Set<string>();
    const results: ShiftTemplate[] = [];
    assignments.forEach((assignment) => {
      const templateId = assignment.shift_instance?.template?.id;
      if (!templateId || seen.has(templateId)) return;
      const template = templateMap[templateId];
      if (!template?.rrule) return;
      seen.add(templateId);
      results.push(template);
    });
    myRecurring.forEach((recurring) => {
      const templateId = recurring.template_id;
      if (!templateId || seen.has(templateId)) return;
      const template = templateMap[templateId];
      if (!template) return;
      seen.add(templateId);
      results.push(template);
    });
    return results;
  }, [assignments, templateMap, myRecurring]);
  const pageSize = 5;
  const totalPages = Math.max(1, Math.ceil(assignmentsForDisplay.length / pageSize));
  const clampedPage = Math.min(myShiftsPage, totalPages - 1);
  const pagedAssignments = assignmentsForDisplay.slice(
    clampedPage * pageSize,
    clampedPage * pageSize + pageSize,
  );
  const showNoUpcoming = !assignmentsLoading && assignmentsForDisplay.length === 0 && !assignmentsMessage;
  const showNoRecurring = !assignmentsLoading && myRecurring.length === 0 && !assignmentsMessage;
  const selectedShiftAppointments = useMemo(() => {
    if (!appointmentsShiftInstanceId) return [];
    return (appointmentsByShift[appointmentsShiftInstanceId] ?? []).slice().sort(compareAppointmentsByTime);
  }, [appointmentsByShift, appointmentsShiftInstanceId]);
  const monthDayDetailsDateKey = monthDayDetailsDate ? getDateKey(monthDayDetailsDate) : null;
  const monthDayDetailsShifts = useMemo(() => {
    if (!monthDayDetailsDateKey) return [];
    const dayShifts = orderedShiftsByDate[monthDayDetailsDateKey] ?? [];
    return dayShifts.slice().sort((left, right) => {
      const rank = (shift: ShiftInstance) => {
        if (/morning/i.test(shift.title)) return 0;
        if (/evening/i.test(shift.title)) return 1;
        return 2;
      };
      const rankDiff = rank(left) - rank(right);
      if (rankDiff !== 0) return rankDiff;
      return left.start.getTime() - right.start.getTime();
    });
  }, [monthDayDetailsDateKey, orderedShiftsByDate]);
  const formatShortShiftRequestLabel = useCallback(
    (shift: {
      starts_at?: string | null;
      shift_date?: string | null;
      template?: { title?: string | null } | null;
      title?: string | null;
    } | null | undefined) => {
      if (!shift) return "an upcoming shift";
      const parsedDate = shift.starts_at
        ? new Date(shift.starts_at)
        : shift.shift_date
          ? parseDateOnly(shift.shift_date)
          : null;
      const dateLabel =
        parsedDate && !Number.isNaN(parsedDate.getTime())
          ? parsedDate.toLocaleDateString("en-US", {
              weekday: "short",
              month: "short",
              day: "numeric",
            })
          : "Upcoming";
      const title = (shift.template?.title ?? shift.title ?? "").toLowerCase();
      const shiftPeriod = title.includes("morning")
        ? "AM shift"
        : title.includes("evening")
          ? "PM shift"
          : "shift";
      return `${dateLabel}, ${shiftPeriod}`;
    },
    [],
  );
  const formatDroppedShiftNotificationLabel = useCallback(
    (shift: {
      starts_at?: string | null;
      shift_date?: string | null;
      template?: { title?: string | null } | null;
      title?: string | null;
    } | null | undefined) => {
      if (!shift) return "Upcoming, Shift";
      const parsedDate = shift.starts_at
        ? new Date(shift.starts_at)
        : shift.shift_date
          ? parseDateOnly(shift.shift_date)
          : null;
      const dateLabel =
        parsedDate && !Number.isNaN(parsedDate.getTime())
          ? parsedDate.toLocaleDateString("en-US", {
              weekday: "short",
              month: "short",
              day: "numeric",
            })
          : "Upcoming";
      const title = (shift.template?.title ?? shift.title ?? "").toLowerCase();
      const shiftPeriod = title.includes("morning") ? "AM Shift" : title.includes("evening") ? "PM Shift" : "Shift";
      return `${dateLabel}, ${shiftPeriod}`;
    },
    [],
  );
  const formatShiftAddedNotificationLabel = useCallback(
    (shift: {
      starts_at?: string | null;
      shift_date?: string | null;
      template?: { title?: string | null } | null;
      title?: string | null;
    } | null | undefined) => {
      if (!shift) return "Upcoming Shift";
      const parsedDate = shift.starts_at
        ? new Date(shift.starts_at)
        : shift.shift_date
          ? parseDateOnly(shift.shift_date)
          : null;
      const dateLabel =
        parsedDate && !Number.isNaN(parsedDate.getTime())
          ? `${parsedDate.toLocaleDateString("en-US", { weekday: "long" })} ${parsedDate.toLocaleDateString(
              "en-US",
              { month: "long" },
            )} ${getOrdinalDay(parsedDate.getDate())}`
          : "Upcoming";
      const rawTitle = shift.template?.title ?? shift.title ?? "Shift";
      const shiftTitle = rawTitle.trim() || "Shift";
      return `${shiftTitle} ${dateLabel}`;
    },
    [],
  );
  const formatJoinRequestNotificationLabel = useCallback(
    (shift: {
      starts_at?: string | null;
      shift_date?: string | null;
      template?: { title?: string | null } | null;
      title?: string | null;
    } | null | undefined) => {
      if (!shift) return "Upcoming shift";
      const parsedDate = shift.starts_at
        ? new Date(shift.starts_at)
        : shift.shift_date
          ? parseDateOnly(shift.shift_date)
          : null;
      const dateLabel =
        parsedDate && !Number.isNaN(parsedDate.getTime())
          ? parsedDate.toLocaleDateString("en-US", {
              month: "short",
              day: "numeric",
              weekday: "long",
            })
          : "Upcoming";
      const title = (shift.template?.title ?? shift.title ?? "").toLowerCase();
      const shiftPeriod = title.includes("morning")
        ? "AM"
        : title.includes("evening")
          ? "PM"
          : "Shift";
      return `${dateLabel}, ${shiftPeriod}`;
    },
    [],
  );
  const weekGlanceRows = useMemo(() => {
    const rowMap = new Map<
      string,
      {
        key: string;
        title: string;
        timeLabel: string;
        rank: number;
        startMs: number;
        byDay: Record<
          string,
          {
            leads: string[];
            volunteers: string[];
            pending: string[];
          }
        >;
      }
    >();

    const getDisplayName = (assignment: ShiftAssignmentDetail) =>
      formatVolunteerNameWithLastInitial(assignment.volunteer);

    displayDayKeys.forEach((dayKey) => {
      const dayShifts = orderedShiftsByDate[dayKey] ?? [];
      dayShifts.forEach((shift) => {
        const rowKey = shift.templateId || `${shift.title}-${timeFormatter.format(shift.start)}`;
        const existing = rowMap.get(rowKey);
        const timeLabel = `${timeFormatter.format(shift.start)}-${timeFormatter.format(shift.end)}`;
        const row =
          existing ??
          {
            key: rowKey,
            title: shift.title,
            timeLabel,
            rank: rankShiftForDisplay(shift),
            startMs: shift.start.getTime(),
            byDay: {},
          };

        const assignmentsForShift = (weekAssignments[shift.instanceId] ?? []).filter(
          (assignment) => Boolean(assignment.volunteer?.id),
        );

        const leads: string[] = [];
        const volunteers: string[] = [];
        const pending: string[] = [];

        assignmentsForShift.forEach((assignment) => {
          const name = getDisplayName(assignment);
          if (assignment.status === "pending") {
            pending.push(name);
            return;
          }
          if (
            isLeadAssignmentRole(assignment.assignment_role) ||
            isLeadRole(assignment.volunteer?.role) ||
            isAdminRole(assignment.volunteer?.role)
          ) {
            leads.push(name);
            return;
          }
          volunteers.push(name);
        });

        row.byDay[dayKey] = { leads, volunteers, pending };
        rowMap.set(rowKey, row);
      });
    });

    return Array.from(rowMap.values()).sort((left, right) => {
      const rankDiff = left.rank - right.rank;
      if (rankDiff !== 0) return rankDiff;
      const startDiff = left.startMs - right.startMs;
      if (startDiff !== 0) return startDiff;
      return left.title.localeCompare(right.title);
    });
  }, [displayDayKeys, orderedShiftsByDate, weekAssignments]);
  const weekGlanceAppointmentRows = useMemo(() => {
    const rowMap = new Map<
      string,
      {
        key: string;
        title: string;
        timeLabel: string;
        rank: number;
        startMs: number;
        byDay: Record<
          string,
          Array<{
            id: string;
            title: string;
            timeLabel: string | null;
          }>
        >;
      }
    >();

    displayDayKeys.forEach((dayKey) => {
      const dayShifts = orderedShiftsByDate[dayKey] ?? [];
      dayShifts.forEach((shift) => {
        const rowKey = shift.templateId || `${shift.title}-${timeFormatter.format(shift.start)}`;
        const existing = rowMap.get(rowKey);
        const timeLabel = `${timeFormatter.format(shift.start)}-${timeFormatter.format(shift.end)}`;
        const row =
          existing ??
          {
            key: rowKey,
            title: shift.title,
            timeLabel,
            rank: rankShiftForDisplay(shift),
            startMs: shift.start.getTime(),
            byDay: {},
          };

        const items = (appointmentsByShift[shift.instanceId] ?? [])
          .slice()
          .sort(compareAppointmentsByTime)
          .map((appointment) => ({
            id: appointment.id,
            title: appointment.title,
            timeLabel: appointment.starts_at ? format24HourTime(appointment.starts_at) : null,
          }));

        row.byDay[dayKey] = items;
        rowMap.set(rowKey, row);
      });
    });

    return Array.from(rowMap.values()).sort((left, right) => {
      const rankDiff = left.rank - right.rank;
      if (rankDiff !== 0) return rankDiff;
      const startDiff = left.startMs - right.startMs;
      if (startDiff !== 0) return startDiff;
      return left.title.localeCompare(right.title);
    });
  }, [appointmentsByShift, displayDayKeys, orderedShiftsByDate]);

  const renderInteractiveShiftBlock = (shift: ShiftInstance, keyPrefix = "") => {
    const hasTimes = Boolean(shift.start && shift.end);
    const isPastShiftDay = startOfDay(shift.start).getTime() < todayStartMs;
    const templateCapacity = shift.templateId ? templateMap[shift.templateId]?.capacity ?? null : null;
    const visibleSlotCount = Math.max(8, templateCapacity ?? 8);
    const assignmentList = weekAssignments[shift.instanceId] ?? [];
    const canLeadMarkNoShow =
      isLeadRole(profile?.role) &&
      shift.start.getTime() <= Date.now() &&
      assignmentList.some(
        (assignment) => assignment.status === "active" && assignment.volunteer?.id === session.user.id,
      );
    const sortedAssignments = assignmentList.slice().sort((left, right) => {
      const rankFor = (assignment: ShiftAssignmentDetail) => {
        if (assignment.status === "pending") return 3;
        if (isAdminRole(assignment.volunteer?.role)) return 0;
        if (isLeadRole(assignment.volunteer?.role)) return 1;
        if (isLeadAssignmentRole(assignment.assignment_role)) return 1;
        return 2;
      };
      const rankLeft = rankFor(left);
      const rankRight = rankFor(right);
      if (rankLeft !== rankRight) return rankLeft - rankRight;
      const leftCreated = left.created_at ?? "";
      const rightCreated = right.created_at ?? "";
      return leftCreated.localeCompare(rightCreated);
    });
    const filledAssignments = sortedAssignments.filter((assignment) => Boolean(assignment.volunteer?.id));
    const otherAssignments = sortedAssignments.filter(
      (assignment) =>
        !assignment.volunteer?.id &&
        assignment.status !== "pending" &&
        Boolean((assignment.notes ?? "").trim()),
    );
    const leadAssignment =
      filledAssignments.find(
        (assignment) =>
          isLeadAssignmentRole(assignment.assignment_role) ||
          isLeadRole(assignment.volunteer?.role) ||
          isAdminRole(assignment.volunteer?.role),
      ) ?? null;
    const regularAssignments = leadAssignment
      ? filledAssignments.filter((assignment) => assignment !== leadAssignment)
      : filledAssignments;
    const slotAssignments: Array<ShiftAssignmentDetail | null> = [
      leadAssignment,
      ...regularAssignments,
      ...otherAssignments,
    ];
    while (slotAssignments.length < visibleSlotCount) {
      slotAssignments.push(null);
    }
    const canClaimLeadCoverage = isAdminAccount || profile?.role === "Lead";
    const isVolunteerPastLocked = !isAdminAccount && isPastShiftDay;
    const appointmentsForShift = (appointmentsByShift[shift.instanceId] ?? [])
      .slice()
      .sort(compareAppointmentsByTime);

    const handleOpenVolunteerSlot = async () => {
      setShiftSlotError(null);
      if (isInactiveVolunteer) {
        openTakeShiftPrompt(true);
        return;
      }

      const showError = (message: string) => setShiftSlotError({ shiftId: shift.id, message });
      const resolvedInstanceId = await ensureShiftInstance(shift, showError).catch((error: unknown) => {
        showError(error instanceof Error ? error.message : "Unable to open this shift yet.");
        return null;
      });
      if (!resolvedInstanceId) return;
      setActiveShiftInstanceId(resolvedInstanceId);

      if (isAdminAccount) {
        setAssignMessage("");
        setAssignVolunteerSearchInput("");
        setShowAssignOtherForm(false);
        setAssignOtherMode("other");
        setAssignOtherName("");
        setAssignOtherDetails("");
        setAssignShiftInstanceId(resolvedInstanceId);
        setShowAssignVolunteer(true);
        return;
      }

      const alreadyOnShift = assignmentList.some(
        (slot) => slot.volunteer?.id === session.user.id && slot.status !== "dropped",
      );
      setTakeShiftMode("request");
      setTakeShiftMessage(alreadyOnShift ? "You are already on this shift!" : "");
      openTakeShiftPrompt();
    };

    return (
      <div
        key={`${keyPrefix}${shift.id}`}
        className="shift-block"
        data-shift-instance-id={shift.instanceId}
      >
        <div
          className={`shift-block-header ${calendarViewMode === "appointments" ? "shift-block-header-clickable" : ""}`}
          role={calendarViewMode === "appointments" ? "button" : undefined}
          tabIndex={calendarViewMode === "appointments" ? 0 : undefined}
          onClick={
            calendarViewMode === "appointments"
              ? () => {
                  if (!canManageAppointments) return;
                  void handleOpenAppointments(shift);
                }
              : undefined
          }
          onKeyDown={
            calendarViewMode === "appointments"
              ? (event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  if (!canManageAppointments) return;
                  void handleOpenAppointments(shift);
                }
              : undefined
          }
        >
          <div className="shift-block-header-content">
            <div className="shift-block-title-row">
              <p className="shift-block-title">{shift.title}</p>
            </div>
            {calendarViewMode === "volunteers" ? (
              <div className="shift-appointments-group">
                <button
                  className={`shift-appointments-toggle ${
                    mobileAppointmentsShiftId === shift.instanceId ? "shift-appointments-open" : ""
                  }`}
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    setMobileAppointmentsShiftId((current) =>
                      current === shift.instanceId ? null : shift.instanceId,
                    );
                  }}
                >
                  Appointments {appointmentsForShift.length}
                </button>
                {canModifyAppointments ? (
                  <button
                    className="shift-appointments-add"
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      void handleOpenAppointments(shift);
                    }}
                    aria-label={`Add appointment for ${shift.title}`}
                    title="Add appointment"
                  >
                    +
                  </button>
                ) : null}
              </div>
            ) : null}
            <p className="shift-block-meta">
              {hasTimes ? `${timeFormatter.format(shift.start)}–${timeFormatter.format(shift.end)}` : "—"}
            </p>
            {calendarViewMode === "appointments" ? (
              <p className="shift-block-meta">Appointments: {appointmentsForShift.length}</p>
            ) : null}
          </div>
        </div>
        {calendarViewMode === "volunteers" ? (
          <div className="shift-assignment-list">
            {shiftSlotError?.shiftId === shift.id ? (
              <div className="error-banner" role="alert">{shiftSlotError.message}</div>
            ) : null}
            {mobileAppointmentsShiftId === shift.instanceId ? (
              <div className="shift-appointments-inline">
                {appointmentsForShift.length === 0 ? (
                  <p className="shift-appointment-empty">No appointments</p>
                ) : (
                  appointmentsForShift.map((appointment) => (
                    <div key={appointment.id} className="shift-appointment-item">
                      <div className="shift-appointment-row">
                        <button
                          className="shift-appointment-button"
                          type="button"
                          onClick={() => toggleAppointmentExpanded(appointment.id)}
                          style={{
                            borderLeftColor: appointment.color ?? APPOINTMENT_COLOR_OTHER_DEFAULT,
                          }}
                        >
                          <span className="shift-appointment-title">
                            {`${appointment.completed_at ? "Done · " : ""}${formatAppointmentDisplayLabel(
                              appointment,
                            )}`}
                          </span>
                        </button>
                        {canUpdateAppointmentChecklist ? (
                          <label className="shift-appointment-check">
                            <input
                              type="checkbox"
                              checked={Boolean(appointment.completed_at)}
                              disabled={appointmentChecklistSavingId === appointment.id}
                              onChange={(event) => {
                                if (event.currentTarget.checked) {
                                  openAppointmentChecklistPrompt(appointment);
                                  return;
                                }
                                void handleAppointmentChecklistSave(
                                  appointment,
                                  false,
                                  appointmentNoteDrafts[appointment.id] ?? appointment.completion_note ?? "",
                                );
                              }}
                            />
                          </label>
                        ) : null}
                      </div>
                      {expandedAppointmentIds.has(appointment.id) ? (
                        <div className="shift-appointment-popover shift-appointment-popover-inline">
                          <p className="shift-appointment-popover-title">
                            {formatAppointmentDisplayLabel(appointment)}
                          </p>
                          {appointment.starts_at ? (
                            <p className="shift-appointment-popover-meta">
                              {format24HourTime(appointment.starts_at)}
                            </p>
                          ) : null}
                          {appointment.description ? (
                            <p className="shift-appointment-description">{appointment.description}</p>
                          ) : (
                            <p className="shift-appointment-description">No details added.</p>
                          )}
                          {appointment.completion_note ? (
                            <p className="shift-appointment-description">
                              Completion note: {appointment.completion_note}
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ))
                )}
              </div>
            ) : null}
            {slotAssignments.map((assignment, index) => {
              const shiftDayStartMs = startOfDay(shift.start).getTime();
              const name = assignment?.volunteer
                ? formatVolunteerNameWithLastInitial(assignment.volunteer)
                : null;
              const hasVolunteer = Boolean(assignment?.volunteer?.id);
              const parsedOtherNote = parseOtherAssignmentNote(assignment?.notes);
              const showNewLeadLabel =
                assignment && hasVolunteer
                  ? shouldShowNewLeadLabel(assignment.volunteer, shiftDayStartMs, parsedOtherNote.display)
                  : false;
              const isNewLeadAssignmentNote =
                parsedOtherNote.display.trim().toLowerCase() === NEW_LEAD_ASSIGNMENT_NOTE;
              const shadowShiftNumber =
                assignment && parsedOtherNote.isShadowShift ? shadowShiftNumbersByAssignmentId[assignment.id] : null;
              const volunteerNoteDisplay =
                assignment && hasVolunteer
                  ? parsedOtherNote.isShadowShift
                    ? parsedOtherNote.details
                    : isNewLeadAssignmentNote
                      ? ""
                      : (assignment.notes ?? "")
                  : "";
              const hasOtherLabel = Boolean(!hasVolunteer && parsedOtherNote.display);
              const isLeadCoverageSlot = index === 0 && !hasVolunteer;
              const canMarkNoShow =
                canLeadMarkNoShow && assignment?.status === "active" &&
                hasVolunteer && assignment.volunteer?.id !== session.user.id;
              const slotClass =
                !assignment || !assignment.volunteer?.id
                  ? index === 0
                    ? "needs-lead"
                    : hasOtherLabel
                      ? "other"
                    : "none"
                  : assignment.status === "pending"
                    ? "pending"
                    : parsedOtherNote.isShadowShift
                      ? "shadow"
                    : assignment.volunteer?.role === "Admin"
                      ? "admin"
                      : isLeadAssignmentRole(assignment.assignment_role) ||
                          isLeadRole(assignment.volunteer?.role)
                        ? "lead"
                        : "assigned";
              const slotBadgeLabel =
                assignment?.status === "pending"
                  ? "P"
                  : assignment && hasOtherLabel
                    ? parsedOtherNote.display.trim().slice(0, 1).toUpperCase() || "O"
                    : assignment && hasVolunteer
                      ? (name ?? "Volunteer").trim().slice(0, 1).toUpperCase() || "V"
                      : index === 0
                        ? "!"
                        : "N";
              return (
                <button
                  key={`${shift.id}-slot-${index}`}
                  className={`capacity-slot ${slotClass}`}
                  type="button"
                  aria-label={canMarkNoShow ? `Mark ${name ?? "volunteer"} no call, no show` : undefined}
                  disabled={
                    (!canMarkNoShow &&
                      (isVolunteerPastLocked ||
                        (hasVolunteer && !isAdminAccount && assignment?.volunteer?.id !== session.user.id))) ||
                    (isLeadCoverageSlot && !canClaimLeadCoverage)
                  }
                  onClick={async () => {
                    if (canMarkNoShow && assignment) {
                      openRemovePrompt(assignment, NO_SHOW_REASON);
                      return;
                    }
                    if (!assignment || !hasVolunteer) {
                      if (isAdminAccount && assignment && hasOtherLabel) openRemovePrompt(assignment);
                      else await handleOpenVolunteerSlot();
                      return;
                    }

                    if (assignment.volunteer?.id === session.user.id && !isAdminAccount) {
                      setDropReason("");
                      setDropMessage("");
                      setDropTargetId(assignment.id);
                      setDropTargetShiftContext({
                        shift_instance_id: assignment.shift_instance_id ?? shift.instanceId,
                        starts_at: shift.start.toISOString(),
                        shift_date: getDateKey(shift.start),
                        title: shift.title,
                      });
                      setShowDropConfirm(true);
                    } else if (isAdminAccount) {
                      if (assignment.status === "pending") {
                        const pendingName =
                          assignment.volunteer?.preferred_name ||
                          assignment.volunteer?.full_name ||
                          "Volunteer";
                        setPendingDecisionTarget({
                          id: assignment.id,
                          name: pendingName,
                        });
                        setShowPendingDecisionPrompt(true);
                      } else {
                        setNotesTarget(assignment);
                        setNotesDraft(stripShadowShiftAssignmentNote(assignment.notes) ?? "");
                        setNotesMessage("");
                        setShowAssignmentNotes(true);
                      }
                    }
                  }}
                >
                  {assignment?.status === "pending" ? (
                    <>
                      <span className="capacity-slot-badge" aria-hidden="true">{slotBadgeLabel}</span>
                      <div className="capacity-slot-content">
                        <span className="capacity-slot-name">Pending</span>
                      </div>
                    </>
                  ) : assignment && hasOtherLabel ? (
                    <>
                    <span className="capacity-slot-badge" aria-hidden="true">{slotBadgeLabel}</span>
                    <div className="capacity-slot-content">
                      <span className="capacity-slot-name">
                        {parsedOtherNote.isShadowShift
                          ? `Shadow: ${parsedOtherNote.display}`
                          : parsedOtherNote.display}
                      </span>
                    </div>
                    </>
                  ) : assignment && hasVolunteer ? (
                    <>
                    <span className="capacity-slot-badge" aria-hidden="true">{slotBadgeLabel}</span>
                    <div className="capacity-slot-content">
                      <span className="capacity-slot-name">{name ?? "No Volunteer Assigned"}</span>
                      {showNewLeadLabel ? (
                        <span className="capacity-slot-role-label">New Lead</span>
                      ) : null}
                      {parsedOtherNote.isShadowShift ? (
                        <span className="capacity-slot-phone">
                          Shadow Shift {shadowShiftNumber ? `(${shadowShiftNumber})` : ""}
                        </span>
                      ) : volunteerNoteDisplay ? (
                        <span className="capacity-slot-phone">{volunteerNoteDisplay}</span>
                      ) : !showNewLeadLabel &&
                        (isLeadAssignmentRole(assignment.assignment_role) ||
                        isLeadRole(assignment.volunteer?.role) ||
                        assignment.volunteer?.role === "Admin") &&
                        assignment.volunteer?.phone ? (
                        <span className="capacity-slot-phone">
                          <a
                            className="capacity-slot-phone-link"
                            href={`tel:${normalizePhoneLink(assignment.volunteer.phone)}`}
                            onClick={(event) => event.stopPropagation()}
                          >
                            {assignment.volunteer.phone}
                          </a>
                        </span>
                      ) : null}
                    </div>
                    </>
                  ) : (
                    <>
                      <span className="capacity-slot-badge" aria-hidden="true">{slotBadgeLabel}</span>
                      <div className="capacity-slot-content">
                        <span className="capacity-slot-name">
                          {index === 0 ? "Needs Lead Coverage" : "No Volunteer Assigned"}
                        </span>
                      </div>
                    </>
                  )}
                </button>
              );
            })}
            <button
              className="capacity-slot capacity-slot-extra"
              type="button"
              disabled={isVolunteerPastLocked}
              onClick={handleOpenVolunteerSlot}
            >
              Add Extra Volunteer
            </button>
          </div>
        ) : (
          <div className="shift-appointments-list">
            {appointmentsForShift.length > 0
              ? appointmentsForShift.map((appointment) => (
                  <div key={appointment.id} className="shift-appointment-item">
                    <div className="shift-appointment-row">
                      <button
                        className="shift-appointment-button"
                        type="button"
                        onClick={async () => {
                          if (canManageAppointments) {
                            await handleOpenAppointments(shift);
                            if (canModifyAppointments) {
                              handleEditAppointment(appointment);
                            }
                            return;
                          }
                          toggleAppointmentExpanded(appointment.id);
                        }}
                        style={{
                          borderLeftColor: appointment.color ?? APPOINTMENT_COLOR_OTHER_DEFAULT,
                        }}
                      >
                        <span className="shift-appointment-title">
                          {`${appointment.completed_at ? "Done · " : ""}${formatAppointmentDisplayLabel(
                            appointment,
                          )}`}
                        </span>
                      </button>
                      {canUpdateAppointmentChecklist ? (
                        <label className="shift-appointment-check">
                          <input
                            type="checkbox"
                            checked={Boolean(appointment.completed_at)}
                            disabled={appointmentChecklistSavingId === appointment.id}
                            onChange={(event) => {
                              if (event.currentTarget.checked) {
                                openAppointmentChecklistPrompt(appointment);
                                return;
                              }
                              void handleAppointmentChecklistSave(
                                appointment,
                                false,
                                appointmentNoteDrafts[appointment.id] ?? appointment.completion_note ?? "",
                              );
                            }}
                          />
                        </label>
                      ) : null}
                    </div>
                    {!canManageAppointments && expandedAppointmentIds.has(appointment.id) ? (
                      <div className="shift-appointment-popover">
                        <p className="shift-appointment-popover-title">
                          {formatAppointmentDisplayLabel(appointment)}
                        </p>
                        {appointment.starts_at ? (
                          <p className="shift-appointment-popover-meta">{format24HourTime(appointment.starts_at)}</p>
                        ) : null}
                        {appointment.description ? (
                          <p className="shift-appointment-description">{appointment.description}</p>
                        ) : (
                          <p className="shift-appointment-description">No details added.</p>
                        )}
                        {appointment.completion_note ? (
                          <p className="shift-appointment-description">
                            Completion note: {appointment.completion_note}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ))
              : null}
          </div>
        )}
      </div>
    );
  };

  const handleConfirmTakeShift = async () => {
    if (takeShiftInFlightRef.current || showInactiveShiftNotice) return;
    if (!activeShiftInstanceId) {
      setTakeShiftMessage("Shift instance not found.");
      return;
    }
    if (profile?.role !== "Admin") {
      const activeShift = instanceShifts.find((shift) => shift.instanceId === activeShiftInstanceId);
      if (activeShift && startOfDay(activeShift.start).getTime() < todayStartMs) {
        setTakeShiftMessage("Past shifts are locked and can no longer be changed.");
        return;
      }
    }
    const existingAssignment = (weekAssignments[activeShiftInstanceId] ?? []).some(
      (assignment) =>
        assignment.volunteer?.id === session.user.id && assignment.status !== "dropped",
    );
    if (existingAssignment) {
      setTakeShiftMessage("You are already on this shift!");
      return;
    }
    takeShiftInFlightRef.current = true;
    setTakeShiftLoading(true);
    setTakeShiftMessage("");

    const assignmentRole = profile?.role === "Lead" ? "lead" : "regular";
    const nextStatus = takeShiftMode === "join" ? "active" : "pending";
    const requestedAt = new Date().toISOString();

    let requestedAssignmentId: string;
    try {
      const { data: previousAssignments, error: previousAssignmentError } = await assignmentRequest((signal) =>
        supabase
          .from("shift_assignments")
          .select("id, status")
          .eq("shift_instance_id", activeShiftInstanceId)
          .eq("volunteer_id", session.user.id)
          .abortSignal(signal)
          .limit(1),
      );
      if (previousAssignmentError) throw new Error(previousAssignmentError.message);

      const previousAssignment = previousAssignments?.[0];
      if (previousAssignment && previousAssignment.status !== "dropped") {
        setTakeShiftMessage("You are already on this shift!");
        refreshShiftViewsInBackground();
        return;
      }

      const assignmentChanges = {
        status: nextStatus,
        assignment_role: assignmentRole,
        dropped_at: null,
        dropped_reason: null,
        created_at: requestedAt,
      };
      const { data: savedAssignments, error } = await assignmentRequest((signal) =>
        (previousAssignment
          ? supabase
              .from("shift_assignments")
              .update(assignmentChanges)
              .eq("id", previousAssignment.id)
              .eq("volunteer_id", session.user.id)
              .eq("status", "dropped")
          : supabase.from("shift_assignments").insert({
              ...assignmentChanges,
              shift_instance_id: activeShiftInstanceId,
              volunteer_id: session.user.id,
            }))
          .select("id")
          .abortSignal(signal),
      );
      if (error?.code === "23514" && error.message === "Reactivate this volunteer before assigning them a shift.") {
        openTakeShiftPrompt(true);
        return;
      }
      if (error) throw new Error(error.message);
      if (!savedAssignments?.[0]?.id) {
        setTakeShiftMessage("The signup could not be confirmed. Refresh the shift before trying again.");
        return;
      }
      requestedAssignmentId = savedAssignments[0].id;
    } catch (error) {
      setTakeShiftMessage(error instanceof Error ? error.message : "Unable to sign up for this shift.");
      return;
    } finally {
      takeShiftInFlightRef.current = false;
      setTakeShiftLoading(false);
    }

    closeTakeShiftPrompt();
    const requestedShift = instanceShifts.find((shift) => shift.instanceId === activeShiftInstanceId);
    const optimisticShiftInstance =
      requestedShift && activeShiftInstanceId
        ? {
            id: activeShiftInstanceId,
            shift_date: getDateKey(startOfDay(requestedShift.start)),
            starts_at: requestedShift.start.toISOString(),
            ends_at: requestedShift.end.toISOString(),
            template: {
              id: requestedShift.templateId,
              title: requestedShift.title,
            },
          }
        : null;

    if (optimisticShiftInstance) {
      addWeekAssignmentLocally({
        id: requestedAssignmentId,
        shift_instance_id: optimisticShiftInstance.id,
        created_at: new Date().toISOString(),
        status: nextStatus,
        assignment_role: assignmentRole,
        notes: null,
        volunteer: {
          id: session.user.id,
          full_name: session.user.email ?? "You",
          preferred_name: null,
          role: profile?.role ?? null,
        },
        shift_instance: optimisticShiftInstance,
      });

      if (nextStatus === "active") {
        setAssignments((previous) => {
          if (previous.some((assignment) => assignment.id === requestedAssignmentId)) return previous;
          return [
            ...previous,
            {
              id: requestedAssignmentId,
              status: "active",
              assignment_role: assignmentRole,
              shift_instance: {
                ...optimisticShiftInstance,
                notes: null,
              },
            },
          ];
        });
        setPersonalShiftKeys((previous) => {
          const personalShiftKey = `${optimisticShiftInstance.shift_date}-${optimisticShiftInstance.template.id}`;
          if (previous.has(personalShiftKey)) return previous;
          const next = new Set(previous);
          next.add(personalShiftKey);
          return next;
        });
      }
    }

    setAssignmentNotice(nextStatus === "pending" ? "Shift request sent." : "You joined the shift.");
    setShiftInstancesRefreshToken((value) => value + 1);
    refreshShiftViewsInBackground();

    void (async () => {
      if (takeShiftMode === "request") {
        const volunteerName =
          displayProfile?.preferred_name ||
          displayProfile?.full_name ||
          session.user.email ||
          "A volunteer";
        const focusDateUrl =
          requestedShift ? `/?focusDate=${getDateKey(startOfDay(requestedShift.start))}` : "/";
        const approveActionUrl = `/?view=notifications&notificationAction=approve&assignmentId=${requestedAssignmentId}&focusAssignmentId=${requestedAssignmentId}`;
        const denyActionUrl = `/?view=notifications&notificationAction=deny&assignmentId=${requestedAssignmentId}&focusAssignmentId=${requestedAssignmentId}`;
        await sendAdminPush({
          title: "Shift request",
          body: `${volunteerName} Requested to Join (${formatShortShiftRequestLabel({
            starts_at: requestedShift?.start?.toISOString(),
            title: requestedShift?.title,
          })})`,
          url: focusDateUrl,
          actions: [
            { action: "approve-request", title: "Approve" },
            { action: "deny-request", title: "Deny" },
          ],
          data: {
            notification_kind: "pending_shift_request",
            assignment_id: requestedAssignmentId,
            approve_url: approveActionUrl,
            deny_url: denyActionUrl,
          },
        });
        void fetchNotificationsRef.current();
      } else if (nextStatus === "active" && profile?.role === "Regular Volunteer") {
        const volunteerName =
          displayProfile?.preferred_name ||
          displayProfile?.full_name ||
          session.user.email ||
          "A volunteer";
        const shiftAddedBody = formatShiftAddedNotificationLabel(
          requestedShift
            ? {
                starts_at: requestedShift.start.toISOString(),
                title: requestedShift.title,
              }
            : null,
        );
        const shiftUpdateEventError = await recordShiftUpdateNotificationEvent({
          eventType: "added",
          actorId: session.user.id,
          targetUserId: session.user.id,
          shiftInstanceId: activeShiftInstanceId,
          title: `${volunteerName} added`,
          body: shiftAddedBody,
          volunteerName,
          volunteerRole: profile.role,
        });
        const adminPushError = await sendAdminPush({
          title: `${volunteerName} added`,
          body: shiftAddedBody,
        });
        const leadNotifyError = await notifyLeadsOnShiftInstance({
          shiftInstanceId: activeShiftInstanceId,
          excludeVolunteerIds: [session.user.id],
          title: `${volunteerName} added`,
          body: shiftAddedBody,
          notificationType: "shift_added",
        });
        const notificationErrors = [
          shiftUpdateEventError ? `notification center event failed: ${shiftUpdateEventError}` : null,
          adminPushError ? `admin notification failed: ${adminPushError}` : null,
          leadNotifyError,
        ].filter((value): value is string => Boolean(value));
        if (notificationErrors.length > 0) {
          console.warn("Shift signup notification failed", notificationErrors);
        }
        void fetchNotificationsRef.current();
      }
    })().catch((error: unknown) => console.warn("Shift signup notification failed", error));
  };

  const handleAssignmentNotesSave = async () => {
    if (!notesTarget) return;
    setNotesSaving(true);
    setNotesMessage("");
    const isShadowShift = parseOtherAssignmentNote(notesTarget.notes).isShadowShift;
    const volunteerName =
      notesTarget.volunteer?.preferred_name || notesTarget.volunteer?.full_name || "Volunteer";
    const nextNote = isShadowShift
      ? buildShadowShiftAssignmentNote(volunteerName, notesDraft.trim())
      : notesDraft.trim() || null;
    const { error } = await supabase
      .from("shift_assignments")
      .update({ notes: nextNote })
      .eq("id", notesTarget.id);
    if (error) {
      setNotesMessage(error.message);
      setNotesSaving(false);
      return;
    }
    setNotesSaving(false);
    setShowAssignmentNotes(false);
    setNotesTarget(null);
    setNotesDraft("");
    await fetchWeekAssignments();
  };

  const handleShadowShiftToggle = async () => {
    if (!notesTarget?.volunteer?.id) return;
    setNotesSaving(true);
    setNotesMessage("");

    const volunteerName =
      notesTarget.volunteer.preferred_name || notesTarget.volunteer.full_name || "Volunteer";
    const isShadowShift = parseOtherAssignmentNote(notesTarget.notes).isShadowShift;
    const nextNote = isShadowShift
      ? stripShadowShiftAssignmentNote(notesTarget.notes)
      : buildVolunteerShadowShiftNote(volunteerName, notesDraft);
    const { error } = await supabase
      .from("shift_assignments")
      .update({ notes: nextNote })
      .eq("id", notesTarget.id);

    if (error) {
      setNotesMessage(error.message);
      setNotesSaving(false);
      return;
    }

    const updatedTarget = { ...notesTarget, notes: nextNote };
    setNotesTarget(updatedTarget);
    setNotesDraft(isShadowShift ? (nextNote ?? "") : stripShadowShiftAssignmentNote(nextNote) ?? "");
    updateWeekAssignmentsLocally(notesTarget.id, (assignment) => ({
      ...assignment,
      notes: nextNote,
    }));
    setNotesMessage(isShadowShift ? "Shadow shift removed." : "Marked as shadow shift.");
    setNotesSaving(false);
    await fetchWeekAssignments();
  };

  const handleEnableNotifications = async () => {
    setNotificationMessage("");
    setNotificationLoading(true);
    setNotificationAction("enable");
    try {
      await syncPushSubscription({
        requestPermission: true,
        persistPreference: true,
        showFeedback: true,
      });
    } catch (error) {
      setNotificationMessage(getPushSubscriptionErrorMessage(error));
    } finally {
      setNotificationLoading(false);
      setNotificationAction(null);
    }
  };

  const handleDisableNotifications = async () => {
    setNotificationMessage("");
    setNotificationLoading(true);
    setNotificationAction("disable");
    try {
      if ("serviceWorker" in navigator) {
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.all(
          registrations.map(async (registration) => {
            const subscription = await registration.pushManager.getSubscription();
            if (subscription) {
              await subscription.unsubscribe();
            }
          }),
        );
      }

      const { error: removeSubsError } = await supabase
        .from("push_subscriptions")
        .delete()
        .eq("user_id", session.user.id);

      if (removeSubsError) {
        setNotificationMessage(removeSubsError.message);
        return;
      }

      const { error: prefError } = await supabase
        .from("profiles")
        .update({ notification_pref: "email_only" })
        .eq("id", session.user.id);

      if (prefError) {
        setNotificationMessage(prefError.message);
        return;
      }

      setProfileOverride((previous) => ({
        ...(previous ?? {}),
        notification_pref: "email_only",
      }));
      setNotificationMessage("Notifications disabled.");
    } catch (error) {
      setNotificationMessage(
        error instanceof Error ? error.message : "Unable to disable notifications.",
      );
    } finally {
      setNotificationLoading(false);
      setNotificationAction(null);
    }
  };

  const handleNotificationToggle = async (nextEnabled: boolean) => {
    if (nextEnabled) {
      await handleEnableNotifications();
      return;
    }
    await handleDisableNotifications();
  };

  const toShiftDateTimeIso = useCallback(
    (shift: ShiftInstance, timeValue: string) => {
      if (!timeValue) return null;
      const match = timeValue.match(/^(\d{2}):(\d{2})$/);
      if (!match) return null;
      const base = new Date(shift.start);
      base.setHours(Number(match[1]), Number(match[2]), 0, 0);
      if (Number.isNaN(base.getTime())) return null;
      return base.toISOString();
    },
    [],
  );

  const handleOpenAppointments = useCallback(
    async (shift: ShiftInstance) => {
      const resolvedInstanceId = await ensureShiftInstance(shift);
      if (!resolvedInstanceId) return;
      setAppointmentsShift(shift);
      setAppointmentsShiftInstanceId(resolvedInstanceId);
      setAppointmentsMessage("");
      setAppointmentForm({
        id: null,
        kind: "other",
        title: "",
        description: "",
        color: APPOINTMENT_COLOR_OTHER_DEFAULT,
        starts_at: "",
      });
      setExpandedAppointmentIds(new Set());
      setShowAppointments(true);
      setAppointmentNoteDrafts((previous) => {
        const appointments = appointmentsByShift[resolvedInstanceId] ?? [];
        const next = { ...previous };
        appointments.forEach((appointment) => {
          next[appointment.id] = appointment.completion_note ?? "";
        });
        return next;
      });
    },
    [appointmentsByShift, ensureShiftInstance],
  );

  const handleEditAppointment = useCallback((appointment: ShiftAppointment) => {
    setAppointmentsMessage("");
    setAppointmentForm({
      id: appointment.id,
      kind: getAppointmentKindFromColor(appointment.color),
      title: appointment.title ?? "",
      description: appointment.description ?? "",
      color: appointment.color ?? APPOINTMENT_COLOR_OTHER_DEFAULT,
      starts_at: toTimeInputValue(appointment.starts_at),
    });
  }, []);

  const handleSaveAppointment = useCallback(async () => {
    if (!canModifyAppointments) {
      setAppointmentsMessage("Only admins can add or edit appointments.");
      return;
    }
    if (!appointmentsShift || !appointmentsShiftInstanceId) return;
    if (!appointmentForm.title.trim()) {
      setAppointmentsMessage("Title is required.");
      return;
    }
    const startIso = toShiftDateTimeIso(appointmentsShift, appointmentForm.starts_at);
    const isNewAppointment = !appointmentForm.id;

    setAppointmentSaving(true);
    setAppointmentsMessage("");
    const { data: savedAppointment, error } = await saveAppointment({
      id: appointmentForm.id,
      shiftInstanceId: appointmentsShiftInstanceId,
      kind: appointmentForm.kind,
      title: appointmentForm.title,
      description: appointmentForm.description,
      color: appointmentForm.color,
      startsAtIso: startIso,
      userId: session.user.id,
    });
    if (error) {
      setAppointmentsMessage(error);
      setAppointmentSaving(false);
      return;
    }

    if (savedAppointment) {
      setAppointmentsByShift((previous) => {
        const currentAppointments = previous[appointmentsShiftInstanceId] ?? [];
        const withoutSavedAppointment = currentAppointments.filter(
          (appointment) => appointment.id !== savedAppointment.id,
        );
        return {
          ...previous,
          [appointmentsShiftInstanceId]: [...withoutSavedAppointment, savedAppointment].sort(
            compareAppointmentsByTime,
          ),
        };
      });
      setAppointmentNoteDrafts((previous) => ({
        ...previous,
        [savedAppointment.id]: savedAppointment.completion_note ?? "",
      }));
    }

    if (isNewAppointment) {
      const notificationTitle = formatAppointmentNotificationTitle("added", startIso ?? appointmentsShift.start);
      const notificationBody = formatAppointmentDisplayLabel({
        title: appointmentForm.title,
        color: appointmentForm.color,
        starts_at: startIso,
      });
      const adminPushError = await sendAdminPush({
        title: notificationTitle,
        body: notificationBody,
      });
      const leadNotifyError = await notifyLeadsOnShiftInstance({
        shiftInstanceId: appointmentsShiftInstanceId,
        excludeVolunteerIds: [session.user.id],
        title: notificationTitle,
        body: notificationBody,
        notificationType: "shift_added",
      });
      const notificationErrors = [
        adminPushError ? `admin notification failed: ${adminPushError}` : null,
        leadNotifyError,
      ].filter((value): value is string => Boolean(value));
      if (notificationErrors.length > 0) {
        setAppointmentsMessage(`Appointment saved, but ${notificationErrors.join(" | ")}`);
      }
      void fetchNotificationsRef.current();
    }

    setAppointmentForm({
      id: null,
      kind: "other",
      title: "",
      description: "",
      color: APPOINTMENT_COLOR_OTHER_DEFAULT,
      starts_at: "",
    });
    setAppointmentSaving(false);
    const { data: refreshedAppointments, error: refreshError } = await fetchWeekAppointmentsByInstanceIds([
      appointmentsShiftInstanceId,
    ]);
    if (refreshError) {
      setAppointmentsMessage(
        savedAppointment
          ? "Appointment saved, but the appointment list could not refresh. It will appear after reload."
          : refreshError,
      );
      return;
    }
    setAppointmentsByShift((previous) => ({
      ...previous,
      [appointmentsShiftInstanceId]: refreshedAppointments[appointmentsShiftInstanceId] ?? [],
    }));
  }, [
    appointmentForm,
    appointmentsShift,
    appointmentsShiftInstanceId,
    canModifyAppointments,
    session.user.id,
    toShiftDateTimeIso,
  ]);

  const handleDeleteAppointment = useCallback(
    async (appointmentId: string) => {
      if (!canModifyAppointments) {
        setAppointmentsMessage("Only admins can delete appointments.");
        return;
      }
      const deletedAppointment =
        selectedShiftAppointments.find((appointment) => appointment.id === appointmentId) ?? null;
      setAppointmentDeleteId(appointmentId);
      setAppointmentsMessage("");
      const { error } = await deleteAppointmentById(appointmentId);
      if (error) {
        setAppointmentsMessage(error);
        setAppointmentDeleteId(null);
        return;
      }
      if (appointmentForm.id === appointmentId) {
        setAppointmentForm({
          id: null,
          kind: "other",
          title: "",
          description: "",
          color: APPOINTMENT_COLOR_OTHER_DEFAULT,
          starts_at: "",
        });
      }
      if (appointmentsShiftInstanceId) {
        const notificationTitle = formatAppointmentNotificationTitle(
          "deleted",
          deletedAppointment?.starts_at ?? appointmentsShift?.start,
        );
        const notificationBody = deletedAppointment
          ? formatAppointmentDisplayLabel(deletedAppointment)
          : "Appointment";
        const adminPushError = await sendAdminPush({
          title: notificationTitle,
          body: notificationBody,
        });
        const leadNotifyError = await notifyLeadsOnShiftInstance({
          shiftInstanceId: appointmentsShiftInstanceId,
          excludeVolunteerIds: [session.user.id],
          title: notificationTitle,
          body: notificationBody,
          notificationType: "shift_removed",
        });
        const notificationErrors = [
          adminPushError ? `admin notification failed: ${adminPushError}` : null,
          leadNotifyError,
        ].filter((value): value is string => Boolean(value));
        if (notificationErrors.length > 0) {
          setAppointmentsMessage(`Appointment deleted, but ${notificationErrors.join(" | ")}`);
        }
        const eventError = await recordAppointmentNotificationEvent({
          eventType: "deleted",
          actorId: session.user.id,
          appointmentId,
          shiftInstanceId: appointmentsShiftInstanceId,
          title: deletedAppointment?.title ?? "Appointment",
          body: notificationBody,
          color: deletedAppointment?.color ?? null,
          startsAt: deletedAppointment?.starts_at ?? appointmentsShift?.start.toISOString() ?? null,
          endsAt: deletedAppointment?.ends_at ?? null,
          completedAt: deletedAppointment?.completed_at ?? null,
          completionNote: deletedAppointment?.completion_note ?? null,
        });
        if (eventError) {
          setAppointmentsMessage((previous) =>
            previous
              ? `${previous} Notification center event failed: ${eventError}`
              : `Appointment deleted, but notification center event failed: ${eventError}`,
          );
        }
      }
      setAppointmentDeleteId(null);
      await fetchWeekAppointments();
      void fetchNotificationsRef.current();
    },
    [
      appointmentForm.id,
      appointmentsShift,
      appointmentsShiftInstanceId,
      canModifyAppointments,
      fetchWeekAppointments,
      selectedShiftAppointments,
      session.user.id,
    ],
  );

  const handleAppointmentChecklistSave = useCallback(
    async (appointment: ShiftAppointment, completed: boolean, noteOverride?: string) => {
      if (!canUpdateAppointmentChecklist) {
        setAppointmentsMessage("Only leads or admins can update appointment checklists.");
        return;
      }
      const note = noteOverride ?? appointmentNoteDrafts[appointment.id] ?? appointment.completion_note ?? "";
      setAppointmentChecklistSavingId(appointment.id);
      setAppointmentsMessage("");

      const { error } = await updateAppointmentChecklist({
        appointmentId: appointment.id,
        completed,
        note,
        userId: session.user.id,
      });

      if (error) {
        setAppointmentsMessage(error);
        setAppointmentChecklistSavingId(null);
        return;
      }

      const completedAt = completed ? new Date().toISOString() : null;
      setAppointmentsByShift((previous) => {
        const instanceId = appointment.shift_instance_id;
        const currentAppointments = previous[instanceId] ?? [];
        if (currentAppointments.length === 0) return previous;
        const updatedAt = new Date().toISOString();
        return {
          ...previous,
          [instanceId]: currentAppointments.map((item) =>
            item.id === appointment.id
              ? {
                  ...item,
                  completed_at: completedAt,
                  completed_by: completed ? session.user.id : null,
                  completion_note: note.trim() || null,
                  updated_at: updatedAt,
                }
              : item,
          ),
        };
      });
      setAppointmentNoteDrafts((previous) => ({
        ...previous,
        [appointment.id]: note,
      }));
      setAppointmentChecklistSavingId(null);
      if (completed) {
        const notificationTitle = formatAppointmentNotificationTitle(
          "completed",
          appointment.starts_at ?? appointmentsShift?.start,
        );
        const adminPushError = await sendAdminPush({
          title: notificationTitle,
          body: formatAppointmentNotificationBodyWithNote(appointment, note),
        });
        if (adminPushError) {
          setAppointmentsMessage(`Appointment marked complete, but admin notification failed: ${adminPushError}`);
        }
        setAppointmentChecklistTarget(null);
        setAppointmentChecklistNoteDraft("");
        void fetchNotificationsRef.current();
      }
    },
    [appointmentNoteDrafts, appointmentsShift?.start, canUpdateAppointmentChecklist, session.user.id],
  );

  const openAppointmentChecklistPrompt = useCallback((appointment: ShiftAppointment) => {
    setAppointmentsMessage("");
    setAppointmentChecklistTarget(appointment);
    setAppointmentChecklistNoteDraft(appointmentNoteDrafts[appointment.id] ?? appointment.completion_note ?? "");
  }, [appointmentNoteDrafts]);

  const closeAppointmentChecklistPrompt = useCallback(() => {
    setAppointmentChecklistTarget(null);
    setAppointmentChecklistNoteDraft("");
  }, []);

  const toggleAppointmentExpanded = useCallback((appointmentId: string) => {
    setExpandedAppointmentIds((previous) => {
      const next = new Set(previous);
      if (next.has(appointmentId)) {
        next.delete(appointmentId);
      } else {
        next.add(appointmentId);
      }
      return next;
    });
  }, []);

  const handleAssignVolunteer = async (volunteerId: string) => {
    if (assignInFlightRef.current || assignOtherLoading) return;
    if (!assignShiftInstanceId) {
      setAssignMessage("Shift instance not found.");
      return;
    }
    const volunteer = volunteers.find((item) => item.id === volunteerId);
    if (!volunteer) {
      setAssignMessage("Volunteer not found.");
      return;
    }
    if (volunteer.volunteer_inactive_at) {
      setAssignMessage("Reactivate this volunteer before assigning them a shift.");
      return;
    }
    assignInFlightRef.current = true;
    setAssignLoading(true);
    setAssignMessage("");
    try {
      const assignedShift = instanceShifts.find((shift) => shift.instanceId === assignShiftInstanceId);
      const assignmentRole = volunteer.role === "Lead" ? "lead" : "regular";
      const isShadowAssignment = assignOtherMode === "shadow";
      const volunteerName = volunteer.preferred_name || volunteer.full_name || "A volunteer";
      const existingLocalAssignment = (weekAssignments[assignShiftInstanceId] ?? []).find(
        (assignment) => assignment.volunteer?.id === volunteerId,
      );
      const assignmentPayload: {
        shift_instance_id: number;
        volunteer_id: string;
        status: "active";
        assignment_role: "lead" | "regular";
        dropped_at: null;
        dropped_reason: null;
        notes?: string | null;
      } = {
        shift_instance_id: assignShiftInstanceId,
        volunteer_id: volunteerId,
        status: "active",
        assignment_role: assignmentRole,
        dropped_at: null,
        dropped_reason: null,
      };
      const { data: previousAssignments, error: previousAssignmentError } = await assignmentRequest((signal) => supabase
        .from("shift_assignments")
        .select("id, status, created_at, notes")
        .eq("shift_instance_id", assignShiftInstanceId)
        .eq("volunteer_id", volunteerId)
        .abortSignal(signal)
        .limit(1));

      if (previousAssignmentError) {
        setAssignMessage(previousAssignmentError.message);
        return;
      }

      const previousAssignment = previousAssignments?.[0] ?? null;
      if (isShadowAssignment) {
        assignmentPayload.notes = buildVolunteerShadowShiftNote(
          volunteerName,
          previousAssignment?.notes ?? existingLocalAssignment?.notes ?? null,
        );
      }
      // A prior attempt may already have saved before the connection failed.
      // Reconcile that row and close the popup instead of trapping the user.
      const alreadyActive = previousAssignment?.status === "active";
      const needsSave = !alreadyActive || (isShadowAssignment && previousAssignment.notes !== assignmentPayload.notes);
      const saveResult = !needsSave
        ? { data: [previousAssignment], error: null }
        : previousAssignment
        ? await assignmentRequest((signal) => supabase
            .from("shift_assignments")
            .update(assignmentPayload)
            .eq("id", previousAssignment.id)
            .select("id, created_at, notes")
            .abortSignal(signal))
        : await assignmentRequest((signal) => supabase
            .from("shift_assignments")
            .insert(assignmentPayload)
            .select("id, created_at, notes")
            .abortSignal(signal));
      const { data: savedAssignments, error } = saveResult;

      if (error) {
        setAssignMessage(error.message);
        return;
      }

      const savedAssignment = savedAssignments?.[0];
      if (!savedAssignment) {
        setAssignMessage("The assignment could not be confirmed. Please refresh the shift before trying again.");
        return;
      }
      const savedAssignmentId = savedAssignment.id;
      const savedAssignmentCreatedAt = savedAssignment.created_at;
      const savedAssignmentNotes = savedAssignment.notes ?? null;
      addWeekAssignmentLocally({
        id: savedAssignmentId,
        shift_instance_id: assignShiftInstanceId,
        created_at: savedAssignmentCreatedAt,
        status: "active",
        assignment_role: assignmentRole,
        notes: savedAssignmentNotes,
        volunteer: {
          id: volunteer.id,
          full_name: volunteer.full_name,
          preferred_name: volunteer.preferred_name,
          phone: volunteer.phone,
          role: volunteer.role,
        },
        shift_instance: assignedShift
          ? {
              id: assignShiftInstanceId,
              shift_date: getDateKey(startOfDay(assignedShift.start)),
              starts_at: assignedShift.start.toISOString(),
              ends_at: assignedShift.end.toISOString(),
              template: {
                id: assignedShift.templateId,
                title: assignedShift.title,
              },
            }
          : null,
      });
      setShiftInstancesRefreshToken((value) => value + 1);
      closeAssignVolunteerModal();
      setAssignmentNotice(`${volunteerName} ${isShadowAssignment ? "added to the shadow shift" : "added to the shift"}.`);
      refreshShiftViewsInBackground();
      const shiftAddedBody = formatShiftAddedNotificationLabel(
        assignedShift
          ? { starts_at: assignedShift.start.toISOString(), title: assignedShift.title }
          : null,
      );
      if (needsSave) void (async () => {
        const results = await Promise.allSettled([
          recordShiftUpdateNotificationEvent({
            eventType: "added",
            actorId: session.user.id,
            targetUserId: volunteerId,
            shiftInstanceId: assignShiftInstanceId,
            title: `${volunteerName} added`,
            body: shiftAddedBody,
            volunteerName,
            volunteerRole: volunteer.role,
          }),
          sendAdminPush({ title: `${volunteerName} added`, body: shiftAddedBody }),
          notifyLeadsOnShiftInstance({
            shiftInstanceId: assignShiftInstanceId,
            excludeVolunteerIds: [volunteerId],
            title: `${volunteerName} added`,
            body: shiftAddedBody,
            notificationType: "shift_added",
          }),
          sendVolunteerPush({
            userId: volunteerId,
            title: `${volunteerName} added`,
            body: shiftAddedBody,
            notificationType: "shift_added",
            shiftInstanceId: assignShiftInstanceId,
          }),
        ]);
        results.forEach((result) => {
          const error = result.status === "rejected" ? String(result.reason) : result.value;
          if (error && !isExpectedPushSkip(error)) {
            console.warn("Assignment saved, but notification failed:", error);
          }
        });
      })().catch((error) => console.warn("Assignment saved, but notifications failed:", error));
    } catch (error) {
      console.error("Unable to assign volunteer:", error);
      setAssignMessage(error instanceof Error ? error.message : "Unable to confirm the assignment. Please refresh the shift before trying again.");
    } finally {
      assignInFlightRef.current = false;
      setAssignLoading(false);
    }
  };

  const handleAssignOther = useCallback(async () => {
    if (assignInFlightRef.current || assignOtherLoading) return;
    if (!assignShiftInstanceId) {
      setAssignMessage("Shift instance not found.");
      return;
    }
    const label = assignOtherName.trim();
    if (!label) {
      setAssignMessage("Please enter a name for Other.");
      return;
    }

    assignInFlightRef.current = true;
    setAssignOtherLoading(true);
    try {
      setAssignMessage("");
      const details = assignOtherDetails.trim();
      const notes = buildOtherAssignmentNote(label, details);
      const { data: savedAssignments, error } = await assignmentRequest((signal) => supabase.from("shift_assignments").insert({
        shift_instance_id: assignShiftInstanceId,
        volunteer_id: null,
        status: "active",
        assignment_role: "regular",
        notes,
        dropped_at: null,
        dropped_reason: null,
      }).select("id, created_at, notes").abortSignal(signal));

      if (error) {
        setAssignMessage(error.message);
        return;
      }

      const savedAssignment = savedAssignments?.[0];
      if (!savedAssignment) {
        setAssignMessage("The assignment could not be confirmed. Please refresh the shift before trying again.");
        return;
      }
      const assignedShift = instanceShifts.find((shift) => shift.instanceId === assignShiftInstanceId);
      const shiftTitle = assignedShift?.title ?? "Shift";
      const shiftDate = assignedShift
        ? assignedShift.start.toLocaleDateString("en-US", {
            weekday: "long",
            month: "short",
            day: "numeric",
            year: "numeric",
          })
        : "an upcoming date";
      const shiftTime = assignedShift ? formatTimeRangeFromInstance(assignedShift.start, assignedShift.end) : "—";
      const entryLabel = "Other";
      closeAssignVolunteerModal();
      setAssignmentNotice(`${label} added to the shift.`);
      addWeekAssignmentLocally({
        id: savedAssignment.id,
        shift_instance_id: assignShiftInstanceId,
        created_at: savedAssignment.created_at,
        status: "active",
        assignment_role: "regular",
        notes,
        volunteer: null,
        shift_instance: assignedShift
          ? {
              id: assignShiftInstanceId,
              shift_date: getDateKey(startOfDay(assignedShift.start)),
              starts_at: assignedShift.start.toISOString(),
              ends_at: assignedShift.end.toISOString(),
              template: {
                id: assignedShift.templateId,
                title: assignedShift.title,
              },
            }
          : null,
      });
      setShiftInstancesRefreshToken((value) => value + 1);
      refreshShiftViewsInBackground();
      void Promise.allSettled([
        sendAdminPush({
          title: "Shift updated",
          body: `${entryLabel}: ${label} was added to ${shiftTitle}, ${shiftDate} (${shiftTime}).`,
        }),
        notifyLeadsOnShiftInstance({
          shiftInstanceId: assignShiftInstanceId,
          excludeVolunteerIds: [session.user.id],
          title: "Shift updated",
          body: `${entryLabel}: ${label} was added to ${shiftTitle}.`,
          notificationType: "shift_added",
        }),
      ]).then((results) => {
        results.forEach((result) => {
          const error = result.status === "rejected" ? String(result.reason) : result.value;
          if (error) console.warn("Assignment saved, but notification failed:", error);
        });
      }).catch((error) => console.warn("Assignment saved, but notifications failed:", error));
    } catch (error) {
      console.error("Unable to add Other:", error);
      setAssignMessage(error instanceof Error ? error.message : "Unable to confirm the assignment. Please refresh the shift before trying again.");
    } finally {
      assignInFlightRef.current = false;
      setAssignOtherLoading(false);
    }
  }, [
    addWeekAssignmentLocally,
    assignOtherLoading,
    assignOtherDetails,
    assignOtherName,
    assignShiftInstanceId,
    closeAssignVolunteerModal,
    refreshShiftViewsInBackground,
    instanceShifts,
    session.user.id,
  ]);

  const approveShiftRequest = async (assignmentId: string) => {
    const { error } = await approveNotificationAssignment(assignmentId);
    if (error) return { error, warnings: [] as string[] };

    updateWeekAssignmentsLocally(assignmentId, (assignment) => ({ ...assignment, status: "active" }));
    removeNotificationFromList(assignmentId);
    const approvalNotificationErrors: string[] = [];
    try {
      let approvedRequest = notifications.find(
        (item): item is ShiftAssignmentDetail => item.id === assignmentId && !isAppointmentNotification(item),
      );
      if (!approvedRequest) {
        const { data: approvedData } = await fetchAssignmentById(assignmentId);
        approvedRequest = approvedData ?? undefined;
      }
      const approvedVolunteerId = approvedRequest?.volunteer?.id;
      const approvedVolunteerName =
        approvedRequest?.volunteer?.preferred_name ||
        approvedRequest?.volunteer?.full_name ||
        "A volunteer";
      const approvedShiftInstanceId = approvedRequest?.shift_instance?.id;
      const approvedShiftTitle = approvedRequest?.shift_instance?.template?.title ?? "your shift";
      const approvedShiftLabel = formatShiftAddedNotificationLabel(approvedRequest?.shift_instance);
      if (approvedVolunteerId) {
        const pushError = await sendVolunteerPush({
          userId: approvedVolunteerId,
          title: "Shift approved",
          body: `Your request for ${approvedShiftTitle} was approved.`,
          notificationType: "shift_approved",
        });
        if (pushError && !isExpectedPushSkip(pushError)) {
          approvalNotificationErrors.push(`push notification failed: ${pushError}`);
        }
      }

      if (approvedShiftInstanceId) {
        const shiftUpdateEventError = await recordShiftUpdateNotificationEvent({
          eventType: "approved",
          actorId: session.user.id,
          targetUserId: approvedVolunteerId ?? null,
          shiftInstanceId: approvedShiftInstanceId,
          title: `${approvedVolunteerName} added`,
          body: approvedShiftLabel,
          volunteerName: approvedVolunteerName,
          volunteerRole: toNotificationVolunteerRole(approvedRequest?.volunteer?.role),
        });
        if (shiftUpdateEventError) {
          approvalNotificationErrors.push(`notification center event failed: ${shiftUpdateEventError}`);
        }
        const adminPushError = await sendAdminPush({
          title: `${approvedVolunteerName} added`,
          body: approvedShiftLabel,
        });
        if (adminPushError) {
          approvalNotificationErrors.push(`admin notification failed: ${adminPushError}`);
        }
        const leadNotifyError = await notifyLeadsOnShiftInstance({
          shiftInstanceId: approvedShiftInstanceId,
          excludeVolunteerIds: [approvedVolunteerId, session.user.id].filter(
            (value): value is string => Boolean(value),
          ),
          title: `${approvedVolunteerName} added`,
          body: approvedShiftLabel,
          notificationType: "shift_added",
        });
        if (leadNotifyError) {
          approvalNotificationErrors.push(leadNotifyError);
        }
      }
    } catch (error) {
      approvalNotificationErrors.push(
        `notification failed: ${error instanceof Error ? error.message : "Unexpected error"}`,
      );
    }
    return { error: null, warnings: approvalNotificationErrors };
  };

  const handleNotificationDecision = async (
    assignmentId: string,
    decision: "approve" | "deny",
  ) => {
    if (!isAdminAccount) {
      setNotificationsMessage("Only admins can approve or deny requests.");
      return;
    }
    if (notificationApprovalInFlightRef.current) return;
    if (decision === "deny") {
      setDenyTargetId(assignmentId);
      setDenyReason("");
      setShowDenyPrompt(true);
      return;
    }

    notificationApprovalInFlightRef.current = true;
    setNotificationsLoading(true);
    setNotificationsMessage("");
    try {
      const { error, warnings } = await approveShiftRequest(assignmentId);
      if (error) setNotificationsMessage(error);
      else if (warnings.length > 0) {
        setNotificationsMessage(`Approved, but ${warnings.join(" | ")}`);
      }
    } catch (error) {
      setNotificationsMessage(error instanceof Error ? error.message : "Could not approve request.");
    } finally {
      notificationApprovalInFlightRef.current = false;
      setNotificationsLoading(false);
      refreshShiftViewsInBackground();
    }
  };

  const handleApproveAllRequests = async () => {
    if (!isAdminAccount || notificationsLoading || notificationApprovalInFlightRef.current) return;
    const requests = notifications.filter(isAdminRequestNotification);
    if (requests.length < 2) return;

    notificationApprovalInFlightRef.current = true;
    setNotificationsLoading(true);
    setNotificationsMessage("");
    setBulkApprovalProgress({ completed: 0, total: requests.length });
    let approvedCount = 0;
    let notificationWarningCount = 0;
    const errors: string[] = [];
    try {
      for (const [index, request] of requests.entries()) {
        try {
          const { error, warnings } = await approveShiftRequest(request.id);
          if (error) errors.push(error);
          else {
            approvedCount += 1;
            if (warnings.length > 0) notificationWarningCount += 1;
          }
        } catch (error) {
          errors.push(error instanceof Error ? error.message : "Unexpected error");
        }
        setBulkApprovalProgress({ completed: index + 1, total: requests.length });
      }
      const messages = [`Approved ${approvedCount} of ${requests.length} shift requests.`];
      if (errors.length > 0) {
        messages.push(`${errors.length} could not be approved. Please retry the remaining requests. ${[...new Set(errors)].join(" | ")}`);
      }
      if (notificationWarningCount > 0) {
        messages.push(`Notifications could not be fully delivered for ${notificationWarningCount} approved request(s).`);
      }
      setNotificationsMessage(messages.join(" "));
    } finally {
      notificationApprovalInFlightRef.current = false;
      setBulkApprovalProgress(null);
      setNotificationsLoading(false);
      refreshShiftViewsInBackground();
    }
  };

  const handleConfirmDeny = async () => {
    if (notificationApprovalInFlightRef.current) return;
    if (!isAdminAccount) {
      setNotificationsMessage("Only admins can deny requests.");
      return;
    }
    if (!denyTargetId) return;
    if (!denyReason.trim()) {
      setNotificationsMessage("Please add a denial reason.");
      return;
    }
    setNotificationsLoading(true);
    setNotificationsMessage("");

    let deniedRequest = notifications.find(
      (item): item is ShiftAssignmentDetail => item.id === denyTargetId && !isAppointmentNotification(item),
    );
    if (!deniedRequest) {
      const { data: deniedData } = await fetchAssignmentById(denyTargetId);
      deniedRequest = deniedData ?? undefined;
    }

    const { error } = await denyNotificationAssignment(denyTargetId, denyReason.trim());

    if (error) {
      setNotificationsMessage(error);
      setNotificationsLoading(false);
      return;
    }

    setShowDenyPrompt(false);
    setDenyTargetId(null);
    setDenyReason("");

    const deniedVolunteerId = deniedRequest?.volunteer?.id;
    const deniedVolunteerName =
      deniedRequest?.volunteer?.preferred_name ||
      deniedRequest?.volunteer?.full_name ||
      "A volunteer";
    const deniedShiftTitle = deniedRequest?.shift_instance?.template?.title ?? "your shift";
    const denyNotificationErrors: string[] = [];
    const adminPushError = await sendAdminPush({
      title: "Shift denied",
      body: `${deniedVolunteerName}'s request for ${deniedShiftTitle} was denied.`,
    });
    if (adminPushError) {
      denyNotificationErrors.push(`admin notification failed: ${adminPushError}`);
    }
    if (deniedVolunteerId) {
      const pushError = await sendVolunteerPush({
        userId: deniedVolunteerId,
        title: "Shift denied",
        body: `Your request for ${deniedShiftTitle} was denied. Reason: ${denyReason.trim()}`,
        notificationType: "shift_removed",
        shiftInstanceId: deniedRequest?.shift_instance?.id ?? undefined,
      });
      if (pushError && !isExpectedPushSkip(pushError)) {
        denyNotificationErrors.push(`push notification failed: ${pushError}`);
      }
    }
    if (denyNotificationErrors.length > 0) {
      setNotificationsMessage(`Denied, but ${denyNotificationErrors.join(" | ")}`);
    }

    removeAssignmentLocally(denyTargetId);
    removeNotificationFromList(denyTargetId);
    setNotificationsLoading(false);
    refreshShiftViewsInBackground();
  };

  const openRemovePrompt = (assignment: ShiftAssignmentDetail, reason = "") => {
    setRemoveTarget(assignment);
    setRemoveReason(reason);
    setCustomRemoveReason("");
    setRemoveMessage("");
    setShowRemovePrompt(true);
  };

  const handleRemoveVolunteer = async () => {
    if (!removeTarget || removeLoading) return;
    const isNoShow = removeReason === NO_SHOW_REASON;
    if (!isNoShow && !isAdminAccount) return;
    const reason = removeReason === "other" ? customRemoveReason.trim() : removeReason;
    if (removeReason === "other" && !reason) {
      setRemoveMessage("Enter a removal reason or choose No reason.");
      return;
    }
    setRemoveLoading(true);
    setRemoveMessage("");

    const result = isNoShow
      ? await supabase.rpc("mark_shift_no_show", { target_assignment_id: removeTarget.id })
      : await supabase
          .from("shift_assignments")
          .update({
            status: "dropped",
            dropped_at: new Date().toISOString(),
            dropped_reason: reason ? `${ADMIN_REMOVAL_REASON_PREFIX}${reason}` : ADMIN_REMOVAL_REASON,
          })
          .eq("id", removeTarget.id)
          .neq("status", "dropped")
          .select("id")
          .maybeSingle();

    if (result.error || (!isNoShow && !result.data)) {
      setRemoveMessage(result.error?.message ?? "This entry is no longer on the shift.");
      setRemoveLoading(false);
      return;
    }

    const removedPersonalShiftKey =
      removeTarget.volunteer?.id === session.user.id ? getPersonalShiftKeyForAssignment(removeTarget) : null;
    removeAssignmentLocally(removeTarget.id, removedPersonalShiftKey);

    if (isNoShow) {
      setAssignmentNotice("Volunteer marked no call, no show.");
    }

    if (!isAdminAccount) {
      setShowRemovePrompt(false);
      setRemoveTarget(null);
      setRemoveLoading(false);
      refreshShiftViewsInBackground();
      return;
    }

    const adminName =
      displayProfile?.preferred_name || displayProfile?.full_name || session.user.email || "An admin";
    const removeTargetLabel = parseOtherAssignmentNote(removeTarget.notes).name;
    const volunteerName =
      removeTarget.volunteer?.preferred_name ||
      removeTarget.volunteer?.full_name ||
      removeTargetLabel ||
      "A volunteer";
    const removedVolunteerId = removeTarget.volunteer?.id;
    const removedShiftInstanceId = removeTarget.shift_instance?.id;
    const removalNotificationErrors: string[] = [];
    const removedShiftTitle = removeTarget.shift_instance?.template?.title ?? "Shift";
    const removedShiftLabel = formatDroppedShiftNotificationLabel(removeTarget.shift_instance);
    const adminPushError = await sendAdminPush({
      title: "Shift Dropped",
      body: `${volunteerName}\n${removedShiftLabel}`,
    });
    if (adminPushError) {
      removalNotificationErrors.push(`admin notification failed: ${adminPushError}`);
    }
    if (removedVolunteerId) {
      const volunteerPushError = await sendVolunteerPush({
        userId: removedVolunteerId,
        title: "Shift Removed",
        body: `${adminName} Removed You From ${removedShiftTitle}\n${removedShiftLabel}`,
        notificationType: "shift_removed",
        shiftInstanceId: removedShiftInstanceId ?? undefined,
      });
      if (volunteerPushError) {
        removalNotificationErrors.push(`push notification failed: ${volunteerPushError}`);
      }
    }
    if (removedShiftInstanceId) {
      const shiftUpdateEventError = await recordShiftUpdateNotificationEvent({
        eventType: "removed",
        actorId: session.user.id,
        targetUserId: removedVolunteerId ?? null,
        shiftInstanceId: removedShiftInstanceId,
        title: "Shift Removed",
        body: `${volunteerName}\n${removedShiftLabel}`,
        volunteerName,
        volunteerRole: toNotificationVolunteerRole(removeTarget.volunteer?.role),
      });
      if (shiftUpdateEventError) {
        removalNotificationErrors.push(`notification center event failed: ${shiftUpdateEventError}`);
      }
      const leadNotifyError = await notifyLeadsOnShiftInstance({
        shiftInstanceId: removedShiftInstanceId,
        excludeVolunteerIds: [session.user.id, removedVolunteerId].filter(
          (value): value is string => Boolean(value),
        ),
        title: "Shift Dropped",
        body: `${volunteerName}\n${removedShiftLabel}`,
        notificationType: "shift_dropped",
      });
      if (leadNotifyError) {
        removalNotificationErrors.push(leadNotifyError);
      }
    }
    if (removalNotificationErrors.length > 0) {
      setAssignmentsMessage(`Volunteer Removed, But ${removalNotificationErrors.join(" | ")}`);
    }

    setShowRemovePrompt(false);
    setRemoveTarget(null);
    setRemoveMessage("");
    setRemoveLoading(false);

    refreshShiftViewsInBackground();
  };

  const handleDropShift = async () => {
    if (!dropTargetId || dropInFlightRef.current) return;
    const isVolunteerDrop = !isAdminAccount;
    const calendarAssignment = dropTargetShiftContext?.shift_instance_id != null
      ? weekAssignments[dropTargetShiftContext.shift_instance_id]?.find((assignment) => assignment.id === dropTargetId)
      : undefined;
    const targetAssignment = assignments.find((assignment) => assignment.id === dropTargetId) ?? calendarAssignment;
    const targetShift = targetAssignment?.shift_instance ?? dropTargetShiftContext;
    const targetShiftInstanceId =
      targetAssignment?.shift_instance?.id ?? dropTargetShiftContext?.shift_instance_id ?? null;
    const targetDay = getShiftDayStart(targetShift);
    if (isVolunteerDrop && targetDay && targetDay.getTime() < todayStartMs) {
      setDropMessage("Past shifts are locked and can no longer be changed.");
      return;
    }

    const reason = dropReason.trim();
    if (isVolunteerDrop && !reason) {
      setDropMessage("Please add a drop reason.");
      return;
    }

    dropInFlightRef.current = true;
    setDropLoading(true);
    setDropMessage("");

    let updated = false;
    try {
      const { data, error } = await assignmentRequest((signal) => supabase
        .from("shift_assignments")
        .update({
          status: "dropped",
          dropped_at: new Date().toISOString(),
          dropped_reason: isVolunteerDrop ? `${SELF_DROP_REASON_PREFIX} ${reason}` : ADMIN_REMOVAL_REASON,
        })
        .eq("id", dropTargetId)
        .eq("volunteer_id", session.user.id)
        .neq("status", "dropped")
        .select("id")
        .abortSignal(signal)
        .maybeSingle());
      if (error) throw new Error(error.message);
      updated = Boolean(data?.id);

      // A retry can find the row already dropped after a lost response.
      if (!updated) {
        const { data: existing, error: readError } = await assignmentRequest((signal) => supabase
          .from("shift_assignments")
          .select("status")
          .eq("id", dropTargetId)
          .eq("volunteer_id", session.user.id)
          .abortSignal(signal)
          .maybeSingle());
        if (readError) throw new Error(readError.message);
        if (existing?.status !== "dropped") {
          setDropMessage("The drop could not be confirmed. Refresh your shifts before trying again.");
          return;
        }
      }
    } catch (error) {
      setDropMessage(error instanceof Error ? error.message : "Unable to drop this shift.");
      return;
    } finally {
      dropInFlightRef.current = false;
      setDropLoading(false);
    }

    setShowDropReason(false);
    setShowDropConfirm(false);
    setDropTargetId(null);
    setDropReason("");
    setDropTargetShiftContext(null);
    removeAssignmentLocally(dropTargetId, getPersonalShiftKeyForAssignment(targetAssignment));
    setAssignmentNotice("Shift dropped.");
    refreshShiftViewsInBackground();

    if (updated) void (async () => {
      const actorName =
        displayProfile?.preferred_name || displayProfile?.full_name || session.user.email || "A volunteer";
      const dropNotificationErrors: string[] = [];
      const droppedShiftLabel = formatDroppedShiftNotificationLabel(targetShift);
      const adminPushError = await sendAdminPush({
        title: "Shift Dropped",
        body: `${actorName}\n${droppedShiftLabel}`,
      });
      if (adminPushError) {
        dropNotificationErrors.push(`admin notification failed: ${adminPushError}`);
      }
      if (isVolunteerDrop && targetShiftInstanceId) {
        const shiftUpdateEventError = await recordShiftUpdateNotificationEvent({
          eventType: "dropped",
          actorId: session.user.id,
          targetUserId: session.user.id,
          shiftInstanceId: targetShiftInstanceId,
          title: "Shift Dropped",
          body: `${actorName}\n${droppedShiftLabel}`,
          volunteerName: actorName,
          volunteerRole: displayProfile?.role ?? null,
        });
        if (shiftUpdateEventError) {
          dropNotificationErrors.push(`notification center event failed: ${shiftUpdateEventError}`);
        }
        const leadNotifyError = await notifyLeadsOnShiftInstance({
          shiftInstanceId: targetShiftInstanceId,
          excludeVolunteerIds: [session.user.id],
          title: "Shift Dropped",
          body: `${actorName}\n${droppedShiftLabel}`,
          notificationType: "shift_dropped",
        });
        if (leadNotifyError) {
          dropNotificationErrors.push(leadNotifyError);
        }
      }
      if (dropNotificationErrors.length > 0) {
        console.warn("Shift drop notification failed", dropNotificationErrors);
      }
    })().catch((error: unknown) => console.warn("Shift drop notification failed", error));
  };

  useEffect(() => {
    if (showMyShifts) {
      setMyShiftsPage(0);
    }
  }, [showMyShifts, assignmentsForDisplay.length]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const viewParam = params.get("view");
    if (viewParam === "notifications") {
      setShowNotifications(true);
      setShowMenu(false);
    }
    const notificationActionParam = params.get("notificationAction");
    const assignmentIdParam = params.get("assignmentId");
    if (
      assignmentIdParam &&
      (notificationActionParam === "approve" || notificationActionParam === "deny")
    ) {
      setPendingNotificationUrlAction({
        action: notificationActionParam,
        assignmentId: assignmentIdParam,
      });
      params.delete("notificationAction");
      params.delete("assignmentId");
      const nextQuery = params.toString();
      const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ""}${window.location.hash}`;
      window.history.replaceState(null, "", nextUrl);
    }
    const focusAssignmentIdParam = params.get("focusAssignmentId");
    if (focusAssignmentIdParam) {
      setNotificationFocusAssignmentId(focusAssignmentIdParam);
      params.delete("focusAssignmentId");
      const nextQuery = params.toString();
      const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ""}${window.location.hash}`;
      window.history.replaceState(null, "", nextUrl);
    }
    const focusDateParam = params.get("focusDate");
    if (focusDateParam) {
      setCalendarFocusDateKeyFromUrl(focusDateParam);
      params.delete("focusDate");
      const nextQuery = params.toString();
      const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ""}${window.location.hash}`;
      window.history.replaceState(null, "", nextUrl);
    }
  }, []);

  useEffect(() => {
    if (!pendingNotificationUrlAction) return;
    if (!showNotifications) return;
    if (!isAdminAccount) {
      setPendingNotificationUrlAction(null);
      return;
    }
    void handleNotificationDecision(
      pendingNotificationUrlAction.assignmentId,
      pendingNotificationUrlAction.action,
    );
    setPendingNotificationUrlAction(null);
  }, [pendingNotificationUrlAction, showNotifications, isAdminAccount]);

  useEffect(() => {
    const missingIds = Array.from(
      new Set(
        notifications
          .map((item) => {
            const hasShiftDate = Boolean(item.shift_instance?.starts_at || item.shift_instance?.shift_date);
            if (hasShiftDate) return null;
            const rawId = item.shift_instance?.id ?? item.shift_instance_id ?? null;
            return Number.isInteger(rawId) ? Number(rawId) : null;
          })
          .filter((value): value is number => Boolean(value) && !notificationShiftFallbacks[value]),
      ),
    );
    if (missingIds.length === 0) return;

    let cancelled = false;
    void (async () => {
      const { data, error } = await supabase
        .from("shift_instances")
        .select(
          `
          id,
          shift_date,
          starts_at,
          ends_at,
          template:shift_templates (
            id,
            title
          )
        `,
        )
        .in("id", missingIds);
      if (cancelled || error || !data) return;
      setNotificationShiftFallbacks((prev) => {
        const next = { ...prev };
        (data as unknown as ShiftAssignmentDetail["shift_instance"][]).forEach((item) => {
          if (!item?.id) return;
          next[item.id] = {
            id: item.id,
            shift_date: item.shift_date ?? null,
            starts_at: item.starts_at ?? null,
            ends_at: item.ends_at ?? null,
            template: item.template ?? null,
          };
        });
        return next;
      });
    })();

    return () => {
      cancelled = true;
    };
  }, [notifications, notificationShiftFallbacks]);

  useEffect(() => {
    if (!showNotifications || !notificationFocusAssignmentId) return;
    if (notifications.length === 0) return;

    const targetId = `notification-${notificationFocusAssignmentId}`;
    let attempts = 0;
    const scrollToTarget = () => {
      const target = document.getElementById(targetId);
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.classList.add("notification-card-focus");
        window.setTimeout(() => target.classList.remove("notification-card-focus"), 1800);
        setNotificationFocusAssignmentId(null);
        return;
      }
      if (attempts < 8) {
        attempts += 1;
        window.setTimeout(scrollToTarget, 120);
      }
    };

    window.setTimeout(scrollToTarget, 80);
  }, [showNotifications, notifications, notificationFocusAssignmentId]);

  useEffect(() => {
    if (!calendarFocusDateKeyFromUrl) return;
    const parsedDate = parseDateOnly(calendarFocusDateKeyFromUrl);
    if (!parsedDate) {
      setCalendarFocusDateKeyFromUrl(null);
      return;
    }
    const targetWeekStart = getWeekStart(startOfDay(parsedDate), true);
    const currentWeekStart = getWeekStart(startOfDay(today), true);
    const rawOffset = Math.floor(diffInDays(currentWeekStart, targetWeekStart) / 7);
    const clampedOffset = Math.min(maxWeekOffset, Math.max(0, rawOffset));

    setShowNotifications(false);
    setCalendarRangeMode("week");
    setWeekOffset(clampedOffset);

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        scrollToDateKey(calendarFocusDateKeyFromUrl);
        window.setTimeout(() => scrollToDateKey(calendarFocusDateKeyFromUrl), 200);
      });
    });
    setCalendarFocusDateKeyFromUrl(null);
  }, [calendarFocusDateKeyFromUrl, today, maxWeekOffset]);

  // Removed focus refresh to avoid reloading view on tab switch.

  const saveRecentCalendarView = useCallback(() => {
    if (typeof window === "undefined") return;
    if (!recentCalendarRestoreDoneRef.current) return;
    const nextScrollY = Math.max(0, window.scrollY);
    scrollYRef.current = nextScrollY;
    writeStoredJson(getRecentCalendarViewStorageKey(session.user.id), {
      savedAt: Date.now(),
      scrollY: nextScrollY,
      calendarRangeMode,
      weekOffset,
      monthOffset,
    } satisfies RecentCalendarView);
  }, [calendarRangeMode, monthOffset, session.user.id, weekOffset]);

  useEffect(() => {
    saveRecentCalendarView();
  }, [saveRecentCalendarView]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        saveRecentCalendarView();
      }
    };
    const handlePageHide = () => {
      saveRecentCalendarView();
    };
    const handleWindowBlur = () => {
      saveRecentCalendarView();
    };
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [saveRecentCalendarView]);

  useEffect(() => {
    let ticking = false;
    const handleScroll = () => {
      scrollYRef.current = Math.max(0, window.scrollY);
      if (ticking) return;
      ticking = true;
      window.setTimeout(() => {
        ticking = false;
        saveRecentCalendarView();
      }, 500);
    };
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", handleScroll);
    };
  }, [saveRecentCalendarView]);

  useEffect(() => {
    if (!showMenu) return;
    const handleClick = (event: MouseEvent) => {
      if (!menuRef.current) return;
      if (menuRef.current.contains(event.target as Node)) return;
      setShowMenu(false);
      setShowInfoMenu(false);
    };
    document.addEventListener("click", handleClick);
    return () => {
      document.removeEventListener("click", handleClick);
    };
  }, [showMenu]);

  const getTodayShiftScrollPreference = () => {
    const hour = new Date().getHours();
    return hour < 11 ? ("morning" as const) : ("evening" as const);
  };

  const getShiftScrollPreference = (shiftTitle: string) =>
    /morning/i.test(shiftTitle)
      ? ("morning" as const)
      : /evening/i.test(shiftTitle)
        ? ("evening" as const)
        : getTodayShiftScrollPreference();

  const getClosestUpcomingShiftTarget = () => {
    const now = new Date();
    const visibleUpcomingShift = instanceShifts
      .filter((shift) => shift.end.getTime() > now.getTime())
      .sort((left, right) => {
        const startDiff = left.start.getTime() - right.start.getTime();
        if (startDiff !== 0) return startDiff;
        return left.title.localeCompare(right.title);
      })[0];

    if (visibleUpcomingShift) {
      return {
        dateKey: getDateKey(startOfDay(visibleUpcomingShift.start)),
        preference: getShiftScrollPreference(visibleUpcomingShift.title),
        shiftInstanceId: visibleUpcomingShift.instanceId,
      };
    }

    const activeTemplates = templates.filter((template) => template.is_active !== false);
    let bestTarget: { startsAt: Date; title: string } | null = null;
    for (let dayOffset = 0; dayOffset <= 366; dayOffset += 1) {
      const day = addDays(startOfDay(now), dayOffset);
      activeTemplates.forEach((template) => {
        const startsAtIso = toIsoForDateAndTime(day, resolveTemplateStartTime(template));
        const endsAtIso = toIsoForDateAndTime(day, resolveTemplateEndTime(template));
        if (!startsAtIso || !endsAtIso) return;
        const startsAt = new Date(startsAtIso);
        const endsAt = new Date(endsAtIso);
        if (
          Number.isNaN(startsAt.getTime()) ||
          Number.isNaN(endsAt.getTime()) ||
          endsAt.getTime() <= now.getTime()
        ) {
          return;
        }
        if (
          !bestTarget ||
          startsAt.getTime() < bestTarget.startsAt.getTime() ||
          (startsAt.getTime() === bestTarget.startsAt.getTime() &&
            template.title.localeCompare(bestTarget.title) < 0)
        ) {
          bestTarget = { startsAt, title: template.title };
        }
      });
      if (bestTarget && getDateKey(bestTarget.startsAt) === getDateKey(day)) break;
    }

    if (!bestTarget) {
      return {
        dateKey: getDateKey(startOfDay(now)),
        preference: getTodayShiftScrollPreference(),
        shiftInstanceId: null,
      };
    }

    return {
      dateKey: getDateKey(startOfDay(bestTarget.startsAt)),
      preference: getShiftScrollPreference(bestTarget.title),
      shiftInstanceId: null,
    };
  };

  const scrollDayCardToShiftSection = (
    dayCard: HTMLDivElement,
    preference: "morning" | "evening",
    shiftInstanceId?: number | null,
  ) => {
    const shiftBlocks = Array.from(dayCard.querySelectorAll<HTMLDivElement>(".shift-block"));
    if (shiftBlocks.length === 0) return;

    const targetByInstanceId =
      shiftInstanceId != null
        ? shiftBlocks.find((block) => block.dataset.shiftInstanceId === String(shiftInstanceId)) ?? null
        : null;
    const blockWithTitle = (pattern: RegExp) =>
      shiftBlocks.find((block) => {
        const title = block.querySelector(".shift-block-title")?.textContent ?? "";
        return pattern.test(title);
      }) ?? null;

    const targetBlock =
      targetByInstanceId ??
      (preference === "morning"
        ? blockWithTitle(/morning/i) ?? shiftBlocks[0]
        : blockWithTitle(/evening/i) ?? shiftBlocks[shiftBlocks.length - 1]);

    if (!targetBlock) return;
    const topOffset = isMobile ? 104 : 132;
    const nextTop = Math.max(0, window.scrollY + targetBlock.getBoundingClientRect().top - topOffset);
    window.scrollTo({ top: nextTop, behavior: "smooth" });
  };

  const scrollToDateKey = (
    dateKey: string,
    attempt = 0,
    options?: { focusShiftSection?: "morning" | "evening" | null; focusShiftInstanceId?: number | null },
  ) => {
    const target = document.getElementById(`day-${dateKey}`) as HTMLDivElement | null;
    if (!target) {
      if (attempt < 12) {
        window.setTimeout(() => scrollToDateKey(dateKey, attempt + 1, options), 80);
      }
      return;
    }

    target.scrollIntoView({ behavior: "smooth", block: "start", inline: "nearest" });
    if (options?.focusShiftSection) {
      window.setTimeout(() => {
        scrollDayCardToShiftSection(target, options.focusShiftSection, options.focusShiftInstanceId);
      }, 140);
    }
  };

  const jumpToNotificationShift = (item: AppNotificationItem) => {
    const shift =
      item.shift_instance ??
      (() => {
        const rawId = item.shift_instance_id ?? null;
        if (!Number.isInteger(rawId)) return null;
        return notificationShiftFallbacks[Number(rawId)] ?? null;
      })();
    if (!shift) return;
    let targetDate: Date | null = null;
    if (shift.starts_at) {
      const parsed = new Date(shift.starts_at);
      if (!Number.isNaN(parsed.getTime())) {
        targetDate = startOfDay(parsed);
      }
    }
    if (!targetDate && shift.shift_date) {
      const parsed = parseDateOnly(shift.shift_date);
      if (parsed) targetDate = startOfDay(parsed);
    }
    if (!targetDate) return;

    const targetWeekStart = getWeekStart(targetDate, true);
    const currentWeekStart = getWeekStart(startOfDay(today), true);
    const rawOffset = Math.floor(diffInDays(currentWeekStart, targetWeekStart) / 7);
    const clampedOffset = Math.min(maxWeekOffset, Math.max(0, rawOffset));
    const targetKey = getDateKey(targetDate);

    setShowNotifications(false);
    setCalendarRangeMode("week");
    setWeekOffset(clampedOffset);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        scrollToDateKey(targetKey);
        window.setTimeout(() => scrollToDateKey(targetKey), 200);
      });
    });
  };

  useEffect(() => {
    if (todayJumpToken === 0) return;
    if (calendarRangeMode === "week" && weekOffset !== 0) return;
    if (calendarRangeMode === "month" && monthOffset !== 0) return;
    const targetKey = getDateKey(startOfDay(new Date()));
    const target = getClosestUpcomingShiftTarget();
    const shiftSectionPreference =
      target.dateKey === targetKey ? target.preference : getTodayShiftScrollPreference();
    const focusShiftInstanceId = target.dateKey === targetKey ? target.shiftInstanceId : null;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        scrollToDateKey(targetKey, 0, {
          focusShiftSection: shiftSectionPreference,
          focusShiftInstanceId,
        });
        window.setTimeout(
          () =>
            scrollToDateKey(targetKey, 0, {
              focusShiftSection: shiftSectionPreference,
              focusShiftInstanceId,
            }),
          200,
        );
      });
    });
  }, [todayJumpToken, weekOffset, monthOffset, calendarRangeMode, todayKey]);

  useEffect(() => {
    if (recentCalendarRestoreDoneRef.current) return;
    if (!recentCalendarView) return;
    if (loading) return;
    if (templates.length > 0 && instanceShifts.length === 0) return;

    recentCalendarRestoreDoneRef.current = true;
    const targetScrollY = recentCalendarView.scrollY;
    scrollYRef.current = targetScrollY;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        window.scrollTo({ top: targetScrollY, behavior: "auto" });
        window.setTimeout(() => {
          window.scrollTo({ top: targetScrollY, behavior: "auto" });
        }, 180);
      });
    });
  }, [instanceShifts.length, loading, recentCalendarView, templates.length]);

  useEffect(() => {
    if (initialTodayScrollDoneRef.current) return;
    if (loading) return;
    if (templates.length > 0 && instanceShifts.length === 0) return;
    if (calendarRangeMode !== "week") {
      setCalendarRangeMode("week");
      return;
    }

    const target = getClosestUpcomingShiftTarget();
    const parsedTargetDate = parseDateOnly(target.dateKey);
    if (!parsedTargetDate) return;
    const targetWeekStart = getWeekStart(startOfDay(parsedTargetDate), true);
    const currentWeekStart = getWeekStart(startOfDay(today), true);
    const rawOffset = Math.floor(diffInDays(currentWeekStart, targetWeekStart) / 7);
    const clampedOffset = Math.min(maxWeekOffset, Math.max(0, rawOffset));
    if (weekOffset !== clampedOffset) {
      setWeekOffset(clampedOffset);
      return;
    }

    initialTodayScrollDoneRef.current = true;

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        scrollToDateKey(target.dateKey, 0, {
          focusShiftSection: target.preference,
          focusShiftInstanceId: target.shiftInstanceId,
        });
        window.setTimeout(
          () =>
            scrollToDateKey(target.dateKey, 0, {
              focusShiftSection: target.preference,
              focusShiftInstanceId: target.shiftInstanceId,
            }),
          200,
        );
      });
    });
  }, [calendarRangeMode, weekOffset, loading, instanceShifts, templates, today, maxWeekOffset]);

  const handleTodayClick = () => {
    const now = startOfDay(new Date());
    const nowKey = getDateKey(now);

    setToday(now);
    setWeekOffset(0);
    setMonthOffset(0);
    setTodayJumpToken((value) => value + 1);
    const target = getClosestUpcomingShiftTarget();
    const shiftSectionPreference =
      target.dateKey === nowKey ? target.preference : getTodayShiftScrollPreference();
    const focusShiftInstanceId = target.dateKey === nowKey ? target.shiftInstanceId : null;

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        scrollToDateKey(nowKey, 0, {
          focusShiftSection: shiftSectionPreference,
          focusShiftInstanceId,
        });
        window.setTimeout(
          () =>
            scrollToDateKey(nowKey, 0, {
              focusShiftSection: shiftSectionPreference,
              focusShiftInstanceId,
            }),
          200,
        );
      });
    });
  };

  const handleMonthJump = (monthKey: string) => {
    const option = monthJumpOptions.find((item) => item.key === monthKey);
    if (!option) return;
    if (calendarRangeMode === "month") {
      setMonthOffset(option.monthOffset);
    } else {
      setWeekOffset(option.weekOffset);
    }
  };

  const handlePrevRange = () => {
    if (calendarRangeMode === "month") {
      setMonthOffset((value) => value - 1);
      return;
    }
    setWeekOffset((value) => Math.max(MIN_WEEK_OFFSET, value - 1));
  };

  const handleNextRange = () => {
    if (calendarRangeMode === "month") {
      setMonthOffset((value) => value + 1);
      return;
    }
    setWeekOffset((value) => Math.min(maxWeekOffset, value + 1));
  };

  const handleToggleAllDays = () => {
    if (displayDayKeys.length === 0) return;
    setCollapsedDayKeys((prev) => {
      const next = new Set(prev);
      if (allVisibleDaysCollapsed) {
        displayDayKeys.forEach((key) => next.delete(key));
      } else {
        displayDayKeys.forEach((key) => next.add(key));
      }
      return next;
    });
    setManuallyToggledDayKeys((prev) => {
      const next = new Set(prev);
      displayDayKeys.forEach((key) => next.add(key));
      return next;
    });
  };

  const handleCalendarTouchStart = (event: ReactTouchEvent<HTMLElement>) => {
    const touch = event.touches[0];
    if (!touch) return;
    swipeStartRef.current = { x: touch.clientX, y: touch.clientY };
    swipeTriggeredRef.current = false;
  };

  const handleCalendarTouchMove = (event: ReactTouchEvent<HTMLElement>) => {
    if (!swipeStartRef.current || swipeTriggeredRef.current) return;
    const touch = event.touches[0];
    if (!touch) return;
    const deltaX = touch.clientX - swipeStartRef.current.x;
    const deltaY = touch.clientY - swipeStartRef.current.y;
    const horizontalDominant = Math.abs(deltaX) > Math.abs(deltaY) * 1.2;
    if (!horizontalDominant || Math.abs(deltaX) < 48) return;
    swipeTriggeredRef.current = true;
    if (deltaX < 0) {
      handleNextRange();
    } else {
      handlePrevRange();
    }
  };

  const handleCalendarTouchEnd = () => {
    swipeStartRef.current = null;
    swipeTriggeredRef.current = false;
  };
  const enableCalendarSwipe = isMobile && calendarRangeMode !== "month";

  const toggleDayCollapsed = (dateKey: string) => {
    setCollapsedDayKeys((prev) => {
      const next = new Set(prev);
      if (next.has(dateKey)) {
        next.delete(dateKey);
      } else {
        next.add(dateKey);
      }
      return next;
    });
    setManuallyToggledDayKeys((prev) => {
      const next = new Set(prev);
      next.add(dateKey);
      return next;
    });
  };

  useEffect(() => {
    if (displayDayKeys.length === 0) return;
    if (calendarRangeMode === "month") {
      setCollapsedDayKeys((prev) => {
        let didChange = false;
        const next = new Set(prev);
        displayDayKeys.forEach((dateKey) => {
          if (next.delete(dateKey)) didChange = true;
        });
        return didChange ? next : prev;
      });
      return;
    }
    setCollapsedDayKeys((prev) => {
      let didChange = false;
      const next = new Set(prev);
      displayDayKeys.forEach((dateKey) => {
        if (manuallyToggledDayKeys.has(dateKey)) return;
        if (!isMobile) {
          if (next.has(dateKey)) {
            next.delete(dateKey);
            didChange = true;
          }
          return;
        }

        const parsedDate = parseDateOnly(dateKey);
        if (!parsedDate) return;
        const isToday = startOfDay(parsedDate).getTime() === todayStartMs;
        if (isToday) {
          if (next.has(dateKey)) {
            next.delete(dateKey);
            didChange = true;
          }
          return;
        }
        if (!next.has(dateKey)) {
          next.add(dateKey);
          didChange = true;
        }
      });
      return didChange ? next : prev;
    });
  }, [displayDayKeys, manuallyToggledDayKeys, todayStartMs, isMobile, calendarRangeMode]);

  const handleRefreshClick = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await Promise.all([
        fetchWeekAssignments(),
        fetchWeekAppointments(),
        fetchPersonalAssignments(),
        fetchMyShifts(),
        fetchMyRecurring(),
        fetchNotifications(),
        fetchPendingAccessRequestCount(),
      ]);
    } finally {
      setRefreshing(false);
    }
  };

  const runLiveRefresh = useCallback(async () => {
    if (liveRefreshInFlightRef.current) return;
    if (showMenu || showInfoMenu || isAnyModalOpen) return;
    liveRefreshInFlightRef.current = true;
    try {
      if (showNotifications) {
        await fetchNotifications();
        return;
      }
      await Promise.all([
        fetchWeekAssignments(),
        fetchWeekAppointments(),
        fetchPersonalAssignments(),
        fetchMyShifts(),
        fetchNotifications(),
      ]);
    } finally {
      liveRefreshInFlightRef.current = false;
    }
  }, [
    fetchWeekAssignments,
    fetchWeekAppointments,
    fetchPersonalAssignments,
    fetchMyShifts,
    fetchNotifications,
    showMenu,
    showInfoMenu,
    isAnyModalOpen,
    showNotifications,
  ]);

  useEffect(() => {
    const handleVisibleRefresh = () => {
      if (document.visibilityState !== "visible") return;
      void ensurePushSubscription();
      void runLiveRefresh();
    };

    const handleOnlineRefresh = () => {
      void ensurePushSubscription();
      void runLiveRefresh();
    };

    window.addEventListener("focus", handleVisibleRefresh);
    document.addEventListener("visibilitychange", handleVisibleRefresh);
    window.addEventListener("online", handleOnlineRefresh);

    return () => {
      window.removeEventListener("focus", handleVisibleRefresh);
      document.removeEventListener("visibilitychange", handleVisibleRefresh);
      window.removeEventListener("online", handleOnlineRefresh);
    };
  }, [ensurePushSubscription, runLiveRefresh]);

  useEffect(() => {
    void ensurePushSubscription();
  }, [ensurePushSubscription]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;

    const handleServiceWorkerMessage = (event: MessageEvent) => {
      if (event.data?.type !== "push-subscription-changed") return;
      void ensurePushSubscription();
    };

    navigator.serviceWorker.addEventListener("message", handleServiceWorkerMessage);
    return () => {
      navigator.serviceWorker.removeEventListener("message", handleServiceWorkerMessage);
    };
  }, [ensurePushSubscription]);

  const handleModalBackdropClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (showAssignVolunteer && (assignInFlightRef.current || assignOtherLoading)) return;
    if (showRemovePrompt && removeLoading) return;
    if ((showDropConfirm || showDropReason) && dropInFlightRef.current) return;
    if (showTakeShiftPrompt && takeShiftInFlightRef.current) return;
    setShowMyShifts(false);
    setShowWeekGlance(false);
    setShowMonthDayDetails(false);
    setShowAppointments(false);
    closeTakeShiftPrompt();
    setShowNotifications(false);
    closeAssignVolunteerModal();
    setShowHelpfulLinks(false);
    setShowDropConfirm(false);
    setShowDropReason(false);
    setShowDenyPrompt(false);
    setShowPendingDecisionPrompt(false);
    setShowRemovePrompt(false);
    setShowAssignmentNotes(false);
    setAppointmentChecklistTarget(null);
    setAppointmentChecklistNoteDraft("");
    setShowVolunteers(false);
    setShowProfile(false);
    setShowAddRecurring(false);
  };

  const getCurrentThemeMode = () => {
    if (typeof document === "undefined") return "light" as const;
    return document.documentElement.dataset.theme === "dark" ? ("dark" as const) : ("light" as const);
  };

  const handleToggleTheme = () => {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    const root = document.documentElement;
    const nextTheme = getCurrentThemeMode() === "dark" ? "light" : "dark";
    root.dataset.theme = nextTheme;
    root.classList.toggle("dark", nextTheme === "dark");
    safeSetLocalStorageItem("ui-theme", nextTheme);
    setMenuThemeMode(nextTheme);
  };
  const isDarkTheme = menuThemeMode === "dark";
  const notificationsInitialLoading = notificationsLoading && !hasLoadedNotifications && notifications.length === 0;
  const notificationsSyncing = notificationsLoading && hasLoadedNotifications;

  const renderNotificationCard = (
    request: AppNotificationItem,
    index: number,
    isLatest: boolean,
    content: ReactNode,
    actions?: ReactNode,
    options?: {
      mobileSwipeMode?: "delete" | "decision";
      hideCornerDelete?: boolean;
    },
  ) => {
    const mobileSwipeMode = options?.mobileSwipeMode ?? "delete";
    const hideCornerDelete = options?.hideCornerDelete ?? false;
    const actionThreshold = mobileSwipeMode === "decision" ? 96 : 92;
    const rawSwipeOffset = notificationSwipeOffsets[request.id] ?? 0;
    const swipeOffset = mobileSwipeMode === "decision" ? rawSwipeOffset : Math.min(0, rawSwipeOffset);
    const swipeDirection = swipeOffset > 0 ? "approve" : "deny";
    const swipeDistance = Math.max(0, Math.abs(swipeOffset) - 8);
    const swipeCommitReady = Math.abs(swipeOffset) >= actionThreshold;
    const swipeReveal = notificationDeletingIds.has(request.id)
      ? 1
      : Math.max(0, Math.min(1, swipeDistance / actionThreshold));

    return (
    <motion.div
      key={request.id}
      layout={prefersReducedMotion ? false : true}
      initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={
        prefersReducedMotion
          ? { opacity: 0 }
          : {
              opacity: 0,
              x: -60,
              y: -6,
              height: 0,
              marginTop: 0,
              marginBottom: 0,
            }
      }
      transition={
        prefersReducedMotion
          ? { duration: 0.12 }
          : {
              layout: { type: "spring", stiffness: 420, damping: 34, mass: 0.75 },
              opacity: { duration: 0.16, ease: "easeOut" },
              x: { duration: 0.16, ease: "easeOut" },
              y: { duration: 0.16, ease: "easeOut" },
              height: { duration: 0.2, ease: "easeOut" },
            }
      }
      className="notification-list-item"
    >
      <div
        className="notification-swipe-delete-bg"
        aria-hidden="true"
        style={{
          opacity: isMobile ? swipeReveal : 0,
          transform: `scaleX(${isMobile ? swipeReveal : 0})`,
          transformOrigin:
            mobileSwipeMode === "decision"
              ? swipeOffset >= 0
                ? "left center"
                : "right center"
              : "right center",
          justifyContent:
            mobileSwipeMode === "decision" && swipeOffset > 0 ? "flex-start" : "flex-end",
          background:
            mobileSwipeMode === "decision" && swipeOffset > 0
              ? swipeCommitReady
                ? "color-mix(in srgb, #59bf76 34%, transparent)"
                : "color-mix(in srgb, #59bf76 22%, transparent)"
              : undefined,
          borderColor:
            mobileSwipeMode === "decision" && swipeOffset > 0
              ? swipeCommitReady
                ? "color-mix(in srgb, #59bf76 44%, transparent)"
                : "color-mix(in srgb, #59bf76 28%, transparent)"
              : undefined,
          boxShadow: swipeCommitReady ? "inset 0 0 0 1px color-mix(in srgb, currentColor 20%, transparent)" : "none",
          transition: "opacity 120ms ease, transform 120ms ease, background-color 120ms ease, border-color 120ms ease",
        }}
      >
        <span className="notification-swipe-delete-label">
          {mobileSwipeMode === "decision" ? (swipeDirection === "approve" ? "Approve" : "Deny") : "Hide"}
        </span>
      </div>
      <motion.div
        drag={isMobile ? "x" : false}
        dragDirectionLock
        dragElastic={mobileSwipeMode === "decision" ? 0.16 : 0.12}
        dragMomentum={false}
        dragSnapToOrigin
        dragTransition={
          prefersReducedMotion
            ? { bounceStiffness: 1000, bounceDamping: 1000 }
            : { bounceStiffness: 520, bounceDamping: 26, power: 0.12, timeConstant: 180 }
        }
        dragConstraints={
          isMobile
            ? mobileSwipeMode === "decision"
              ? { left: -136, right: 136 }
              : { left: -136, right: 0 }
            : { left: 0, right: 0 }
        }
        whileDrag={
          prefersReducedMotion
            ? undefined
            : {
                scale: swipeCommitReady ? 0.99 : 0.995,
                boxShadow: swipeCommitReady
                  ? "0 12px 28px rgba(0, 0, 0, 0.14)"
                  : "0 8px 18px rgba(0, 0, 0, 0.08)",
              }
        }
        animate={
          prefersReducedMotion
            ? undefined
            : {
                scale: swipeCommitReady ? 0.995 : 1,
                boxShadow: swipeCommitReady
                  ? "0 10px 24px rgba(0, 0, 0, 0.12)"
                  : "0 0 0 rgba(0, 0, 0, 0)",
              }
        }
        transition={
          prefersReducedMotion
            ? undefined
            : {
                scale: { duration: 0.12, ease: "easeOut" },
                boxShadow: { duration: 0.12, ease: "easeOut" },
              }
        }
        onDrag={(_, info) => {
          if (!isMobile) return;
          const dragOffsetX = Math.round(info.offset.x);
          const nextOffset =
            mobileSwipeMode === "decision"
              ? Math.max(-136, Math.min(136, dragOffsetX))
              : Math.min(0, dragOffsetX);
          setNotificationSwipeOffsets((prev) => {
            const previousOffset = prev[request.id] ?? 0;
            if (Math.abs(previousOffset - nextOffset) < 4) return prev;
            return { ...prev, [request.id]: nextOffset };
          });
        }}
        onDragEnd={(_, info) => {
          if (!isMobile) return;
          if (notificationDeletingIds.has(request.id)) return;
          const passedLeft = info.offset.x <= -actionThreshold;
          const passedRight = info.offset.x >= actionThreshold;
          if (mobileSwipeMode === "decision") {
            if (passedLeft) {
              setNotificationSwipeOffsets((prev) => {
                if (!(request.id in prev)) return prev;
                const next = { ...prev };
                delete next[request.id];
                return next;
              });
              void handleNotificationDecision(request.id, "deny");
              return;
            }
            if (passedRight) {
              setNotificationSwipeOffsets((prev) => {
                if (!(request.id in prev)) return prev;
                const next = { ...prev };
                delete next[request.id];
                return next;
              });
              void handleNotificationDecision(request.id, "approve");
              return;
            }
            setNotificationSwipeOffsets((prev) => {
              if (!(request.id in prev)) return prev;
              const next = { ...prev };
              next[request.id] = 0;
              return next;
            });
            return;
          }
          if (passedLeft) {
            void handleDismissNotification(request, index);
            return;
          }
          setNotificationSwipeOffsets((prev) => {
            if (!(request.id in prev)) return prev;
            const next = { ...prev };
            next[request.id] = 0;
            return next;
          });
        }}
        className={`notification-card-shell ${notificationDeletingIds.has(request.id) ? "is-deleting" : ""}`}
      >
        <div
          id={`notification-${request.id}`}
          className={`notification-card ${isLatest ? "latest" : ""} ${hideCornerDelete ? "" : "with-corner-delete"}`}
          role="button"
          tabIndex={0}
          onClick={() => jumpToNotificationShift(request)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              jumpToNotificationShift(request);
            }
          }}
        >
          {!hideCornerDelete ? (
            <button
              className="notification-corner-delete-button"
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                void handleDismissNotification(request, index);
              }}
              disabled={notificationDeletingIds.has(request.id)}
              aria-label="Hide notification"
              title="Hide notification"
            >
              <X size={16} strokeWidth={2.5} aria-hidden="true" />
            </button>
          ) : null}
          <div className="notification-info">{content}</div>
          {actions ? <div className="notification-actions">{actions}</div> : null}
        </div>
      </motion.div>
    </motion.div>
    );
  };

  const isAppointmentNotification = (item: AppNotificationItem): item is AppointmentNotificationItem =>
    "notification_kind" in item && item.notification_kind === "appointment";

  const isLeadNeededNotification = (item: AppNotificationItem): item is LeadNeededNotificationItem =>
    "notification_kind" in item && item.notification_kind === "lead_needed";

  const isShadowFollowUpNotification = (
    item: AppNotificationItem,
  ): item is ShadowFollowUpNotificationItem =>
    "notification_kind" in item && item.notification_kind === "shadow_follow_up";

  const isRecurringAssignmentNotification = (
    item: AppNotificationItem,
  ): item is RecurringAssignmentNotificationItem =>
    "notification_kind" in item && item.notification_kind === "recurring_assignment";

  const isShiftUpdateNotification = (item: AppNotificationItem): item is ShiftUpdateNotificationItem =>
    "notification_kind" in item && item.notification_kind === "shift_update";

  const isAdminRequestNotification = (item: AppNotificationItem) =>
    !("notification_kind" in item) && item.status === "pending";
  const adminRequestCount = notifications.filter(isAdminRequestNotification).length;
  const adminOtherNotificationCount = notifications.length - adminRequestCount;
  const showAccessRequestNotice = adminNotificationTab === "requests" && accessRequestCount > 0;
  const visibleNotifications =
    isAdminAccount && adminNotificationTab === "requests"
      ? notifications.filter(isAdminRequestNotification)
      : isAdminAccount
        ? notifications.filter((item) => !isAdminRequestNotification(item))
        : notifications;

  const renderCallOutLogContent = (
    logs: ShiftCallOutLog[],
    loading: boolean,
    message: string,
    emptyLabel: string,
  ) => (
    <div className="account-dropdown-body volunteer-callout-body">
      {message ? <div className="error-banner">{message}</div> : null}
      {!loading && !message && logs.length === 0 ? (
        <div className="empty-banner">{emptyLabel}</div>
      ) : null}
      {logs.length > 0 ? (
        <div className="volunteer-callout-list">
          {logs.map((log) => {
            const shiftTitle = log.shift_instance?.template?.title ?? "Shift";
            const shiftTime = formatResolvedShiftTimeRange(log.shift_instance, shiftTitle);
            const shiftDate = formatDate(
              log.shift_instance?.shift_date ?? log.shift_instance?.starts_at ?? null,
            );
            const actorName =
              log.actor?.preferred_name ||
              log.actor?.full_name ||
              (log.action === "removed_by_admin" ? "Admin" : "Volunteer");
            const actionLabel =
              log.action === "no_call_no_show"
                ? `Marked by ${actorName}`
                : log.action === "removed_by_admin"
                  ? `Removed by ${actorName}`
                  : "Dropped by volunteer";
            const reason = normalizeDropReason(log.reason);
            return (
              <div key={log.id} className="volunteer-callout-item">
                <div className="volunteer-callout-main">
                  <p className="volunteer-callout-title">{shiftTitle}</p>
                  <p className="volunteer-callout-meta">
                    {shiftDate}
                    {shiftTime ? ` · ${shiftTime}` : ""}
                  </p>
                  {reason ? <p className="volunteer-callout-reason">{reason}</p> : null}
                </div>
                <div className="volunteer-callout-side">
                  <span className="volunteer-callout-date">{formatDateTime(log.dropped_at)}</span>
                  <span className="volunteer-callout-action">{actionLabel}</span>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );

  return (
    <div className="calendar-shell">
      <AppLoader visible={initialCalendarLoading} />
      {assignmentNotice ? (
        <div className="assignment-confirmation" role="status">{assignmentNotice}</div>
      ) : null}
      <header className="calendar-header">
        <div>
          <div className="calendar-eyebrow-row">
            <p className="calendar-eyebrow">
              Welcome,{" "}
              {displayProfile?.preferred_name ||
                displayProfile?.full_name ||
                session.user.email ||
                "Volunteer"}
              {myHoursSummary ? (
                <span className="header-hours-pill">{formatVolunteerHours(myHoursSummary.totalHours)}</span>
              ) : null}
            </p>
          </div>
          <div className="calendar-title-row">
            <h1 className="calendar-title">CKC Shift Calendar</h1>
            <img className="calendar-title-logo" src="/favicon.png" alt="CKC logo" />
          </div>
        </div>
        <div className="calendar-actions">
          <select
            className={`month-jump-select range-mode-select ${isMobile ? "range-select-mobile" : ""}`}
            value={calendarRangeMode}
            onChange={(event) =>
              setCalendarRangeMode(event.target.value as "week" | "month")
            }
            aria-label="Select calendar range"
          >
            <option value="week">Week</option>
            <option value="month">Month</option>
          </select>
          {!isMobile ? (
            <button
              className={`account-button refresh-button jump-today-icon ${
                refreshing ? "refresh-spinning" : ""
              }`}
              type="button"
              onClick={handleRefreshClick}
              disabled={refreshing}
              title="Refresh shifts and notifications"
              aria-label="Refresh shifts and notifications"
            >
              {refreshing ? "↻" : "↻"}
            </button>
          ) : null}
          <button
            className="account-button notification-button"
            type="button"
            onClick={() => {
              setShowMenu(false);
              setShowInfoMenu(false);
              setShowNotifications(true);
            }}
            aria-label="Open notifications"
            title="Notifications"
          >
            <Bell aria-hidden="true" className="notification-button-icon" strokeWidth={2.4} />
            {notificationCount > 0 ? (
              <span className="notification-badge">
                {notificationCount > 9 ? "9+" : notificationCount}
              </span>
            ) : null}
          </button>
          <div className="menu-shell" ref={menuRef}>
            <button
              className="menu-button"
              type="button"
              aria-label="Open menu"
              aria-haspopup="menu"
              aria-expanded={showMenu}
              onClick={() => setShowMenu((value) => !value)}
            >
              ⋯
            </button>
            {showMenu ? (
              <div className="menu-dropdown" role="menu">
                <button
                  className="menu-item"
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setShowMenu(false);
                    setShowInfoMenu(false);
                    setShowProfile(true);
                  }}
                >
                  My Profile
                </button>
                <button
                  className="menu-item"
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setShowMenu(false);
                    setShowInfoMenu(false);
                    setShowVolunteers(true);
                  }}
                >
                  All Volunteers
                </button>
                <button
                  className="menu-item menu-item-subtoggle"
                  type="button"
                  role="menuitem"
                  aria-expanded={showInfoMenu}
                  onClick={() => setShowInfoMenu((value) => !value)}
                >
                  <span className="menu-item-label">Info</span>
                  <span className={`menu-item-caret ${showInfoMenu ? "open" : ""}`} aria-hidden="true">
                    ▾
                  </span>
                </button>
                {showInfoMenu ? (
                  <div className="menu-submenu" role="group" aria-label="Info">
                    <button
                      className="menu-item menu-item-sub"
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setShowMenu(false);
                        setShowInfoMenu(false);
                        setShowMyShifts(true);
                      }}
                    >
                      My Shifts
                    </button>
                    <button
                      className="menu-item menu-item-sub menu-item-single-line"
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setShowMenu(false);
                        setShowInfoMenu(false);
                        setShowWeekGlance(true);
                      }}
                    >
                      This week at a glance
                    </button>
                    <button
                      className="menu-item menu-item-sub"
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setShowMenu(false);
                        setShowInfoMenu(false);
                        setShowHelpfulLinks(true);
                      }}
                    >
                      Resources
                    </button>
                  </div>
                ) : null}
                <button
                  className="menu-item menu-item-theme-toggle"
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={isDarkTheme}
                  onClick={handleToggleTheme}
                >
                  <span className="menu-item-label">Theme</span>
                  <span className={`menu-theme-toggle-track ${isDarkTheme ? "is-on" : ""}`} aria-hidden="true">
                    <span className="menu-theme-toggle-thumb" />
                    <span
                      className={`menu-theme-toggle-option ${!isDarkTheme ? "active" : ""}`}
                    >
                      Light
                    </span>
                    <span
                      className={`menu-theme-toggle-option ${isDarkTheme ? "active" : ""}`}
                    >
                      Dark
                    </span>
                  </span>
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </header>

      {showEmptyState ? (
        <div className="error-banner">No active shift templates</div>
      ) : null}

      <section
        className={`calendar-panel ${isMobile && calendarRangeMode === "month" ? "month-mode" : ""}`}
        onTouchStart={enableCalendarSwipe ? handleCalendarTouchStart : undefined}
        onTouchMove={enableCalendarSwipe ? handleCalendarTouchMove : undefined}
        onTouchEnd={enableCalendarSwipe ? handleCalendarTouchEnd : undefined}
        onTouchCancel={enableCalendarSwipe ? handleCalendarTouchEnd : undefined}
      >
        <div className="calendar-header">
          <div>
            <div className="calendar-title-with-month">
              <h2 className="calendar-title">{calendarTitleLabel}</h2>
              <div className="month-title-nav">
                <button
                  className="month-title-nav-button"
                  onClick={handlePrevRange}
                  disabled={calendarRangeMode === "week" && weekOffset <= MIN_WEEK_OFFSET}
                  aria-label="Previous"
                  title="Previous"
                >
                  ←
                </button>
                <button className="month-title-nav-button month-title-nav-today" onClick={handleTodayClick}>
                  Today
                </button>
                <button
                  className="month-title-nav-button"
                  onClick={handleNextRange}
                  disabled={calendarRangeMode === "week" && weekOffset >= maxWeekOffset}
                  aria-label="Next"
                  title="Next"
                >
                  →
                </button>
              </div>
              {calendarRangeMode === "month" && isMobile ? (
                <select
                  className="month-jump-select month-jump-inline month-jump-inline-mobile"
                  value={currentMonthKey}
                  onChange={(event) => handleMonthJump(event.target.value)}
                  aria-label="Jump to month"
                >
                  {monthJumpOptions.map((option) => {
                    const [year, month] = option.key.split("-").map((part) => Number(part));
                    const optionDate = new Date(year, month - 1, 1);
                    return (
                      <option key={option.key} value={option.key}>
                        {monthFormatter.format(optionDate)}
                      </option>
                    );
                  })}
                </select>
              ) : null}
            </div>
            {calendarRangeMode === "month" ? null : <p className="calendar-subtitle">{rangeLabel}</p>}
          </div>
          <div className="calendar-header-actions">
            {calendarRangeMode === "month" && !isMobile ? (
              <select
                className="month-jump-select month-jump-inline"
                value={currentMonthKey}
                onChange={(event) => handleMonthJump(event.target.value)}
                aria-label="Jump to month"
              >
                {monthJumpOptions.map((option) => (
                  <option key={option.key} value={option.key}>
                    {option.label}
                  </option>
                ))}
              </select>
            ) : null}
            <button
              className="account-button jump-today jump-today-icon"
              type="button"
              onClick={handleTodayClick}
              aria-label="Jump to today"
              title="Jump to today"
            >
              ↓
            </button>
            <div className="calendar-view-toggle" role="tablist" aria-label="Calendar view mode">
              <button
                className={`calendar-view-toggle-button ${
                  calendarViewMode === "volunteers" ? "active" : ""
                }`}
                type="button"
                role="tab"
                aria-selected={calendarViewMode === "volunteers"}
                onClick={() => setCalendarViewMode("volunteers")}
              >
                Volunteers
              </button>
              <button
                className={`calendar-view-toggle-button ${
                  calendarViewMode === "appointments" ? "active" : ""
                }`}
                type="button"
                role="tab"
                aria-selected={calendarViewMode === "appointments"}
                onClick={() => setCalendarViewMode("appointments")}
              >
                Appointments
              </button>
            </div>
            {isMobile && calendarRangeMode !== "month" ? (
              <>
                <button
                  className={`account-button refresh-button jump-today-icon ${
                    refreshing ? "refresh-spinning" : ""
                  }`}
                  type="button"
                  onClick={handleRefreshClick}
                  disabled={refreshing}
                  title="Refresh shifts and notifications"
                  aria-label="Refresh shifts and notifications"
                >
                  {refreshing ? "↻" : "↻"}
                </button>
                <button
                  className="account-button jump-today"
                  type="button"
                  onClick={handleToggleAllDays}
                  aria-label={allVisibleDaysCollapsed ? "Expand all days" : "Collapse all days"}
                  title={allVisibleDaysCollapsed ? "Expand all" : "Collapse all"}
                >
                  {allVisibleDaysCollapsed ? "▾▾" : "▴▴"}
                </button>
              </>
            ) : null}
          </div>
        </div>

        <div className={`calendar-grid ${calendarRangeMode === "month" ? "month-mode" : ""}`}>
          {weekdayLabels.map((day, index) => (
            <div
              key={`${monthLabel}-${day}`}
              className={`weekday ${index === todayWeekdayIndex ? "weekday-today" : ""}`}
            >
              {day}
            </div>
          ))}

          {displayCells.map((cell, cellIndex) => {
            if (!cell.date) {
              return (
                <div
                  key={`${monthLabel}-empty-${cellIndex}`}
                  className="day-cell outside"
                />
              );
            }

            const dateKey = getDateKey(cell.date);
            const cellDate = cell.date;
            const isOutsideMonth =
              calendarRangeMode === "month" && cell.date.getMonth() !== baseDate.getMonth();
            if (calendarRangeMode === "month" && isMobile && isOutsideMonth) {
              return (
                <div
                  key={`${monthLabel}-${dateKey}`}
                  className="day-cell outside"
                  aria-hidden="true"
                />
              );
            }
            const isPastDay = startOfDay(cell.date).getTime() < todayStartMs;
            const isShelterClosedDay = RECURRING_ASSIGNMENT_BLACKOUT_DATES.has(dateKey);
            const isCollapsed =
              isMobile && calendarRangeMode !== "month" && collapsedDayKeys.has(dateKey);
            const weekdayLabel = weekdayLabels[(cell.date.getDay() + 6) % 7];
            const dayShifts = orderedShiftsByDate[dateKey] ?? [];

            const sortedDayShifts = dayShifts;

            return (
              <div
                key={`${monthLabel}-${dateKey}`}
                className={`day-cell ${isPastDay ? "past" : ""} ${isCollapsed ? "collapsed" : ""} ${
                  calendarRangeMode === "month" ? "month-cell-clickable" : ""
                } ${
                  isOutsideMonth ? "outside" : ""
                } ${
                  isShelterClosedDay ? "shelter-closed" : ""
                }`}
                data-date={dateKey}
                id={`day-${dateKey}`}
                ref={dateKey === todayKey ? todayCellRef : undefined}
                onClick={
                  calendarRangeMode === "month"
                    ? () => {
                        setMonthDayDetailsDate(startOfDay(cellDate));
                        setShowMonthDayDetails(true);
                      }
                    : undefined
                }
              >
                <div
                  className={`day-header-row ${
                    isMobile && calendarRangeMode !== "month" ? "day-header-row-clickable" : ""
                  }`}
                  role={isMobile && calendarRangeMode !== "month" ? "button" : undefined}
                  tabIndex={isMobile && calendarRangeMode !== "month" ? 0 : undefined}
                  onClick={
                    isMobile && calendarRangeMode !== "month"
                      ? () => toggleDayCollapsed(dateKey)
                      : undefined
                  }
                  onKeyDown={
                    isMobile && calendarRangeMode !== "month"
                      ? (event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            toggleDayCollapsed(dateKey);
                          }
                        }
                      : undefined
                  }
                >
                  <div>
                    <div className={`day-weekday ${isCollapsed ? "day-weekday-visible" : ""}`}>
                      {weekdayLabel}
                    </div>
                    <div className="day-number">{cell.label}</div>
                  </div>
                </div>
                {!isCollapsed ? (
                  calendarRangeMode === "month" ? (
                    <div className="month-event-list">
                      {dayShifts.slice(0, 2).map((shift) => {
                        const maxItemsPerShift = isMobile ? 1 : 4;
                        const shiftAppointments = appointmentsByShift[shift.instanceId] ?? [];
                        const appointmentCount = shiftAppointments.length;
                        const monthShiftLabel = /morning/i.test(shift.title)
                          ? isMobile && calendarRangeMode === "month"
                            ? "AM"
                            : "Morning"
                          : /evening/i.test(shift.title)
                            ? isMobile && calendarRangeMode === "month"
                              ? "PM"
                              : "Evening"
                            : shift.title;
                        const items =
                          calendarViewMode === "appointments"
                            ? (appointmentsByShift[shift.instanceId] ?? []).map((appointment) => ({
                                key: `appt-${appointment.id}`,
                                label: appointment.title,
                                color: appointment.color ?? APPOINTMENT_COLOR_OTHER_DEFAULT,
                              }))
                            : (weekAssignments[shift.instanceId] ?? [])
                                .filter(
                                  (assignment) =>
                                    assignment.status !== "pending" && Boolean(assignment.volunteer?.id),
                                )
                                .map((assignment) => ({
                                  key: `asg-${assignment.id}`,
                                  label: formatVolunteerNameWithLastInitial(assignment.volunteer),
                                  color:
                                    isLeadAssignmentRole(assignment.assignment_role) ||
                                    isLeadRole(assignment.volunteer?.role) ||
                                    isAdminRole(assignment.volunteer?.role)
                                      ? "#60a5fa"
                                      : "#34d399",
                                }));

                        return (
                          <div key={`month-shift-${shift.id}`} className="month-shift-group">
                            <p className="month-shift-title">{monthShiftLabel}</p>
                            {calendarViewMode !== "appointments" && appointmentCount > 0 ? (
                              <div className="month-appointment-count">
                                <span className="month-event-dot" style={{ background: "#f59e0b" }} />
                                <span className="month-event-label">
                                  Appointments ({appointmentCount})
                                </span>
                              </div>
                            ) : null}
                            {items.slice(0, maxItemsPerShift).map((item) => (
                              <div
                                key={item.key}
                                className="month-event-item"
                                style={{ background: `${item.color}cc` }}
                              >
                                <span className="month-event-dot" style={{ background: item.color }} />
                                <span className="month-event-label">{item.label}</span>
                              </div>
                            ))}
                            {items.length > maxItemsPerShift ? (
                              <p className="month-more-label">{items.length - maxItemsPerShift} more</p>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="shift-list">
                      {sortedDayShifts.map((shift) => renderInteractiveShiftBlock(shift))}
                    </div>
                  )
                ) : null}
                {isShelterClosedDay ? (
                  <div className="shelter-closed-overlay" aria-label="Shelter Closed">
                    <span>Shelter Closed</span>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
        {isMobile ? (
          <div className="mobile-week-footer">
            <button
              className="account-button mobile-week-prev"
              type="button"
              onClick={handlePrevRange}
              disabled={calendarRangeMode === "week" && weekOffset <= MIN_WEEK_OFFSET}
            >
              {calendarRangeMode === "month"
                  ? "Previous month"
                  : "Previous week"}
            </button>
            <button
              className="account-button mobile-week-top"
              type="button"
              aria-label="Back to top"
              title="Back to top"
              onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
            >
              ↑
            </button>
            <button
              className="account-button mobile-week-next"
              type="button"
              onClick={handleNextRange}
              disabled={calendarRangeMode === "week" && weekOffset >= maxWeekOffset}
            >
              {calendarRangeMode === "month"
                  ? "Next month"
                  : "Next week"}
            </button>
          </div>
        ) : null}
      </section>

      {!isMobile && showFloatingViewToggle && !isAnyModalOpen ? (
        <div className="floating-view-toggle">
          <div className="calendar-view-toggle" role="tablist" aria-label="Calendar view mode">
            <button
              className={`calendar-view-toggle-button ${
                calendarViewMode === "volunteers" ? "active" : ""
              }`}
              type="button"
              role="tab"
              aria-selected={calendarViewMode === "volunteers"}
              onClick={() => setCalendarViewMode("volunteers")}
            >
              Volunteers
            </button>
            <button
              className={`calendar-view-toggle-button ${
                calendarViewMode === "appointments" ? "active" : ""
              }`}
              type="button"
              role="tab"
              aria-selected={calendarViewMode === "appointments"}
              onClick={() => setCalendarViewMode("appointments")}
            >
              Appointments
            </button>
          </div>
        </div>
      ) : null}


      {showMyShifts ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={handleModalBackdropClick}>
          <div className="modal-panel account-panel">
            <div className="modal-header">
              <div>
                <p className="modal-eyebrow">Schedule</p>
                <h3 className="modal-title">My shifts</h3>
              </div>
              <button className="modal-close" type="button" onClick={() => setShowMyShifts(false)}>
                <X size={22} strokeWidth={2.4} aria-hidden="true" />
              </button>
            </div>

            <div className="modal-body">
              {assignmentsLoading ? (
                <div className="loading-banner">Loading shifts...</div>
              ) : null}
              {assignmentsMessage ? (
                <div className="error-banner">{assignmentsMessage}</div>
              ) : null}
              <div className="myshifts-section">
                <p className="myshifts-section-title">Upcoming shifts this week</p>
                {showNoUpcoming ? (
                  <div className="empty-banner">
                    No shifts for this week yet. Check the calendar to join a shift!
                  </div>
                ) : null}
                {assignmentsForDisplay.length > 0 ? (
                  <div className="myshifts-list">
                    {pagedAssignments.map((assignment) => {
                      const shift = assignment.shift_instance;
                      if (!shift) return null;
                      const shiftDay = getShiftDayStart(shift);
                      const isPastShift = Boolean(
                        shiftDay && shiftDay.getTime() < todayStartMs && profile?.role !== "Admin",
                      );
                      const title = shift.template?.title ?? "Shift";
                      const locationAddress = "1403 N Monroe Ave";
                      const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                        locationAddress,
                      )}`;
                      const shiftType = /evening/i.test(title)
                        ? "Evening Shift"
                        : /morning/i.test(title)
                          ? "Morning Shift"
                          : title;
                      const dateText = formatDateWithWeekday(shift.shift_date ?? shift.starts_at);
                      const templateForShift = shift.template?.id ? templateMap[shift.template.id] : undefined;
                      const templateStartTime = templateForShift
                        ? resolveTemplateStartTime(templateForShift)
                        : null;
                      const templateEndTime = templateForShift ? resolveTemplateEndTime(templateForShift) : null;
                      const timeText = templateStartTime
                        ? `${formatTemplateTime(templateStartTime)}${
                            templateEndTime ? ` — ${formatTemplateTime(templateEndTime)}` : ""
                          }`
                        : `${formatTimeOnly(shift.starts_at)}${
                            shift.ends_at ? ` — ${formatTimeOnly(shift.ends_at)}` : ""
                          }`;
                      return (
                        <button
                          key={assignment.id}
                          className="myshift-card"
                          type="button"
                          disabled={isPastShift}
                          onClick={() => {
                            if (isPastShift) return;
                            setDropReason("");
                            setDropMessage("");
                            setDropTargetId(assignment.id);
                            setDropTargetShiftContext({
                              shift_instance_id: shift.id ?? null,
                              starts_at: shift.starts_at,
                              shift_date: shift.shift_date,
                              title: shift.template?.title ?? null,
                            });
                            setShowDropConfirm(true);
                          }}
                        >
                          <div className="myshift-detail-row myshift-detail-date">
                            <span className="myshift-detail-label">Date</span>
                            <span className="myshift-detail-value">{dateText}</span>
                          </div>
                          <div className="myshift-detail-row">
                            <span className="myshift-detail-label">Time</span>
                            <span className="myshift-detail-value">{timeText}</span>
                          </div>
                          <div className="myshift-detail-row">
                            <span className="myshift-detail-label">Location</span>
                            <span className="myshift-detail-value">
                              <a
                                className="myshift-location-link"
                                href={mapsUrl}
                                target="_blank"
                                rel="noreferrer"
                                onClick={(event) => event.stopPropagation()}
                              >
                                {locationAddress}
                              </a>
                            </span>
                          </div>
                          <div className="myshift-detail-row">
                            <span className="myshift-detail-label">Shift</span>
                            <span className="myshift-detail-value">{shiftType}</span>
                          </div>
                        </button>
                      );
                    })}
                    {totalPages > 1 ? (
                      <div className="myshifts-pagination">
                        <button
                          className="nav-button"
                          type="button"
                          onClick={() => setMyShiftsPage((page) => Math.max(0, page - 1))}
                          disabled={clampedPage === 0}
                        >
                          Prev
                        </button>
                        <span className="pagination-label">
                          Page {clampedPage + 1} of {totalPages}
                        </span>
                        <button
                          className="nav-button"
                          type="button"
                          onClick={() =>
                            setMyShiftsPage((page) => Math.min(totalPages - 1, page + 1))
                          }
                          disabled={clampedPage >= totalPages - 1}
                        >
                          Next
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <div className="myshifts-section">
                <p className="myshifts-section-title">Repeating shifts</p>
                {showNoRecurring ? (
                  <div className="empty-banner">
                    No repeating shifts yet.
                  </div>
                ) : null}
                {myRecurring.length > 0 ? (
                  <div className="recurring-list">
                    {myRecurring.map((recurring) => {
                      const template = templateMap[recurring.template_id];
                      if (!template) return null;
                      const templateInstance = instanceShifts.find(
                        (shift) => shift.templateId === recurring.template_id,
                      );
                      const timeRange = template
                        ? formatCompactTemplateTimeRange(
                            resolveTemplateStartTime(template),
                            resolveTemplateEndTime(template),
                          )
                        : templateInstance
                          ? formatTimeRangeFromInstance(templateInstance.start, templateInstance.end)
                          : "—";
                      const repeatPattern =
                        recurring.byday && recurring.byday.length > 0
                          ? formatRepeatPatternFromDays(
                              recurring.byday,
                              getRecurringIntervalWeeks(recurring),
                            )
                          : formatRepeatPattern(template.rrule);
                      const shiftType = /evening/i.test(template.title)
                        ? "Evening Shift"
                        : /morning/i.test(template.title)
                          ? "Morning Shift"
                          : template.title;
                      return (
                        <div key={recurring.id} className="recurring-card">
                          <div>
                            <p className="recurring-meta">
                              <span className="recurring-meta-label">Repeats:</span> {repeatPattern}
                            </p>
                            <p className="recurring-meta">
                              <span className="recurring-meta-label">Shift:</span> {shiftType}
                            </p>
                            <p className="recurring-meta">
                              <span className="recurring-meta-label">Time:</span> {timeRange}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {showWeekGlance ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={handleModalBackdropClick}>
          <div className="modal-panel week-glance-panel">
            <div className="modal-header">
              <div>
                <p className="modal-eyebrow">Schedule</p>
                <h3 className="modal-title week-glance-title">This week at a glance</h3>
                <p className="modal-location">{rangeLabel}</p>
              </div>
              <div className="modal-header-actions">
                <button className="modal-close" type="button" onClick={() => setShowWeekGlance(false)}>
                  <X size={22} strokeWidth={2.4} aria-hidden="true" />
                </button>
              </div>
            </div>
            <div className="modal-body">
              <div
                className="calendar-view-toggle week-glance-mode-toggle"
                role="tablist"
                aria-label="Week glance mode"
              >
                <button
                  className={`calendar-view-toggle-button ${
                    weekGlanceMode === "volunteers" ? "active" : ""
                  }`}
                  type="button"
                  role="tab"
                  aria-selected={weekGlanceMode === "volunteers"}
                  onClick={() => setWeekGlanceMode("volunteers")}
                >
                  Volunteers
                </button>
                <button
                  className={`calendar-view-toggle-button ${
                    weekGlanceMode === "appointments" ? "active" : ""
                  }`}
                  type="button"
                  role="tab"
                  aria-selected={weekGlanceMode === "appointments"}
                  onClick={() => setWeekGlanceMode("appointments")}
                >
                  Appointments
                </button>
              </div>
              {(weekGlanceMode === "volunteers" ? weekGlanceRows.length : weekGlanceAppointmentRows.length) === 0 ? (
                <div className="empty-banner">No shifts found for this week.</div>
              ) : (
                <div className="week-glance-table-wrap">
                  <table className="week-glance-table">
                    <thead>
                      <tr>
                        <th>Shift</th>
                        {displayDayKeys.map((dayKey, index) => {
                          const day = addDays(weekStart, index);
                          return (
                            <th key={`glance-head-${dayKey}`}>
                              {WEEKDAYS_MONDAY_FIRST[index]}
                              <br />
                              <span>{dayFormatter.format(day)}</span>
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {(weekGlanceMode === "volunteers"
                        ? weekGlanceRows
                        : weekGlanceAppointmentRows
                      ).map((row) => (
                        <tr key={row.key}>
                          <td>
                            <div className="week-glance-shift-title">{row.title}</div>
                            <div className="week-glance-shift-time">{row.timeLabel}</div>
                          </td>
                          {displayDayKeys.map((dayKey) => {
                            const dayData = row.byDay[dayKey] as
                              | { leads: string[]; volunteers: string[]; pending: string[] }
                              | Array<{ id: string; title: string; timeLabel: string | null }>
                              | undefined;
                            if (!dayData) return <td key={`${row.key}-${dayKey}`}>—</td>;
                            if (weekGlanceMode === "appointments") {
                              const appointmentItems = dayData as Array<{
                                id: string;
                                title: string;
                                timeLabel: string | null;
                              }>;
                              if (appointmentItems.length === 0) {
                                return <td key={`${row.key}-${dayKey}`}>—</td>;
                              }
                              return (
                                <td key={`${row.key}-${dayKey}`}>
                                  {appointmentItems.map((item) => (
                                    <p key={item.id} className="week-glance-line">
                                      {item.timeLabel ? `${item.timeLabel} ` : ""}
                                      {item.title}
                                    </p>
                                  ))}
                                </td>
                              );
                            }
                            const volunteerData = dayData as {
                              leads: string[];
                              volunteers: string[];
                              pending: string[];
                            };
                            return (
                              <td key={`${row.key}-${dayKey}`}>
                                {volunteerData.leads.length > 0 ? (
                                  <p className="week-glance-line">L: {volunteerData.leads.join(", ")}</p>
                                ) : null}
                                {volunteerData.volunteers.length > 0 ? (
                                  <p className="week-glance-line">V: {volunteerData.volunteers.join(", ")}</p>
                                ) : null}
                                {volunteerData.pending.length > 0 ? (
                                  <p className="week-glance-line week-glance-pending">
                                    Pending: {volunteerData.pending.join(", ")}
                                  </p>
                                ) : null}
                                {volunteerData.leads.length === 0 &&
                                volunteerData.volunteers.length === 0 &&
                                volunteerData.pending.length === 0
                                  ? "—"
                                  : null}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {showMonthDayDetails && monthDayDetailsDate ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={handleModalBackdropClick}>
          <div className="modal-panel appointments-panel">
            <div className="modal-header">
              <div>
                <p className="modal-eyebrow">Schedule details</p>
                <h3 className="modal-title">
                  {monthDayDetailsDate.toLocaleDateString("en-US", {
                    weekday: "long",
                    month: "short",
                    day: "numeric",
                  })}
                </h3>
                <p className="modal-location">
                  {monthDayDetailsShifts.length} shift{monthDayDetailsShifts.length === 1 ? "" : "s"}
                </p>
              </div>
              <button className="modal-close" type="button" onClick={() => setShowMonthDayDetails(false)}>
                <X size={22} strokeWidth={2.4} aria-hidden="true" />
              </button>
            </div>
            <div className="modal-body">
              {monthDayDetailsShifts.length === 0 ? (
                <div className="empty-banner">No shifts for this date.</div>
              ) : (
                <div className="shift-list">
                  {monthDayDetailsShifts.map((shift) => renderInteractiveShiftBlock(shift, "month-details-"))}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {showAppointments ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={handleModalBackdropClick}>
          <div className="modal-panel appointments-panel">
            <div className="modal-header">
              <div>
                <p className="modal-eyebrow">Shift planning</p>
                <h3 className="modal-title">Appointments</h3>
                <p className="modal-location">
                  {appointmentsShift?.title ?? "Shift"}{" "}
                  {appointmentsShift
                    ? `• ${timeFormatter.format(appointmentsShift.start)}-${timeFormatter.format(
                        appointmentsShift.end,
                      )}`
                    : ""}
                </p>
              </div>
              <button className="modal-close" type="button" onClick={() => setShowAppointments(false)}>
                <X size={22} strokeWidth={2.4} aria-hidden="true" />
              </button>
            </div>
            <div className="modal-body">
              {appointmentsLoading ? <div className="loading-banner">Loading appointments...</div> : null}
              {appointmentsMessage ? <div className="error-banner">{appointmentsMessage}</div> : null}

              {canModifyAppointments ? (
                <div className="account-section appointment-form">
                  <p className="account-section-title">
                    {appointmentForm.id ? "Edit appointment" : "New appointment"}
                  </p>
                  <input
                    className="form-input"
                    type="text"
                    placeholder="Title"
                    value={appointmentForm.title}
                    onChange={(event) =>
                      setAppointmentForm((prev) => ({
                        ...prev,
                        title: event.target.value,
                      }))
                    }
                  />
                  <textarea
                    className="form-input form-textarea"
                    placeholder="Description"
                    value={appointmentForm.description}
                    onChange={(event) =>
                      setAppointmentForm((prev) => ({
                        ...prev,
                        description: event.target.value,
                      }))
                    }
                  />
                  <div className="appointment-form-grid">
                    <label className="form-label">
                      Appointment type
                      <select
                        className="form-input"
                        value={appointmentForm.kind}
                        onChange={(event) => {
                          const nextKind = event.target.value as AppointmentKind;
                          setAppointmentForm((prev) => {
                            if (nextKind === "foster") {
                              return { ...prev, kind: nextKind, color: APPOINTMENT_COLOR_FOSTER };
                            }
                            if (nextKind === "adoption") {
                              return { ...prev, kind: nextKind, color: APPOINTMENT_COLOR_ADOPTION };
                            }
                            if (nextKind === "vax") {
                              return { ...prev, kind: nextKind, color: APPOINTMENT_COLOR_VAX };
                            }
                            if (nextKind === "orientation") {
                              return { ...prev, kind: nextKind, color: APPOINTMENT_COLOR_ORIENTATION };
                            }
                            const inheritedColor =
                              prev.color === APPOINTMENT_COLOR_FOSTER ||
                              prev.color === APPOINTMENT_COLOR_ADOPTION ||
                              prev.color === APPOINTMENT_COLOR_VAX ||
                              prev.color === APPOINTMENT_COLOR_ORIENTATION
                                ? APPOINTMENT_COLOR_OTHER_DEFAULT
                                : prev.color;
                            return { ...prev, kind: nextKind, color: inheritedColor };
                          });
                        }}
                      >
                        <option value="foster">Foster</option>
                        <option value="adoption">Adoption</option>
                        <option value="vax">Vax</option>
                        <option value="orientation">Orientation</option>
                        <option value="other">Other</option>
                      </select>
                    </label>
                    {appointmentForm.kind === "other" ? (
                      <label className="form-label">
                        Color
                        <input
                          className="form-input form-color"
                          type="color"
                          value={appointmentForm.color}
                          onChange={(event) =>
                            setAppointmentForm((prev) => ({
                              ...prev,
                              color: event.target.value,
                            }))
                          }
                        />
                      </label>
                    ) : null}
                    <label className="form-label">
                      Start time (optional)
                      <select
                        className="form-input appointment-time-input"
                        value={appointmentForm.starts_at}
                        onChange={(event) =>
                          setAppointmentForm((prev) => ({
                            ...prev,
                            starts_at: event.target.value,
                          }))
                        }
                      >
                        <option value="">No time set</option>
                        {APPOINTMENT_TIME_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="modal-row">
                    <button
                      className="account-button"
                      type="button"
                      onClick={handleSaveAppointment}
                      disabled={appointmentSaving}
                    >
                      {appointmentSaving ? "Saving..." : "Save"}
                    </button>
                    {appointmentForm.id ? (
                      <button
                        className="account-button appointment-delete-button"
                        type="button"
                        onClick={() => {
                          if (!appointmentForm.id) return;
                          void handleDeleteAppointment(appointmentForm.id);
                        }}
                        disabled={appointmentDeleteId === appointmentForm.id}
                      >
                        {appointmentDeleteId === appointmentForm.id ? "Deleting..." : "Delete"}
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <div className="appointments-list">
                {selectedShiftAppointments.length === 0 ? (
                  <div className="empty-banner">No appointments on this shift yet.</div>
                ) : (
                  selectedShiftAppointments.map((appointment) => (
                    <div
                      key={appointment.id}
                      className={`appointment-card ${canModifyAppointments ? "appointment-card-editable" : ""} ${
                        appointment.completed_at ? "appointment-card-completed" : ""
                      }`}
                      role={canModifyAppointments ? "button" : undefined}
                      tabIndex={canModifyAppointments ? 0 : undefined}
                      onClick={canModifyAppointments ? () => handleEditAppointment(appointment) : undefined}
                      onKeyDown={
                        canModifyAppointments
                          ? (event) => {
                              if (event.key !== "Enter" && event.key !== " ") return;
                              event.preventDefault();
                              handleEditAppointment(appointment);
                            }
                          : undefined
                      }
                      style={{
                        borderColor: appointment.color ?? APPOINTMENT_COLOR_OTHER_DEFAULT,
                        background: `${appointment.color ?? APPOINTMENT_COLOR_OTHER_DEFAULT}22`,
                      }}
                    >
                      <div className="appointment-card-header">
                        <div>
                          <p className="appointment-title">
                            {`${appointment.completed_at ? "Done · " : ""}${appointment.title?.trim() || "Appointment"}`}
                          </p>
                          <p className="appointment-card-meta">{formatAppointmentMetaLabel(appointment)}</p>
                        </div>
                        {canUpdateAppointmentChecklist ? (
                          <label
                            className="appointment-check-box"
                            aria-label={
                              appointment.completed_at
                                ? "Mark appointment incomplete"
                                : "Mark appointment complete"
                            }
                            onClick={(event) => event.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={Boolean(appointment.completed_at)}
                              disabled={appointmentChecklistSavingId === appointment.id}
                              onChange={(event) => {
                                if (event.currentTarget.checked) {
                                  openAppointmentChecklistPrompt(appointment);
                                  return;
                                }
                                void handleAppointmentChecklistSave(
                                  appointment,
                                  false,
                                  appointmentNoteDrafts[appointment.id] ?? appointment.completion_note ?? "",
                                );
                              }}
                            />
                          </label>
                        ) : null}
                      </div>
                      {!canUpdateAppointmentChecklist && !appointment.starts_at ? (
                        <p className="appointment-time">No time set</p>
                      ) : null}
                      {appointmentChecklistSavingId === appointment.id ? (
                        <p className="appointment-save-status">Saving...</p>
                      ) : null}
                      {appointment.completed_at || appointment.completion_note ? (
                        <div className="appointment-checklist">
                          {appointment.completed_at ? (
                            <p className="appointment-save-status">Appointment completed</p>
                          ) : null}
                          {appointment.completion_note ? (
                            <p className="appointment-description">
                              Completion note: {appointment.completion_note}
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                      {appointment.description ? (
                        <p className="appointment-description">{appointment.description}</p>
                      ) : null}
                      {canModifyAppointments ? (
                        <div className="appointment-actions">
                          <button
                            className="appointment-trash-button"
                            type="button"
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                              event.stopPropagation();
                              void handleDeleteAppointment(appointment.id);
                            }}
                            disabled={appointmentDeleteId === appointment.id}
                            aria-label="Delete appointment"
                            title="Delete appointment"
                          >
                            <Trash2 size={18} strokeWidth={2} aria-hidden="true" />
                          </button>
                        </div>
                      ) : null}
                      </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {appointmentChecklistTarget ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(event) => {
            if (event.target !== event.currentTarget) return;
            closeAppointmentChecklistPrompt();
          }}
        >
          <div className="modal-panel take-shift-panel appointment-note-panel">
            <div className="modal-header">
              <div>
                <p className="modal-eyebrow">Appointment checklist</p>
                <h3 className="modal-title">Appointment notes</h3>
              </div>
              <button
                className="appointment-note-icon-button"
                type="button"
                onClick={closeAppointmentChecklistPrompt}
                aria-label="Close"
                title="Close"
              >
                <X size={20} strokeWidth={2.25} aria-hidden="true" />
              </button>
            </div>
            <div className="modal-body">
              <label className="form-label">
                Notes (optional)
                <textarea
                  className="form-input form-textarea appointment-note-input"
                  placeholder="Add anything"
                  value={appointmentChecklistNoteDraft}
                  onChange={(event) => setAppointmentChecklistNoteDraft(event.target.value)}
                />
              </label>
              <div className="modal-actions">
                <button
                  className="account-button"
                  type="button"
                  onClick={() => {
                    void handleAppointmentChecklistSave(
                      appointmentChecklistTarget,
                      true,
                      appointmentChecklistNoteDraft,
                    );
                  }}
                  disabled={appointmentChecklistSavingId === appointmentChecklistTarget.id}
                >
                  <Check size={20} strokeWidth={2.25} aria-hidden="true" />
                  <span className="sr-only">
                    {appointmentChecklistSavingId === appointmentChecklistTarget.id ? "Saving" : "Save"}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {showTakeShiftPrompt ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="take-shift-title"
          onClick={(event) => {
            if (!showInactiveShiftNotice) handleModalBackdropClick(event);
            else if (event.target === event.currentTarget) closeTakeShiftPrompt();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && showInactiveShiftNotice) closeTakeShiftPrompt();
          }}
        >
          <div className={`modal-panel take-shift-panel ${isTakeShiftClosing ? "is-closing" : ""}`}>
            <div className="modal-header">
              <div>
                {showInactiveShiftNotice ? null : <p className="modal-eyebrow">Confirm</p>}
                <h3 className="modal-title" id="take-shift-title">
                  {showInactiveShiftNotice
                    ? "Volunteer account inactive"
                    : takeShiftMode === "join"
                      ? "Join Shift?"
                      : "Take Shift?"}
                </h3>
              </div>
              <button
                className="modal-close"
                type="button"
                onClick={closeTakeShiftPrompt}
                disabled={takeShiftLoading}
                aria-label="Close shift prompt"
              >
                <X size={22} strokeWidth={2.4} aria-hidden="true" />
              </button>
            </div>
            <div className="modal-body">
              <p className="modal-text">
                {showInactiveShiftNotice
                  ? "Our records indicate you have not volunteered in 3 weeks or more, to become an active volunteer again please contact Victoria at 970-485-5211."
                  : takeShiftMode === "join"
                    ? "Would you like to join this shift?"
                    : "Would you like to take this shift? This will reserve the spot for you."}
              </p>
              {!showInactiveShiftNotice && takeShiftMessage ? (
                <div className="error-banner">{takeShiftMessage}</div>
              ) : null}
              <div className="modal-actions">
                {showInactiveShiftNotice ? (
                  <button className="account-button" type="button" onClick={closeTakeShiftPrompt} autoFocus>
                    Close
                  </button>
                ) : (
                  <>
                    <button
                      className="nav-button"
                      type="button"
                      onClick={closeTakeShiftPrompt}
                      disabled={takeShiftLoading}
                      aria-label="No"
                      title="No"
                    >
                      <X size={18} strokeWidth={2.4} aria-hidden="true" />
                    </button>
                    <button
                      className="account-button"
                      type="button"
                      onClick={handleConfirmTakeShift}
                      disabled={takeShiftLoading}
                      aria-label={
                        takeShiftLoading
                          ? "Saving"
                          : takeShiftMode === "join"
                            ? "Join shift"
                            : "Request to be added"
                      }
                      title={
                        takeShiftLoading
                          ? "Saving"
                          : takeShiftMode === "join"
                            ? "Join shift"
                            : "Request to be added"
                      }
                    >
                      <Check size={18} strokeWidth={2.4} aria-hidden="true" />
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : null}


      {showNotifications ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={handleModalBackdropClick}>
          <div className="modal-panel account-panel notifications-panel">
            <div className="modal-header">
              <div>
                <h3 className="modal-title">Notifications</h3>
                {notificationsSyncing ? <p className="modal-eyebrow">Syncing...</p> : null}
              </div>
              <button
                className="modal-close notification-close-icon"
                type="button"
                aria-label="Close notifications"
                onClick={() => setShowNotifications(false)}
              >
                X
              </button>
            </div>
            <div className="notifications-toolbar">
              {isAdminAccount && adminNotificationTab === "requests" &&
              (adminRequestCount > 1 || bulkApprovalProgress !== null) ? (
                <button
                  className="account-button notification-approve-all"
                  type="button"
                  onClick={() => void handleApproveAllRequests()}
                  disabled={notificationsLoading || bulkApprovalProgress !== null}
                  aria-busy={bulkApprovalProgress !== null}
                >
                  <Check size={18} strokeWidth={2.4} aria-hidden="true" />
                  {bulkApprovalProgress
                    ? `Approving ${bulkApprovalProgress.completed}/${bulkApprovalProgress.total}…`
                    : `Approve All (${adminRequestCount})`}
                </button>
              ) : null}
              <button
                className="account-button notification-delete-action"
                type="button"
                onClick={handleDeleteAllNotifications}
                disabled={notifications.length === 0 || bulkApprovalProgress !== null}
                aria-label="Hide all notifications"
                title="Hide all notifications"
              >
                <Trash2 size={18} strokeWidth={2.35} aria-hidden="true" />
              </button>
            </div>
            {isAdminAccount ? (
              <div className="notification-tabs" role="tablist" aria-label="Notification type">
                <button
                  className={`notification-tab ${adminNotificationTab === "requests" ? "active" : ""}`}
                  type="button"
                  role="tab"
                  aria-selected={adminNotificationTab === "requests"}
                  onClick={() => setAdminNotificationTab("requests")}
                >
                  Requests
                  <span className="notification-tab-count">{adminRequestCount + accessRequestCount}</span>
                </button>
                <button
                  className={`notification-tab ${adminNotificationTab === "notifications" ? "active" : ""}`}
                  type="button"
                  role="tab"
                  aria-selected={adminNotificationTab === "notifications"}
                  onClick={() => setAdminNotificationTab("notifications")}
                >
                  Notifications
                  <span className="notification-tab-count">{adminOtherNotificationCount}</span>
                </button>
              </div>
            ) : null}
            <div className="modal-body">
              {notificationsInitialLoading ? (
                <div className="notifications-skeletons" aria-hidden="true">
                  <div className="notification-skeleton" />
                  <div className="notification-skeleton" />
                  <div className="notification-skeleton" />
                </div>
              ) : null}
              {notificationsMessage ? (
                <div className="error-banner" role="status">{notificationsMessage}</div>
              ) : null}
              {showAccessRequestNotice ? (
                <div className="notification-card">
                  <div>
                    <p className="notification-name">Volunteer access requests</p>
                    <p className="notification-meta">{accessRequestCount} awaiting review</p>
                  </div>
                  <button
                    className="account-button"
                    type="button"
                    onClick={() => {
                      setShowNotifications(false);
                      setSelectedVolunteer(null);
                      setVolunteerSearchInput("");
                      setVolunteerRoleFilter("All");
                      setShowVolunteers(true);
                    }}
                  >
                    Review
                  </button>
                </div>
              ) : null}
              {visibleNotifications.length === 0 && !notificationsInitialLoading && !showAccessRequestNotice ? (
                <div className="empty-banner">
                  {isAdminAccount && adminNotificationTab === "requests"
                    ? "No Requests"
                    : "Nothing Here!"}
                </div>
              ) : null}
              {visibleNotifications.length > 0 ? (
                <motion.div className="notifications-list" layout={prefersReducedMotion ? false : "position"}>
                  <AnimatePresence initial={false}>
                  {visibleNotifications.map((request, index) => {
                    const isLatest = index === 0;
                    if (isAppointmentNotification(request)) {
                      const shiftInstance = request.shift_instance;
                      const fallbackNotificationShiftFromQuery =
                        (shiftInstance?.id ?? request.shift_instance_id ?? null) != null
                          ? notificationShiftFallbacks[
                              Number(shiftInstance?.id ?? request.shift_instance_id ?? -1)
                            ] ?? null
                          : null;
                      const fallbackNotificationShiftFromCalendar =
                        ((shiftInstance?.id ?? request.shift_instance_id ?? null) != null
                          ? instanceShifts.find(
                              (shift) =>
                                shift.instanceId === (shiftInstance?.id ?? request.shift_instance_id ?? -1),
                            )
                          : null);
                      const appointmentLabel = formatAppointmentNotificationBodyWithNote(
                        request,
                        request.event_type === "completed" ? request.completion_note : null,
                      );
                      const appointmentDateValue =
                        request.starts_at ??
                        shiftInstance?.starts_at ??
                        shiftInstance?.shift_date ??
                        fallbackNotificationShiftFromQuery?.starts_at ??
                        fallbackNotificationShiftFromQuery?.shift_date ??
                        fallbackNotificationShiftFromCalendar?.start.toISOString() ??
                        null;
                      const appointmentAction =
                        request.event_type === "completed"
                          ? "completed"
                          : request.event_type === "updated"
                            ? "updated"
                            : request.event_type === "deleted"
                              ? "deleted"
                            : "added";
                      const appointmentNotificationTitle = formatAppointmentNotificationTitle(
                        appointmentAction,
                        appointmentDateValue,
                      );

                      return renderNotificationCard(
                        request,
                        index,
                        isLatest,
                        <>
                          {isLatest ? <span className="notification-tag">Latest</span> : null}
                          <p className="notification-name">{appointmentNotificationTitle}</p>
                          <p className="notification-reason">{appointmentLabel}</p>
                        </>,
                      );
                    }
                    if (isLeadNeededNotification(request)) {
                      const shiftInstance = request.shift_instance;
                      const fallbackNotificationShiftFromQuery =
                        (shiftInstance?.id ?? request.shift_instance_id ?? null) != null
                          ? notificationShiftFallbacks[
                              Number(shiftInstance?.id ?? request.shift_instance_id ?? -1)
                            ] ?? null
                          : null;
                      const fallbackNotificationShiftFromCalendar =
                        ((shiftInstance?.id ?? request.shift_instance_id ?? null) != null
                          ? instanceShifts.find(
                              (shift) =>
                                shift.instanceId === (shiftInstance?.id ?? request.shift_instance_id ?? -1),
                            )
                          : null);
                      const leadNeededShiftLabel = formatShortShiftRequestLabel(
                        shiftInstance?.starts_at || shiftInstance?.shift_date
                          ? shiftInstance
                          : fallbackNotificationShiftFromQuery
                            ? fallbackNotificationShiftFromQuery
                            : fallbackNotificationShiftFromCalendar
                              ? {
                                  starts_at: fallbackNotificationShiftFromCalendar.start.toISOString(),
                                  title: fallbackNotificationShiftFromCalendar.title,
                                }
                              : null,
                      );
                      const shiftTitle = shiftInstance?.template?.title ?? "Shift";
                      const shiftTimeLabel =
                        shiftInstance?.starts_at || shiftInstance?.shift_date
                          ? formatResolvedShiftDateTimeRange(shiftInstance)
                          : leadNeededShiftLabel;
                      const notificationTitle =
                        request.notification_type === "lead_needed_test"
                          ? "Test lead-needed alert"
                          : "Lead needed tomorrow";

                      return renderNotificationCard(
                        request,
                        index,
                        isLatest,
                        <>
                          {isLatest ? <span className="notification-tag">Latest</span> : null}
                          <p className="notification-meta">{shiftTimeLabel}</p>
                          <p className="notification-name">{notificationTitle}</p>
                          <p className="notification-reason">
                            {shiftTitle} ({leadNeededShiftLabel})
                          </p>
                        </>,
                      );
                    }
                    if (isShadowFollowUpNotification(request)) {
                      const volunteerName =
                        request.shadow_name ||
                        request.volunteer?.preferred_name ||
                        request.volunteer?.full_name ||
                        "Shadow volunteer";
                      const volunteerNameClass =
                        request.volunteer?.role === "Admin"
                          ? "volunteer-name volunteer-name-admin"
                          : request.volunteer?.role === "Lead"
                            ? "volunteer-name volunteer-name-lead"
                            : "volunteer-name volunteer-name-regular";

                      return renderNotificationCard(
                        request,
                        index,
                        isLatest,
                        <>
                          {isLatest ? <span className="notification-tag">Latest</span> : null}
                          <p className="notification-name">
                            Second shadow shift done for{" "}
                            <span className={volunteerNameClass}>{volunteerName}</span>
                          </p>
                          <p className="notification-reason">
                            Reach out to ask what weekly shift they want.
                          </p>
                        </>,
                        isMobile ? null : (
                          <>
                            <button
                              className="account-button notification-icon-action"
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                setVolunteerSearchInput(volunteerName);
                                setVolunteerRoleFilter("All");
                                setSelectedVolunteer(null);
                                setShowVolunteers(true);
                              }}
                              aria-label="Find volunteer"
                              title="Find volunteer"
                            >
                              <Search size={18} strokeWidth={2.25} aria-hidden="true" />
                            </button>
                            <button
                              className="account-button notification-icon-action"
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                void handleDismissNotification(request, index);
                              }}
                              disabled={notificationDeletingIds.has(request.id)}
                              aria-label="Delete notification"
                              title="Delete notification"
                            >
                              <X size={18} strokeWidth={2.5} aria-hidden="true" />
                            </button>
                          </>
                        ),
                        {
                          hideCornerDelete: true,
                        },
                      );
                    }
                    if (isRecurringAssignmentNotification(request)) {
                      const volunteerName =
                        request.volunteer?.preferred_name ||
                        request.volunteer?.full_name ||
                        "Volunteer";
                      const volunteerNameClass =
                        request.volunteer?.role === "Admin"
                          ? "volunteer-name volunteer-name-admin"
                          : request.volunteer?.role === "Lead"
                            ? "volunteer-name volunteer-name-lead"
                            : "volunteer-name volunteer-name-regular";
                      const notificationTitle =
                        request.event_type === "removed"
                          ? "Recurring shifts removed"
                          : request.event_type === "changed"
                            ? "Recurring shifts updated"
                            : "Recurring shifts created";
                      const recurringAction =
                        request.event_type === "removed"
                          ? "removed"
                          : request.event_type === "changed"
                            ? "updated"
                            : "created";
                      const notificationBody = isAdminAccount
                        ? request.volunteer_count && request.volunteer_count > 1
                          ? `${request.count} recurring shift${request.count === 1 ? "" : "s"} ${recurringAction} for ${request.volunteer_count} volunteers.`
                          : (
                            <>
                              <span className={volunteerNameClass}>{volunteerName}</span>
                            </>
                            )
                        : "Your schedule was updated.";

                      return renderNotificationCard(
                        request,
                        index,
                        isLatest,
                        <>
                          {isLatest ? <span className="notification-tag">Latest</span> : null}
                          <p className="notification-name">{notificationTitle}</p>
                          <p className="notification-reason">{notificationBody}</p>
                        </>,
                      );
                    }

                    if (isShiftUpdateNotification(request)) {
                      const volunteerName = request.volunteer_name || "Volunteer";
                      const volunteerNameClass =
                        request.volunteer_role === "Admin"
                          ? "volunteer-name volunteer-name-admin"
                          : request.volunteer_role === "Lead"
                            ? "volunteer-name volunteer-name-lead"
                            : "volunteer-name volunteer-name-regular";
                      const fallbackNotificationShiftFromQuery =
                        (request.shift_instance?.id ?? request.shift_instance_id ?? null) != null
                          ? notificationShiftFallbacks[
                              Number(request.shift_instance?.id ?? request.shift_instance_id ?? -1)
                            ] ?? null
                          : null;
                      const fallbackNotificationShiftFromCalendar =
                        ((request.shift_instance?.id ?? request.shift_instance_id ?? null) != null
                          ? instanceShifts.find(
                              (shift) =>
                                shift.instanceId === (request.shift_instance?.id ?? request.shift_instance_id ?? -1),
                            )
                          : null);
                      const shiftLabel = formatShortShiftRequestLabel(
                        request.shift_instance?.starts_at || request.shift_instance?.shift_date
                          ? request.shift_instance
                          : fallbackNotificationShiftFromQuery
                            ? fallbackNotificationShiftFromQuery
                            : fallbackNotificationShiftFromCalendar
                              ? {
                                  starts_at: fallbackNotificationShiftFromCalendar.start.toISOString(),
                                  title: fallbackNotificationShiftFromCalendar.title,
                                }
                              : null,
                      );
                      const actionLabel =
                        request.event_type === "removed"
                          ? "removed from"
                          : request.event_type === "dropped"
                            ? "dropped"
                            : request.event_type === "approved"
                              ? "approved for"
                              : "added to";

                      return renderNotificationCard(
                        request,
                        index,
                        isLatest,
                        <>
                          {isLatest ? <span className="notification-tag">Latest</span> : null}
                          <p className="notification-name">
                            <span className={volunteerNameClass}>{volunteerName}</span> {actionLabel} shift
                          </p>
                          <p className="notification-meta">{shiftLabel}</p>
                          {request.body ? <p className="notification-reason">{request.body}</p> : null}
                        </>,
                      );
                    }

                    const volunteerName =
                      request.volunteer?.preferred_name ||
                      request.volunteer?.full_name ||
                      "Volunteer";
                    const volunteerNameClass =
                      request.volunteer?.role === "Admin"
                        ? "volunteer-name volunteer-name-admin"
                        : request.volunteer?.role === "Lead"
                          ? "volunteer-name volunteer-name-lead"
                          : "volunteer-name volunteer-name-regular";
                    const shiftInstance = request.shift_instance;
                    const fallbackNotificationShiftFromQuery =
                      (shiftInstance?.id ?? request.shift_instance_id ?? null) != null
                        ? notificationShiftFallbacks[
                            Number(shiftInstance?.id ?? request.shift_instance_id ?? -1)
                          ] ?? null
                        : null;
                    const fallbackNotificationShiftFromCalendar =
                      ((shiftInstance?.id ?? request.shift_instance_id ?? null) != null
                        ? instanceShifts.find(
                            (shift) =>
                              shift.instanceId === (shiftInstance?.id ?? request.shift_instance_id ?? -1),
                          )
                        : null);
                    const notificationShiftLabel = formatShortShiftRequestLabel(
                      shiftInstance?.starts_at || shiftInstance?.shift_date
                        ? shiftInstance
                        : fallbackNotificationShiftFromQuery
                          ? fallbackNotificationShiftFromQuery
                          : fallbackNotificationShiftFromCalendar
                          ? {
                              starts_at: fallbackNotificationShiftFromCalendar.start.toISOString(),
                              title: fallbackNotificationShiftFromCalendar.title,
                            }
                          : null,
                    );
                    const droppedShiftNotificationLabel = formatDroppedShiftNotificationLabel(
                      shiftInstance?.starts_at || shiftInstance?.shift_date
                        ? shiftInstance
                        : fallbackNotificationShiftFromQuery
                          ? fallbackNotificationShiftFromQuery
                          : fallbackNotificationShiftFromCalendar
                          ? {
                              starts_at: fallbackNotificationShiftFromCalendar.start.toISOString(),
                              title: fallbackNotificationShiftFromCalendar.title,
                            }
                          : null,
                    );
                    const joinRequestNotificationLabel = formatJoinRequestNotificationLabel(
                      shiftInstance?.starts_at || shiftInstance?.shift_date
                        ? shiftInstance
                        : fallbackNotificationShiftFromQuery
                          ? fallbackNotificationShiftFromQuery
                          : fallbackNotificationShiftFromCalendar
                          ? {
                              starts_at: fallbackNotificationShiftFromCalendar.start.toISOString(),
                              title: fallbackNotificationShiftFromCalendar.title,
                            }
                          : null,
                    );
                    const shiftTitle = shiftInstance?.template?.title ?? "Shift";
                    const timeLine =
                      request.status === "pending"
                        ? notificationShiftLabel
                        : `${formatResolvedShiftDateTimeRange(
                            shiftInstance?.starts_at || shiftInstance?.shift_date
                              ? shiftInstance
                              : fallbackNotificationShiftFromQuery
                                ? fallbackNotificationShiftFromQuery
                                : fallbackNotificationShiftFromCalendar
                                  ? {
                                      starts_at: fallbackNotificationShiftFromCalendar.start.toISOString(),
                                      ends_at: fallbackNotificationShiftFromCalendar.end.toISOString(),
                                      title: fallbackNotificationShiftFromCalendar.title,
                                    }
                                  : null,
                          )} · ${shiftTitle}`;
                    const readableDropReason = normalizeDropReason(request.dropped_reason);
                    if (isAdminAccount) {
                      if (request.status === "dropped") {
                        return renderNotificationCard(
                          request,
                          index,
                          isLatest,
                          <>
                            {isLatest ? <span className="notification-tag">Latest</span> : null}
                            <p className="notification-name">
                              <span className={volunteerNameClass}>{volunteerName}</span>
                            </p>
                            <p className="notification-meta">{droppedShiftNotificationLabel}</p>
                            {readableDropReason ? (
                              <p className="notification-reason">{readableDropReason}</p>
                            ) : null}
                          </>,
                        );
                      }
                      return renderNotificationCard(
                        request,
                        index,
                        isLatest,
                        <>
                          {isLatest ? <span className="notification-tag">Latest</span> : null}
                          <p className="notification-name">
                            <span className={volunteerNameClass}>{volunteerName}</span> Requested to join:
                          </p>
                          <p className="notification-meta">{joinRequestNotificationLabel}</p>
                        </>,
                        isMobile ? null : (
                          <>
                            <button
                              className="nav-button"
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                void handleNotificationDecision(request.id, "deny");
                              }}
                              disabled={notificationsLoading || bulkApprovalProgress !== null}
                              aria-label="Deny"
                              title="Deny"
                            >
                              <X size={18} strokeWidth={2.4} aria-hidden="true" />
                            </button>
                            <button
                              className="account-button"
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                void handleNotificationDecision(request.id, "approve");
                              }}
                              disabled={notificationsLoading || bulkApprovalProgress !== null}
                              aria-label="Approve"
                              title="Approve"
                            >
                              <Check size={18} strokeWidth={2.4} aria-hidden="true" />
                            </button>
                          </>
                        ),
                        {
                          mobileSwipeMode: "decision",
                          hideCornerDelete: isMobile,
                        },
                      );
                    }

                    const statusLabel =
                      request.status === "active"
                        ? "Your shift was approved!"
                        : isAdminRemovalReason(request.dropped_reason)
                          ? `You Have Been Removed From ${shiftTitle}`
                          : isSelfDropReason(request.dropped_reason)
                            ? `You Left ${shiftTitle}`
                          : `Shift Denied · ${shiftTitle}`;
                    const statusMeta =
                      request.status === "dropped" ? droppedShiftNotificationLabel : timeLine;

                    return renderNotificationCard(
                      request,
                      index,
                      isLatest,
                      <>
                        {isLatest ? <span className="notification-tag">Latest</span> : null}
                        <p className="notification-meta">{statusMeta}</p>
                        <p className="notification-name">{statusLabel}</p>
                        {request.status === "dropped" &&
                        readableDropReason &&
                        !isAdminRemovalReason(request.dropped_reason) &&
                        !isSelfDropReason(request.dropped_reason) ? (
                          <p className="notification-reason">{readableDropReason}</p>
                        ) : null}
                      </>,
                    );
                  })}
                  </AnimatePresence>
                </motion.div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
      {showAssignVolunteer ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={handleModalBackdropClick}>
          <div className="modal-panel account-panel">
            <div className="modal-header">
              <div>
                <p className="modal-eyebrow">Admin</p>
                <h3 className="modal-title">
                  {assignOtherMode === "shadow" ? "Add shadow shift" : "Add volunteer to shift"}
                </h3>
              </div>
              <button
                className="modal-close"
                type="button"
                onClick={closeAssignVolunteerModal}
                disabled={assignLoading || assignOtherLoading}
              >
                <X size={22} strokeWidth={2.4} aria-hidden="true" />
              </button>
            </div>
            <div className="modal-body">
              {assignMessage ? (
                <div className="error-banner" role="alert" ref={(node) => { node?.scrollIntoView({ block: "nearest" }); }}>
                  {assignMessage}
                </div>
              ) : null}
              {assignLoading || assignOtherLoading ? (
                <div className="loading-banner" role="status" ref={(node) => { node?.scrollIntoView({ block: "nearest" }); }}>
                  {assignOtherLoading ? "Adding Other..." : assignOtherMode === "shadow" ? "Adding shadow shift..." : "Adding volunteer..."}
                </div>
              ) : null}
              {volunteersLoading ? (
                <div className="loading-banner">Loading volunteers...</div>
              ) : null}
              {volunteersMessage ? (
                <div className="error-banner">{volunteersMessage}</div>
              ) : null}
              <div className="volunteer-role-filters" role="tablist" aria-label="Assignable volunteer role filters">
                <button
                  className={`volunteer-role-filter ${
                    assignVolunteerRoleFilter === "All" ? "active" : ""
                  }`}
                  type="button"
                  role="tab"
                  aria-selected={assignVolunteerRoleFilter === "All"}
                  onClick={() => setAssignVolunteerRoleFilter("All")}
                >
                  All
                </button>
                <button
                  className={`volunteer-role-filter ${
                    assignVolunteerRoleFilter === "Admin" ? "active role-admin" : ""
                  }`}
                  type="button"
                  role="tab"
                  aria-selected={assignVolunteerRoleFilter === "Admin"}
                  onClick={() => setAssignVolunteerRoleFilter("Admin")}
                >
                  Admin
                </button>
                <button
                  className={`volunteer-role-filter ${
                    assignVolunteerRoleFilter === "Lead" ? "active role-lead" : ""
                  }`}
                  type="button"
                  role="tab"
                  aria-selected={assignVolunteerRoleFilter === "Lead"}
                  onClick={() => setAssignVolunteerRoleFilter("Lead")}
                >
                  Lead
                </button>
                <button
                  className={`volunteer-role-filter ${
                    assignVolunteerRoleFilter === "Regular Volunteer" ? "active role-regular" : ""
                  }`}
                  type="button"
                  role="tab"
                  aria-selected={assignVolunteerRoleFilter === "Regular Volunteer"}
                  onClick={() => setAssignVolunteerRoleFilter("Regular Volunteer")}
                >
                  Reg Volunteers
                </button>
              </div>
              <label className="form-field">
                <span className="form-label">Search volunteers</span>
                <input
                  className="form-input"
                  type="text"
                  placeholder="Type a name"
                  value={assignVolunteerSearchInput}
                  onChange={(event) => setAssignVolunteerSearchInput(event.target.value)}
                />
              </label>
              <div className="modal-actions assign-volunteer-actions">
                <button
                  className="account-button"
                  type="button"
                  disabled={assignLoading || assignOtherLoading}
                  onClick={() => {
                    setAssignOtherMode("other");
                    setShowAssignOtherForm((current) => !(current && assignOtherMode === "other"));
                  }}
                >
                  {showAssignOtherForm && assignOtherMode === "other" ? "Cancel Add Other" : "Add Other"}
                </button>
                <button
                  className={`account-button ${assignOtherMode === "shadow" ? "active" : ""}`}
                  type="button"
                  disabled={assignLoading || assignOtherLoading}
                  onClick={() => {
                    setShowAssignOtherForm(false);
                    setAssignOtherMode((current) => (current === "shadow" ? "other" : "shadow"));
                  }}
                >
                  {assignOtherMode === "shadow" ? "Cancel Shadow Shift" : "Add Shadow Shift"}
                </button>
              </div>
              {showAssignOtherForm ? (
                <div className="account-section">
                  <label className="form-field">
                        <span className="form-label">
                      Other name
                    </span>
                    <input
                      className="form-input"
                      type="text"
                      placeholder="Example: CSU Club Group"
                      value={assignOtherName}
                      onChange={(event) => setAssignOtherName(event.target.value)}
                    />
                  </label>
                  <label className="form-field">
                    <span className="form-label">Details (optional)</span>
                    <textarea
                      className="form-input form-textarea"
                      placeholder="Optional details"
                      value={assignOtherDetails}
                      onChange={(event) => setAssignOtherDetails(event.target.value)}
                    />
                  </label>
                  <div className="modal-actions">
                    <button
                      className="account-button"
                      type="button"
                      disabled={assignLoading || assignOtherLoading}
                      onClick={() => void handleAssignOther()}
                    >
                      {assignOtherLoading
                        ? "Adding..."
                        : "Save Other"}
                    </button>
                  </div>
                </div>
              ) : null}
              {filteredAssignableVolunteers.length === 0 && !volunteersLoading ? (
                <div className="empty-banner">No volunteers found.</div>
              ) : null}
              <div className="volunteers-list">
                {filteredAssignableVolunteers.map((volunteer) => {
                    const name = volunteer.preferred_name || volunteer.full_name || "Volunteer";
                    const roleLabel =
                      volunteer.role === "Lead"
                        ? "Lead Volunteer"
                        : volunteer.role === "Regular Volunteer"
                          ? "Regular Volunteer"
                          : "Admin";
                    const nameClass =
                      volunteer.role === "Admin"
                        ? "volunteer-name volunteer-name-admin"
                        : volunteer.role === "Lead"
                          ? "volunteer-name volunteer-name-lead"
                          : "volunteer-name volunteer-name-regular";
                    return (
                      <button
                        key={volunteer.id}
                        className="volunteer-row"
                        type="button"
                        disabled={assignLoading || assignOtherLoading}
                        onClick={() => handleAssignVolunteer(volunteer.id)}
                      >
                        <div className="volunteer-main">
                          <p className={nameClass}>{name}</p>
                          <p className="volunteer-meta">
                            {assignOtherMode === "shadow" ? `Shadow shift · ${roleLabel}` : roleLabel}
                          </p>
                        </div>
                        <span className="volunteer-joined">
                          Joined {formatDate(volunteer.joined_at)}
                        </span>
                      </button>
                    );
                  })}
              </div>
            </div>
          </div>
        </div>
      ) : null}
      {showHelpfulLinks ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={handleModalBackdropClick}>
          <div className="modal-panel account-panel helpful-modal">
            <div className="modal-header">
              <div>
                <p className="modal-eyebrow">Resources</p>
                <h3 className="modal-title">Helpful Links</h3>
              </div>
              <button
                className="modal-close"
                type="button"
                onClick={() => setShowHelpfulLinks(false)}
              >
                <X size={22} strokeWidth={2.4} aria-hidden="true" />
              </button>
            </div>
            <div className="modal-body">
              <div className="helpful-links">
                {helpfulLinks.map((link) => (
                  <a
                    key={link.url}
                    className="helpful-link"
                    href={link.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {link.label}
                  </a>
                ))}
              </div>
              <div className="helpful-section">
                <h4 className="helpful-heading">Volunteer Outreach Numbers</h4>
                <div className="helpful-contacts">
                  <div className="helpful-contact">
                    <span className="helpful-name">Victoria</span>
                    <div className="helpful-phone-actions">
                      <a className="helpful-phone" href="tel:9704855211">
                        970-485-5211
                      </a>
                    </div>
                  </div>
                  <div className="helpful-contact">
                    <span className="helpful-name">Megan</span>
                    <div className="helpful-phone-actions">
                      <a className="helpful-phone" href="tel:9704028197">
                        970-402-8197
                      </a>
                    </div>
                  </div>
                  <div className="helpful-contact">
                    <span className="helpful-name">Arika</span>
                    <div className="helpful-phone-actions">
                      <a className="helpful-phone" href="tel:2623530988">
                        262-353-0988
                      </a>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {showDropConfirm ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={handleModalBackdropClick}>
          <div className="modal-panel take-shift-panel">
            <div className="modal-header">
              <div>
                <p className="modal-eyebrow">Confirm</p>
                <h3 className="modal-title">Drop Shift?</h3>
              </div>
              <button
                className="modal-close"
                type="button"
                onClick={() => setShowDropConfirm(false)}
                disabled={dropLoading}
              >
                <X size={22} strokeWidth={2.4} aria-hidden="true" />
              </button>
            </div>
            <div className="modal-body">
              {dropMessage ? <div className="error-banner" role="alert">{dropMessage}</div> : null}
              <div className="modal-actions">
                <button
                  className="nav-button"
                  type="button"
                  onClick={() => setShowDropConfirm(false)}
                  disabled={dropLoading}
                  aria-label="No"
                  title="No"
                >
                  <X size={18} strokeWidth={2.4} aria-hidden="true" />
                </button>
                <button
                  className="account-button"
                  type="button"
                  disabled={dropLoading}
                  onClick={() => {
                    if (isAdminAccount) {
                      void handleDropShift();
                    } else {
                      setShowDropConfirm(false);
                      setShowDropReason(true);
                    }
                  }}
                  aria-label="Drop shift"
                  title="Drop shift"
                >
                  <Check size={18} strokeWidth={2.4} aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {showDropReason ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={handleModalBackdropClick}>
          <div className="modal-panel take-shift-panel">
            <div className="modal-header">
              <div>
                <p className="modal-eyebrow">Drop Shift</p>
                <h3 className="modal-title">Reason</h3>
              </div>
              <button
                className="modal-close"
                type="button"
                onClick={() => setShowDropReason(false)}
                disabled={dropLoading}
              >
                <X size={22} strokeWidth={2.4} aria-hidden="true" />
              </button>
            </div>
            <div className="modal-body">
              {dropMessage ? <div className="error-banner" role="alert">{dropMessage}</div> : null}
              <label className="form-field">
                <span className="form-label">Reason</span>
                <textarea
                  className="form-input form-textarea"
                  rows={3}
                  value={dropReason}
                  disabled={dropLoading}
                  onChange={(event) => setDropReason(event.target.value)}
                />
              </label>
              <div className="modal-actions">
                <button
                  className="nav-button"
                  type="button"
                  onClick={() => setShowDropReason(false)}
                  disabled={dropLoading}
                  aria-label="No"
                  title="No"
                >
                  <X size={18} strokeWidth={2.4} aria-hidden="true" />
                </button>
                <button
                  className="account-button"
                  type="button"
                  onClick={handleDropShift}
                  disabled={dropLoading}
                  aria-label="Submit drop"
                  title="Submit drop"
                >
                  <Check size={18} strokeWidth={2.4} aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {showDenyPrompt ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={handleModalBackdropClick}>
          <div className="modal-panel take-shift-panel">
            <div className="modal-header">
              <div>
                <p className="modal-eyebrow">Admin</p>
                <h3 className="modal-title">Deny request</h3>
              </div>
              <button
                className="modal-close"
                type="button"
                onClick={() => setShowDenyPrompt(false)}
              >
                <X size={22} strokeWidth={2.4} aria-hidden="true" />
              </button>
            </div>
            <div className="modal-body">
              <label className="form-field">
                <span className="form-label">Reason</span>
                <textarea
                  className="form-input form-textarea"
                  rows={3}
                  value={denyReason}
                  onChange={(event) => setDenyReason(event.target.value)}
                />
              </label>
              <div className="modal-actions">
                <button
                  className="nav-button"
                  type="button"
                  onClick={() => setShowDenyPrompt(false)}
                  aria-label="No"
                  title="No"
                >
                  <X size={18} strokeWidth={2.4} aria-hidden="true" />
                </button>
                <button
                  className="account-button"
                  type="button"
                  onClick={handleConfirmDeny}
                  aria-label="Deny request"
                  title="Deny request"
                >
                  <Check size={18} strokeWidth={2.4} aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {showPendingDecisionPrompt ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={handleModalBackdropClick}>
          <div className="modal-panel take-shift-panel">
            <div className="modal-header">
              <div>
                <p className="modal-eyebrow">Admin</p>
                <h3 className="modal-title">Pending request</h3>
              </div>
              <button
                className="modal-close"
                type="button"
                onClick={() => {
                  setShowPendingDecisionPrompt(false);
                  setPendingDecisionTarget(null);
                }}
              >
                <X size={22} strokeWidth={2.4} aria-hidden="true" />
              </button>
            </div>
            <div className="modal-body">
              <p className="modal-text">
                {pendingDecisionTarget
                  ? `${pendingDecisionTarget.name} requested to join this shift.`
                  : "This volunteer requested to join this shift."}
              </p>
              <div className="modal-actions">
                <button
                  className="nav-button"
                  type="button"
                  onClick={() => {
                    if (!pendingDecisionTarget) return;
                    const targetId = pendingDecisionTarget.id;
                    setShowPendingDecisionPrompt(false);
                    setPendingDecisionTarget(null);
                    void handleNotificationDecision(targetId, "deny");
                  }}
                  disabled={notificationsLoading || bulkApprovalProgress !== null}
                  aria-label="Deny"
                  title="Deny"
                >
                  <X size={18} strokeWidth={2.4} aria-hidden="true" />
                </button>
                <button
                  className="account-button"
                  type="button"
                  onClick={() => {
                    if (!pendingDecisionTarget) return;
                    const targetId = pendingDecisionTarget.id;
                    setShowPendingDecisionPrompt(false);
                    setPendingDecisionTarget(null);
                    void handleNotificationDecision(targetId, "approve");
                  }}
                  disabled={notificationsLoading || bulkApprovalProgress !== null}
                  aria-label="Approve"
                  title="Approve"
                >
                  <Check size={18} strokeWidth={2.4} aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {showRemovePrompt ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="remove-volunteer-title"
          onClick={handleModalBackdropClick}
        >
          <div className="modal-panel take-shift-panel remove-volunteer-panel">
            <div className="modal-header">
              <div>
                <h3 className="modal-title" id="remove-volunteer-title">
                  {!isAdminAccount
                    ? "Mark no call, no show?"
                    : removeTarget?.volunteer?.id ? "Remove volunteer?" : "Remove other entry?"}
                </h3>
              </div>
              <button
                className="appointment-note-icon-button"
                type="button"
                onClick={() => setShowRemovePrompt(false)}
                disabled={removeLoading}
                aria-label="Close"
                title="Close"
              >
                <X size={20} strokeWidth={2.25} aria-hidden="true" />
              </button>
            </div>
            <div className="modal-body">
              <p className="modal-text">
                Remove{" "}
                <span
                  className={
                    removeTarget?.volunteer?.role === "Admin"
                      ? "volunteer-name-admin"
                      : removeTarget?.volunteer?.role === "Lead"
                        ? "volunteer-name-lead"
                        : removeTarget?.volunteer?.id
                          ? "volunteer-name-regular"
                          : "volunteer-name-other"
                  }
                >
                  {removeTarget?.volunteer?.preferred_name ||
                    removeTarget?.volunteer?.full_name ||
                    parseOtherAssignmentNote(removeTarget?.notes).name ||
                    "this entry"}
                </span>{" "}
                from this shift?
              </p>
              {isAdminAccount && removeTarget?.volunteer?.id ? (
                <>
                  <label className="form-field">
                    <span className="form-label">Reason (optional)</span>
                    <select
                      className="form-input"
                      value={removeReason}
                      onChange={(event) => setRemoveReason(event.target.value)}
                      disabled={removeLoading}
                    >
                      <option value="">No reason</option>
                      {removeTarget.status === "active" &&
                        removeTarget.volunteer.id !== session.user.id &&
                        removeTarget.shift_instance?.starts_at &&
                        Date.parse(removeTarget.shift_instance.starts_at) <= Date.now() ? (
                          <option value={NO_SHOW_REASON}>{NO_SHOW_REASON}</option>
                        ) : null}
                      <option value="other">Other</option>
                    </select>
                  </label>
                  {removeReason === "other" ? (
                    <label className="form-field">
                      <span className="form-label">Custom reason</span>
                      <textarea
                        className="form-input form-textarea"
                        rows={2}
                        value={customRemoveReason}
                        onChange={(event) => setCustomRemoveReason(event.target.value)}
                        disabled={removeLoading}
                      />
                    </label>
                  ) : null}
                </>
              ) : null}
              {removeReason === NO_SHOW_REASON ? (
                <p className="modal-text">This will be recorded in the call-out log and the volunteer will be notified by email.</p>
              ) : null}
              {removeMessage ? (
                <div className="error-banner">{removeMessage}</div>
              ) : null}
              <div className="modal-actions">
                <button
                  className={removeReason === NO_SHOW_REASON
                    ? "account-button volunteer-note-icon-action"
                    : "volunteer-note-icon-action volunteer-note-trash-action"}
                  type="button"
                  onClick={handleRemoveVolunteer}
                  disabled={removeLoading}
                  aria-label={removeReason === NO_SHOW_REASON
                    ? removeLoading ? "Saving no call, no show" : "Mark no call, no show"
                    : removeLoading ? "Removing" : removeTarget?.volunteer?.id ? "Remove volunteer" : "Remove entry"}
                  title={removeReason === NO_SHOW_REASON ? "Mark no call, no show" : undefined}
                >
                  {removeReason === NO_SHOW_REASON
                    ? <Check size={20} strokeWidth={2.25} aria-hidden="true" />
                    : <Trash2 size={20} strokeWidth={2} aria-hidden="true" />}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {showAssignmentNotes ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={handleModalBackdropClick}>
          <div className="modal-panel take-shift-panel volunteer-note-panel">
            <div className="modal-header">
              <div>
                <p className="modal-eyebrow">Info</p>
                <h3 className="modal-title">
                  Volunteer -{" "}
                  <span
                    className={
                      notesTarget?.volunteer?.role === "Admin"
                        ? "volunteer-name-admin"
                        : notesTarget?.volunteer?.role === "Lead"
                          ? "volunteer-name-lead"
                          : "volunteer-name-regular"
                    }
                  >
                    {notesTarget?.volunteer?.preferred_name ||
                      notesTarget?.volunteer?.full_name ||
                      "Volunteer"}
                  </span>
                </h3>
                {isAdminAccount && notesTarget?.volunteer?.phone ? (
                  <a
                    className="volunteer-contact-inline"
                    href={`tel:${normalizePhoneLink(notesTarget.volunteer.phone)}`}
                  >
                    {notesTarget.volunteer.phone}
                  </a>
                ) : null}
              </div>
              <button
                className="appointment-note-icon-button"
                type="button"
                onClick={() => {
                  setShowAssignmentNotes(false);
                  setNotesTarget(null);
                  setNotesDraft("");
                  setNotesMessage("");
                }}
                aria-label="Close"
                title="Close"
              >
                <X size={20} strokeWidth={2.25} aria-hidden="true" />
              </button>
            </div>
            <div className="modal-body">
              {notesTarget?.volunteer?.id ? (
                <button
                  className="account-button"
                  type="button"
                  onClick={() => void handleShadowShiftToggle()}
                  disabled={notesSaving}
                >
                  {parseOtherAssignmentNote(notesTarget.notes).isShadowShift
                    ? "Remove Shadow Shift"
                    : "Make Shadow Shift"}
                </button>
              ) : null}
              <label className="form-field">
                <span className="form-label">Shift note</span>
                <textarea
                  className="form-input form-textarea"
                  value={notesDraft}
                  onChange={(event) => setNotesDraft(event.target.value)}
                  rows={4}
                />
              </label>
              {notesMessage ? <div className="error-banner">{notesMessage}</div> : null}
              <div className="modal-actions">
                <button
                  className="account-button volunteer-note-icon-action"
                  type="button"
                  onClick={handleAssignmentNotesSave}
                  disabled={notesSaving}
                  aria-label={notesSaving ? "Saving note" : "Save note"}
                  title={notesSaving ? "Saving note" : "Save note"}
                >
                  <Check size={20} strokeWidth={2.25} aria-hidden="true" />
                </button>
                <button
                  className="volunteer-note-icon-action volunteer-note-trash-action"
                  type="button"
                  onClick={() => {
                    if (!notesTarget) return;
                    setShowAssignmentNotes(false);
                    openRemovePrompt(notesTarget);
                  }}
                  aria-label="Remove volunteer"
                  title="Remove volunteer"
                >
                  <Trash2 size={20} strokeWidth={2} aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {showVolunteers ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={handleModalBackdropClick}>
          <div className="modal-panel account-panel">
            <div className="modal-header">
              <div>
                <p className="modal-eyebrow">Directory</p>
                <h3 className="modal-title">All Volunteers</h3>
              </div>
              {selectedVolunteer ? (
                <button
                  className="account-button"
                  type="button"
                  onClick={() => {
                    setSelectedVolunteer(null);
                    setShowAddRecurring(false);
                  }}
                  disabled={volunteerActivitySaving}
                >
                  Back
                </button>
              ) : null}
            </div>
            <div className="modal-body">
              {selectedVolunteer ? (
                <div className="volunteer-detail">
                  <div className="volunteer-detail-header">
                    <div>
                      <p className="volunteer-name">
                        {selectedVolunteer.preferred_name ||
                          selectedVolunteer.full_name ||
                          "Volunteer"}
                      </p>
                      <p className="volunteer-meta">
                        {selectedVolunteer.pronouns ?? "—"} ·{" "}
                        {selectedVolunteer.role === "Lead"
                          ? "Lead Volunteer"
                          : selectedVolunteer.role === "Regular Volunteer"
                            ? "Regular Volunteer"
                            : "Admin"}
                      </p>
                      <p className="volunteer-meta">
                        Joined {formatDate(selectedVolunteer.joined_at)}
                      </p>
                      {selectedVolunteer.lead_started_at && selectedVolunteer.role === "Lead" ? (
                        <p className="volunteer-meta">
                          Lead since {formatDate(selectedVolunteer.lead_started_at)}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  {isAdminAccount && volunteerActivityAvailable && selectedVolunteer.role !== "Admin" ? (
                    <div className="account-section">
                      <div className="modal-row">
                        <div>
                          <p className="account-section-title">Volunteer status</p>
                          <p className="volunteer-meta">
                            {selectedVolunteer.volunteer_inactive_at ? "Inactive" : "Active"}
                          </p>
                        </div>
                        <button
                          className="account-button"
                          type="button"
                          disabled={volunteerActivitySaving}
                          onClick={() => void handleVolunteerActivityChange()}
                        >
                          {volunteerActivitySaving
                            ? "Saving..."
                            : selectedVolunteer.volunteer_inactive_at
                              ? "Reactivate"
                              : "Mark inactive"}
                        </button>
                      </div>
                      {!selectedVolunteer.volunteer_inactive_at ? (
                        <label className="form-field">
                          <span className="form-label">Reason to include in the email (optional)</span>
                          <input
                            className="form-input"
                            type="text"
                            maxLength={300}
                            value={volunteerInactivityReason}
                            onChange={(event) => setVolunteerInactivityReason(event.target.value)}
                            disabled={volunteerActivitySaving}
                          />
                        </label>
                      ) : null}
                      {volunteerActivityMessage ? (
                        <div className="error-banner" role="alert">{volunteerActivityMessage}</div>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="volunteer-recurring">
                    <p className="account-section-title">Volunteer profile</p>
                    <div className="modal-row">
                      <span className="modal-label">Full name</span>
                      <span>{selectedVolunteer.full_name ?? "—"}</span>
                    </div>
                    <div className="modal-row">
                      <span className="modal-label">Preferred name</span>
                      <span>{selectedVolunteer.preferred_name ?? "—"}</span>
                    </div>
                    <div className="modal-row">
                      <span className="modal-label">Pronouns</span>
                      <span>{selectedVolunteer.pronouns ?? "—"}</span>
                    </div>
                    <div className="modal-row">
                      <span className="modal-label">Date of birth</span>
                      <span>{formatDate(selectedVolunteer.date_of_birth)}</span>
                    </div>
                    <div className="modal-row">
                      <span className="modal-label">Phone</span>
                      {selectedVolunteer.phone ? (
                        <a
                          className="volunteer-phone-link"
                          href={`tel:${selectedVolunteer.phone}`}
                        >
                          {selectedVolunteer.phone}
                        </a>
                      ) : (
                        <span>—</span>
                      )}
                    </div>
                    {isAdminAccount ? (
                      <div className="volunteer-hours-card">
                        <div className="modal-row">
                          <span className="modal-label">Last attended shift</span>
                          <span>
                            {selectedVolunteerHoursLoading
                              ? "Loading..."
                              : selectedVolunteerHoursMessage
                                ? "Unavailable"
                                : selectedVolunteerHours?.lastAttendedShift
                                  ? `${formatDate(selectedVolunteerHours.lastAttendedShift.date)} · ${selectedVolunteerHours.lastAttendedShift.title}`
                                  : "No past shifts recorded"}
                          </span>
                        </div>
                        <div className="modal-row">
                          <span className="modal-label">Total hours</span>
                          <span>
                            {selectedVolunteerHoursLoading
                              ? "Loading..."
                              : formatVolunteerHours(selectedVolunteerHours?.totalHours)}
                          </span>
                        </div>
                        <div className="modal-row">
                          <span className="modal-label">Total shifts completed</span>
                          <span>
                            {selectedVolunteerHoursLoading
                              ? "Loading..."
                              : formatVolunteerShiftCount(selectedVolunteerHours?.totalShiftCount)}
                          </span>
                        </div>
                        <div className="modal-row">
                          <span className="modal-label">Shifts dropped</span>
                          <span>
                            {selectedVolunteerHoursLoading
                              ? "Loading..."
                              : formatVolunteerShiftCount(selectedVolunteerHours?.droppedShiftCount)}
                          </span>
                        </div>
                        {isEditingVolunteerBaselineHours ? (
                          <div className="volunteer-hours-edit">
                            <label className="form-field">
                              <span className="form-label">Total hours</span>
                              <input
                                className="form-input"
                                type="number"
                                min={selectedVolunteerHours?.automaticHours ?? 0}
                                step="0.5"
                                value={volunteerBaselineHoursDraft}
                                onChange={(event) => setVolunteerBaselineHoursDraft(event.target.value)}
                              />
                            </label>
                            <div className="volunteer-hours-actions">
                              <button
                                className="account-button account-button-small"
                                type="button"
                                onClick={handleVolunteerBaselineHoursSave}
                                disabled={volunteerBaselineHoursSaving || selectedVolunteerHoursLoading}
                              >
                                {volunteerBaselineHoursSaving ? "Saving..." : "Save"}
                              </button>
                              <button
                                className="account-button account-button-small"
                                type="button"
                                onClick={() => {
                                  setIsEditingVolunteerBaselineHours(false);
                                  setVolunteerBaselineHoursDraft(
                                    selectedVolunteerHours
                                      ? String(selectedVolunteerHours.totalHours)
                                      : "",
                                  );
                                }}
                                disabled={volunteerBaselineHoursSaving}
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="volunteer-hours-actions">
                            <button
                              className="volunteer-hours-icon-button"
                              type="button"
                              onClick={() => {
                                setVolunteerBaselineHoursDraft(
                                  selectedVolunteerHours
                                    ? String(selectedVolunteerHours.totalHours)
                                    : "0",
                                );
                                setIsEditingVolunteerBaselineHours(true);
                              }}
                              disabled={!selectedVolunteerHours || selectedVolunteerHoursLoading}
                              aria-label="Edit total hours"
                              title="Edit total hours"
                            >
                              <Pencil size={15} strokeWidth={2.3} aria-hidden="true" />
                            </button>
                          </div>
                        )}
                        {selectedVolunteerHoursMessage ? (
                          <div className="error-banner">{selectedVolunteerHoursMessage}</div>
                        ) : null}
                      </div>
                    ) : null}
                    {isAdminAccount ? (
                      <details className="account-section account-dropdown volunteer-callout-log">
                        <summary className="account-dropdown-summary">
                          <span className="account-section-title">Call-out log</span>
                          <span className="volunteer-callout-summary">
                            {selectedVolunteerCallOutLogsLoading
                              ? "Loading..."
                              : `${selectedVolunteerCallOutLogs.length} logged`}
                          </span>
                          <span className="account-dropdown-caret" aria-hidden="true">⌄</span>
                        </summary>
                        {renderCallOutLogContent(
                          selectedVolunteerCallOutLogs,
                          selectedVolunteerCallOutLogsLoading,
                          selectedVolunteerCallOutLogsMessage,
                          "No call-outs logged.",
                        )}
                      </details>
                    ) : null}
                  </div>

                  {volunteerRecurring.length > 0 || showAddRecurring || profile?.role === "Admin" ? (
                    <div className="volunteer-recurring">
                      <div className="volunteer-recurring-header">
                        <div className="recurring-title-actions">
                          <p className="account-section-title">Recurring shifts</p>
                          {isAdminAccount && !selectedVolunteer.volunteer_inactive_at ? (
                            <button
                              className="recurring-add-inline"
                              type="button"
                              onClick={() => {
                                if (showAddRecurring) {
                                  setShowAddRecurring(false);
                                  setRecurringEditId(null);
                                  setRecurringForm({ templateId: "", startsOn: "", endsOn: "", repeatEveryWeeks: "1" });
                                  setRecurringDays([]);
                                  return;
                                }
                                setShowAddRecurring(true);
                              }}
                              aria-label={showAddRecurring ? "Cancel recurring shift" : "Add recurring shifts"}
                              title={showAddRecurring ? "Cancel recurring shift" : "Add recurring shifts"}
                            >
                              {showAddRecurring ? (
                                <X size={14} strokeWidth={2.5} aria-hidden="true" />
                              ) : (
                                <Plus size={14} strokeWidth={2.6} aria-hidden="true" />
                              )}
                            </button>
                          ) : null}
                        </div>
                      </div>
                      {recurringLoading ? (
                        <div className="loading-banner">Loading recurring shifts...</div>
                      ) : null}
                      {recurringMessage ? (
                        <div className="error-banner">{recurringMessage}</div>
                      ) : null}
                      {volunteerRecurring.length > 0 ? (
                        <div className="recurring-list">
                          {volunteerRecurring.map((recurring) => {
                            const templateMeta = templateMap[recurring.template_id];
                            const templateInstance = instanceShifts.find(
                              (shift) => shift.templateId === recurring.template_id,
                            );
                            const timeRange = templateMeta
                              ? formatCompactTemplateTimeRange(
                                  resolveTemplateStartTime(templateMeta),
                                  resolveTemplateEndTime(templateMeta),
                                )
                              : templateInstance
                                ? formatTimeRangeFromInstance(
                                    templateInstance.start,
                                    templateInstance.end,
                                  )
                                : "—";
                            const dayList = formatByDayLongList(
                              recurring.byday,
                              getRecurringIntervalWeeks(recurring),
                            );
                            return (
                              <div key={recurring.id} className="recurring-card">
                                <div className="recurring-copy">
                                  <p className="recurring-title">
                                    {(recurring.template?.title ?? "Shift") + ": " + timeRange}
                                  </p>
                                  <p className="recurring-meta">{dayList}</p>
                                </div>
                                <div className="recurring-actions">
                                  {profile?.role === "Admin" ? (
                                    <>
                                      <button
                                        className="recurring-icon-button recurring-edit"
                                        type="button"
                                        onClick={() => handleRecurringEdit(recurring)}
                                        disabled={recurringDeleteId === recurring.id || Boolean(selectedVolunteer.volunteer_inactive_at)}
                                        aria-label="Edit recurring shift"
                                        title="Edit recurring shift"
                                      >
                                        <Pencil size={16} strokeWidth={2.25} aria-hidden="true" />
                                      </button>
                                      <button
                                        className="recurring-icon-button recurring-delete"
                                        type="button"
                                        onClick={() => handleRecurringDelete(recurring.id)}
                                        disabled={recurringDeleteId === recurring.id}
                                        aria-label="Delete recurring shift"
                                        title="Delete recurring shift"
                                      >
                                        {recurringDeleteId === recurring.id
                                          ? "..."
                                          : <Trash2 size={16} strokeWidth={2.25} aria-hidden="true" />}
                                      </button>
                                    </>
                                  ) : null}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {showAddRecurring && profile?.role === "Admin" ? (
                    <div className="volunteer-recurring-form">
                      <p className="account-section-title">
                        {recurringEditId ? "Edit recurring shift" : "Add recurring shift"}
                      </p>
                      <label className="form-field">
                        <span className="form-label">Shift template</span>
                        <select
                          className="form-input"
                          value={recurringForm.templateId}
                          onChange={(event) =>
                            setRecurringForm((prev) => ({
                              ...prev,
                              templateId: event.target.value,
                            }))
                          }
                        >
                          <option value="">Select a template</option>
                          {templates.map((template) => (
                            <option key={template.id} value={template.id}>
                              {template.title}
                            </option>
                          ))}
                        </select>
                      </label>
                      <div className="repeat-days">
                        {[
                          ["SU", "Sun"],
                          ["MO", "Mon"],
                          ["TU", "Tue"],
                          ["WE", "Wed"],
                          ["TH", "Thu"],
                          ["FR", "Fri"],
                          ["SA", "Sat"],
                        ].map(([code, label]) => (
                          <label key={code} className="repeat-day">
                            <input
                              type="checkbox"
                              checked={recurringDays.includes(code)}
                              onChange={() => {
                                setRecurringDays((prev) =>
                                  prev.includes(code)
                                    ? prev.filter((day) => day !== code)
                                    : [...prev, code],
                                );
                              }}
                            />
                            <span>{label}</span>
                          </label>
                        ))}
                      </div>
                      <label className="form-field">
                        <span className="form-label">Repeat cadence</span>
                        <select
                          className="form-input"
                          value={recurringForm.repeatEveryWeeks}
                          onChange={(event) =>
                            setRecurringForm((prev) => ({
                              ...prev,
                              repeatEveryWeeks: event.target.value === "2" ? "2" : "1",
                            }))
                          }
                        >
                          <option value="1">Every week</option>
                          <option value="2">Every other week</option>
                        </select>
                      </label>
                      <div className="form-grid form-grid-compact">
                        <label className="form-field">
                          <span className="form-label">Start date</span>
                          <input
                            className="form-input"
                            type="date"
                            value={recurringForm.startsOn}
                            onChange={(event) =>
                              setRecurringForm((prev) => ({
                                ...prev,
                                startsOn: event.target.value,
                              }))
                            }
                          />
                        </label>
                        <label className="form-field">
                          <span className="form-label">End date (optional)</span>
                          <input
                            className="form-input"
                            type="date"
                            value={recurringForm.endsOn}
                            onChange={(event) =>
                              setRecurringForm((prev) => ({
                                ...prev,
                                endsOn: event.target.value,
                              }))
                            }
                          />
                        </label>
                      </div>
                      {recurringMessage ? (
                        <div className="error-banner">{recurringMessage}</div>
                      ) : null}
                      <div className="modal-actions recurring-form-actions">
                        <button
                          className="nav-button"
                          type="button"
                          aria-label="Cancel recurring shift"
                          onClick={() => {
                            setShowAddRecurring(false);
                            setRecurringEditId(null);
                            setRecurringForm({ templateId: "", startsOn: "", endsOn: "", repeatEveryWeeks: "1" });
                            setRecurringDays([]);
                          }}
                          disabled={recurringSaving}
                        >
                          <X size={18} strokeWidth={2.4} aria-hidden="true" />
                          <span>Cancel</span>
                        </button>
                        <button
                          className="account-button recurring-save-button"
                          type="button"
                          onClick={handleRecurringSave}
                          disabled={recurringSaving}
                          aria-label={
                            recurringSaving
                              ? "Saving recurring shift"
                              : recurringEditId
                                ? "Save recurring shift changes"
                                : "Save recurring shift"
                          }
                        >
                          <Check size={20} strokeWidth={2.8} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ) : null}
                  {canManageVolunteerLeadStatus && selectedVolunteer.role !== "Admin" ? (
                    <div className="volunteer-lead-status-card">
                      <div>
                        <p className="volunteer-lead-status-title">Lead status</p>
                        <p className="volunteer-lead-status-meta">
                          {selectedVolunteer.role === "Lead"
                            ? `Lead since ${formatDate(selectedVolunteer.lead_started_at)}`
                            : "Regular Volunteer"}
                        </p>
                      </div>
                      <button
                        className="volunteer-lead-status-button"
                        type="button"
                        onClick={() =>
                          void handleVolunteerLeadStatusChange(
                            selectedVolunteer.role === "Lead" ? "Regular Volunteer" : "Lead",
                          )
                        }
                        disabled={volunteerLeadStatusSaving}
                      >
                        {volunteerLeadStatusSaving
                          ? "Saving..."
                          : selectedVolunteer.role === "Lead"
                            ? "Remove lead"
                            : "Make lead"}
                      </button>
                      {volunteerLeadStatusMessage ? (
                        <div className="error-banner volunteer-lead-status-message">
                          {volunteerLeadStatusMessage}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {volunteersLoading ? (
                <div className="loading-banner">Loading volunteers...</div>
              ) : null}
              {volunteersMessage ? (
                <div className="error-banner">{volunteersMessage}</div>
              ) : null}
              {!selectedVolunteer ? (
                <>
                  {canReviewAccessRequests && volunteerRoleFilter !== "Inactive" ? (
                    <VolunteerSignupRequests onReviewed={fetchPendingAccessRequestCount} />
                  ) : null}
                  <div className="volunteer-role-filters" role="tablist" aria-label="Volunteer filters">
                    <button
                      className={`volunteer-role-filter ${
                        volunteerRoleFilter === "All" ? "active" : ""
                      }`}
                      type="button"
                      role="tab"
                      aria-selected={volunteerRoleFilter === "All"}
                      onClick={() => setVolunteerRoleFilter("All")}
                    >
                      All
                    </button>
                    <button
                      className={`volunteer-role-filter ${
                        volunteerRoleFilter === "Admin" ? "active role-admin" : ""
                      }`}
                      type="button"
                      role="tab"
                      aria-selected={volunteerRoleFilter === "Admin"}
                      onClick={() => setVolunteerRoleFilter("Admin")}
                    >
                      Admin
                    </button>
                    <button
                      className={`volunteer-role-filter ${
                        volunteerRoleFilter === "Lead" ? "active role-lead" : ""
                      }`}
                      type="button"
                      role="tab"
                      aria-selected={volunteerRoleFilter === "Lead"}
                      onClick={() => setVolunteerRoleFilter("Lead")}
                    >
                      Lead
                    </button>
                    <button
                      className={`volunteer-role-filter ${
                        volunteerRoleFilter === "Regular Volunteer" ? "active role-regular" : ""
                      }`}
                      type="button"
                      role="tab"
                      aria-selected={volunteerRoleFilter === "Regular Volunteer"}
                      onClick={() => setVolunteerRoleFilter("Regular Volunteer")}
                    >
                      Regular
                    </button>
                    {isAdminAccount ? (
                      <button
                        className={`volunteer-role-filter role-inactive ${volunteerRoleFilter === "Inactive" ? "active" : ""}`}
                        type="button"
                        role="tab"
                        aria-selected={volunteerRoleFilter === "Inactive"}
                        onClick={() => setVolunteerRoleFilter("Inactive")}
                      >
                        Inactive
                      </button>
                    ) : null}
                  </div>
                  <label className="form-field">
                    <span className="form-label">Search volunteers</span>
                    <input
                      className="form-input"
                      type="text"
                      placeholder="Type a name"
                      value={volunteerSearchInput}
                      onChange={(event) => setVolunteerSearchInput(event.target.value)}
                    />
                  </label>
                </>
              ) : null}
              {filteredSortedVolunteers.length === 0 && !volunteersLoading && !volunteersMessage && !selectedVolunteer ? (
                <div className="empty-banner">
                  {volunteerRoleFilter === "Inactive"
                    ? volunteerActivityAvailable
                      ? "No inactive volunteers found."
                      : "Inactive Volunteers is unavailable on the connected database."
                    : "No volunteers found."}
                  {volunteerRoleFilter === "Inactive" && !volunteerActivityAvailable ? (
                    <button className="account-button" type="button" onClick={() => void fetchVolunteers()}>
                      Retry
                    </button>
                  ) : null}
                </div>
              ) : null}
              {filteredSortedVolunteers.length > 0 && !selectedVolunteer ? (
                <div className="volunteers-list">
                  {filteredSortedVolunteers.map((volunteer) => {
                    const name =
                      volunteer.preferred_name || volunteer.full_name || "Volunteer";
                    const roleLabel =
                      volunteer.role === "Lead"
                        ? "Lead Volunteer"
                        : volunteer.role === "Regular Volunteer"
                          ? "Regular Volunteer"
                          : "Admin";
                    const nameClass =
                      volunteer.role === "Admin"
                        ? "volunteer-name volunteer-name-admin"
                        : volunteer.role === "Lead"
                          ? "volunteer-name volunteer-name-lead"
                          : "volunteer-name volunteer-name-regular";
                    return (
                      <button
                        key={volunteer.id}
                        className="volunteer-row"
                        type="button"
                        onClick={() => {
                          setSelectedVolunteer(volunteer);
                          setVolunteerActivityMessage("");
                          setVolunteerInactivityReason("");
                          setShowAddRecurring(false);
                          setRecurringForm({ templateId: "", startsOn: "", endsOn: "", repeatEveryWeeks: "1" });
                          setRecurringDays([]);
                        }}
                      >
                        <div className="volunteer-main">
                          <div className="volunteer-name-row">
                            <p className={nameClass}>{name}</p>
                          </div>
                          <p className="volunteer-meta">{roleLabel}</p>
                          {canSeeVolunteerRecurringFlag && volunteerRecurringStatusById[volunteer.id] ? (
                            <p className="volunteer-meta volunteer-recurring-flag">Has Weekly Shifts</p>
                          ) : null}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {showProfile ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={handleModalBackdropClick}>
          <div className="modal-panel account-panel">
            <div className="modal-header">
              <div>
                <p className="modal-eyebrow">Account</p>
                <h3 className="modal-title">
                  Welcome,{" "}
                  <span
                    className={
                      displayProfile?.role === "Admin"
                        ? "volunteer-name-admin"
                        : displayProfile?.role === "Lead"
                          ? "volunteer-name-lead"
                          : displayProfile?.role === "Regular Volunteer"
                            ? "volunteer-name-regular"
                            : "volunteer-name-other"
                    }
                  >
                    {displayProfile?.preferred_name || displayProfile?.full_name || "Volunteer"}
                  </span>
                </h3>
              </div>
              <button className="modal-close" type="button" onClick={() => setShowProfile(false)}>
                <X size={22} strokeWidth={2.4} aria-hidden="true" />
              </button>
            </div>
            <div className="modal-body account-body">
              <div className="account-section">
                <div className="account-section-header">
                  <p className="account-section-title">Account Info</p>
                </div>
                <div className="modal-row">
                  <span className="modal-label">Name</span>
                  <span
                    className={
                      displayProfile?.role === "Admin"
                        ? "volunteer-name-admin"
                        : displayProfile?.role === "Lead"
                          ? "volunteer-name-lead"
                          : displayProfile?.role === "Regular Volunteer"
                            ? "volunteer-name-regular"
                            : "volunteer-name-other"
                    }
                  >
                    {displayProfile?.preferred_name || displayProfile?.full_name || "—"}
                  </span>
                </div>
                <div className="modal-row">
                  <span className="modal-label">Email</span>
                  <span>{session.user.email ?? "—"}</span>
                </div>
                <div className="modal-row">
                  <span className="modal-label">Phone Number</span>
                  <span>{displayProfile?.phone ?? "—"}</span>
                </div>
                <div className="modal-row">
                  <span className="modal-label">Joined Date</span>
                  <span>{formatDate(displayProfile?.joined_at)}</span>
                </div>
              </div>

              <details className="account-section account-dropdown">
                <summary className="account-dropdown-summary">
                  <span className="account-section-title">Notifications</span>
                  <span className="account-dropdown-caret" aria-hidden="true">⌄</span>
                </summary>
                <div className="account-dropdown-body">
                  <p className="modal-text">
                    Enable notifications to get push alerts when this app is installed on your
                    phone. On iPhone: open in Safari, tap Share, Add to Home Screen, then open
                    the app from the icon to enable notifications.
                  </p>
                  <div className="modal-row">
                    <span className="modal-label">Status</span>
                    <span>{notificationStatusLabel}</span>
                  </div>
                  <div className="modal-row notification-toggle-row">
                    <span className="modal-label">Push notifications</span>
                    <label className="notification-switch">
                      <input
                        className="notification-switch-input"
                        type="checkbox"
                        checked={notificationsEnabled}
                        onChange={(event) => {
                          void handleNotificationToggle(event.currentTarget.checked);
                        }}
                        disabled={notificationLoading}
                        aria-label="Toggle push notifications"
                      />
                      <span
                        className={`notification-switch-track ${notificationsEnabled ? "is-on" : "is-off"}`}
                        aria-hidden="true"
                      >
                        <span className="notification-switch-thumb" />
                      </span>
                    </label>
                  </div>
                  {notificationMessage ? (
                    <div className="error-banner">{notificationMessage}</div>
                  ) : null}
                </div>
              </details>

              <details className="account-section account-dropdown">
                <summary className="account-dropdown-summary">
                  <span className="account-section-title">Profile Details</span>
                  <span className="account-dropdown-caret" aria-hidden="true">⌄</span>
                </summary>
                <div className="account-dropdown-body">
                  {profileSaveMessage ? (
                    <div className="error-banner">{profileSaveMessage}</div>
                  ) : null}
                  <div className="modal-row">
                    <span className="modal-label">Role</span>
                    <span>
                      {profile?.role === "Lead"
                        ? "Lead Volunteer"
                        : profile?.role === "Regular Volunteer"
                          ? "Regular Volunteer"
                          : profile?.role === "Admin"
                            ? "Admin"
                            : "—"}
                    </span>
                  </div>
                  <div className="modal-row">
                    <span className="modal-label">Full name</span>
                    {isEditingProfile ? (
                      <input
                        className="form-input"
                        type="text"
                        value={profileForm.full_name}
                        onChange={(event) =>
                          setProfileForm((prev) => ({
                            ...prev,
                            full_name: event.target.value,
                          }))
                        }
                      />
                    ) : (
                      <span>{displayProfile?.full_name ?? "—"}</span>
                    )}
                  </div>
                  <div className="modal-row">
                    <span className="modal-label">Preferred name</span>
                    <span>{displayProfile?.preferred_name ?? "—"}</span>
                  </div>
                  <div className="modal-row">
                    <span className="modal-label">Pronouns</span>
                    {isEditingProfile ? (
                      <input
                        className="form-input"
                        type="text"
                        value={profileForm.pronouns}
                        onChange={(event) =>
                          setProfileForm((prev) => ({
                            ...prev,
                            pronouns: event.target.value,
                          }))
                        }
                      />
                    ) : (
                      <span>{displayProfile?.pronouns ?? "—"}</span>
                    )}
                  </div>
                  <div className="modal-row">
                    <span className="modal-label">Date of birth</span>
                    <span>{formatDate(profile?.date_of_birth)}</span>
                  </div>
                  <div className="modal-row">
                    <span className="modal-label">Phone</span>
                    {isEditingProfile ? (
                      <input
                        className="form-input"
                        type="tel"
                        value={profileForm.phone}
                        onChange={(event) =>
                          setProfileForm((prev) => ({
                            ...prev,
                            phone: formatPhone(event.target.value),
                          }))
                        }
                      />
                    ) : (
                      <span>{displayProfile?.phone ?? "—"}</span>
                    )}
                  </div>
                  <div className="modal-row">
                    <span className="modal-label">Joined</span>
                    {isEditingProfile ? (
                      <input
                        className="form-input"
                        type="date"
                        value={profileForm.joined_at}
                        onChange={(event) =>
                          setProfileForm((prev) => ({
                            ...prev,
                            joined_at: event.target.value,
                          }))
                        }
                      />
                    ) : (
                      <span>{formatDate(displayProfile?.joined_at)}</span>
                    )}
                  </div>
                  <div className="modal-row">
                    <span className="modal-label">Total hours</span>
                    <span>
                      {myHoursLoading ? "Loading..." : formatVolunteerHours(myHoursSummary?.totalHours)}
                    </span>
                  </div>
                  <div className="modal-row">
                    <span className="modal-label">Total shifts completed</span>
                    <span>{myHoursLoading ? "Loading..." : formatVolunteerShiftCount(myHoursSummary?.totalShiftCount)}</span>
                  </div>
                  {myHoursMessage ? (
                    <div className="error-banner">{myHoursMessage}</div>
                  ) : null}
                  <div className="account-dropdown-footer">
                    {isEditingProfile ? (
                      <>
                        <button
                          className="account-button account-button-small"
                          type="button"
                          onClick={handleProfileSave}
                          disabled={profileSaveLoading}
                        >
                          {profileSaveLoading ? "Saving..." : "Save"}
                        </button>
                        <button
                          className="account-button account-button-small"
                          type="button"
                          onClick={() => setIsEditingProfile(false)}
                          disabled={profileSaveLoading}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        className="account-button account-button-small"
                        type="button"
                        onClick={() => setIsEditingProfile(true)}
                      >
                        Edit profile
                      </button>
                    )}
                  </div>
                </div>
              </details>
              <details className="account-section account-dropdown volunteer-callout-log">
                <summary className="account-dropdown-summary">
                  <span className="account-section-title">My call-out log</span>
                  <span className="volunteer-callout-summary">
                    {myCallOutLogsLoading ? "Loading..." : `${myCallOutLogs.length} logged`}
                  </span>
                  <span className="account-dropdown-caret" aria-hidden="true">⌄</span>
                </summary>
                {renderCallOutLogContent(
                  myCallOutLogs,
                  myCallOutLogsLoading,
                  myCallOutLogsMessage,
                  "No call-outs logged.",
                )}
              </details>
              <div className="account-section">
                <div className="account-section-header">
                  <p className="account-section-title">Support</p>
                </div>
                <button className="account-button account-link-button" type="button" onClick={handleReportIssueClick}>
                  Report bug/issues
                </button>
              </div>
              <div className="account-footer-actions">
                <button className="account-button account-button-small account-logout-button" type="button" onClick={handleSignOut}>
                  Log Out
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
