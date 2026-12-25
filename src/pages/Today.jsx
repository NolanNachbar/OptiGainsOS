/**
 * Today: one logbook page.
 *   1. Four macro numbers, then readiness with the inputs behind it.
 *   2. The session: prescribed lifts, loads, and the muscle map. Start stays
 *      the one filled action. A live workout replaces it with Continue.
 *   3. Weight and training state as two lines. Weigh-in, to-dos, and
 *      unfinished sessions only when they have something to do.
 * Carb timing lives on Fuel, next to the lift clock. The daily brief is gone.
 */
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase, db } from "@/api/supabaseClient";
import { useAuth } from "@/contexts/AuthContext";
import { nowInTz } from "@/utils/dateUtils";
import { useProfile, useAllFoodEntries, useBodyWeightEntries } from "@/hooks/useUserQueries";
import { calculateEWMA } from "@/utils/coachingUtils";
import { eatenOnly } from "@/utils/nutritionUtils";
import { useNowDay } from "@/hooks/useNowDay";
import { useActiveWorkoutSession } from "@/hooks/useActiveWorkoutSession";
import { useStaleWorkoutSessions } from "@/hooks/useStaleWorkoutSessions";
import { useWorkoutSession } from "@/hooks/useWorkoutSession";
import { invalidateWorkoutLogs } from "@/lib/queryKeys";
import { useDailyTargets } from "@/hooks/useDailyTargets";
import { useTodayPrescription, useAthleteState } from "@/hooks/useEngineQueries";
import { useEnrollments } from "@/hooks/useProgramQueries";
import { useTodayBodyWeight, useLogWeight } from "@/hooks/useWeighIn";
import { BOUNDS } from "@/components/dashboard/WeighInPrompt";
import ProgramCompleteCard from "@/components/dashboard/ProgramCompleteCard";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/system/variants";
import { getTodayProgramWorkout, getProgramSchedule } from "@/utils/programSchedule";
import { getRecoveryHeatmapData } from "@/utils/muscleVolumeUtils";
import { getWeekStart } from "@/utils/dateUtils";
import PrescribedSessionCard from "@/components/dashboard/PrescribedSessionCard";
import TodayActions from "@/components/dashboard/TodayActions";
import { SegmentedControl, Module } from "@/components/ui/system";
import { PageHeader, PageContainer, StickyActionBar } from "@/components/ui";
import { AlertTriangle, Check } from "lucide-react";
import { format, parseISO, addDays } from "date-fns";

const fmt = (n, d = 0) => (n == null || Number.isNaN(Number(n)) ? "--" : Number(n).toFixed(d));
// Full thousands-separated integer — used for the kcal ring's TARGET caption so
// it reads non-lossy ("/2,800 · 7d"), distinct from the compact in-ring average
// value (which abbreviates to "2.8k" to fit the 50px ring).
const withThousands = (n) =>
  n == null || Number.isNaN(Number(n)) ? "--" : Math.round(Number(n)).toLocaleString("en-US");
// Compact inline weigh-in. The trend line already shows the smoothed weight,
// so this row only asks for today's reading. The full sheet still gates
// session start inside PrescribedSessionCard.
function WeighInRow({ today, weightUnit }) {
  const { todayWeight, isLoading, isFetching } = useTodayBodyWeight(today);
  const logWeight = useLogWeight();
  const [typed, setTyped] = useState("");
  // A message, not a bare boolean — WeighInPrompt's own sheet distinguishes
  // "out of bounds" from "the save failed" with real copy, and this compact
  // row shouldn't regress to a silent red underline for either failure.
  const [error, setError] = useState(null);

  // Don't flash the ask for one frame before we know today is already logged.
  if (isLoading || isFetching) return null;

  const already = todayWeight?.weight != null;

  const submit = (e) => {
    e?.preventDefault?.();
    const raw = String(typed).trim().replace(/,/g, ".");
    const parsed = Number.parseFloat(raw);
    const [min, max] = BOUNDS[weightUnit] || BOUNDS.lbs;
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setError("Enter your weight");
      return;
    }
    if (parsed < min || parsed > max) {
      setError(`That reads as ${parsed} ${weightUnit}. Expected ${min}-${max}.`);
      return;
    }
    setError(null);
    logWeight.mutate(
      { weight: parsed, date: today },
      {
        onSuccess: () => { toast.success(`Logged ${parsed} ${weightUnit}`); setTyped(""); },
        // The typed value stays in the field on failure, same as WeighInPrompt
        // — a network blip shouldn't cost him the reading he just typed.
        onError: () => setError("Didn't save. Tap Log to retry."),
      }
    );
  };

  return (
    <div className="mt-2">
      {already ? (
        <div className="flex items-center justify-between gap-3">
          <span className="t-body font-semibold text-muted-2">Logged today</span>
          <Check className="w-4 h-4 text-leaf shrink-0" />
        </div>
      ) : (
        <form onSubmit={submit}>
          <div className="flex items-center gap-3">
            <span className="t-body text-muted-2 shrink-0">Log today's weight</span>
            <input
              type="text"
              inputMode="decimal"
              enterKeyHint="done"
              autoComplete="off"
              placeholder={weightUnit}
              value={typed}
              onChange={(e) => {
                setTyped(e.target.value.replace(/[^\d.,]/g, "").slice(0, 6));
                if (error) setError(null);
              }}
              onFocus={(e) => e.target.select()}
              aria-label={`Bodyweight in ${weightUnit}`}
              aria-invalid={!!error}
              className={`min-w-0 flex-1 min-h-[44px] bg-transparent border-b t-body font-semibold tabular-nums text-ink outline-none px-1 ${error ? "border-warn" : "border-charcoal-border"}`}
            />
            <Button
              type="submit"
              variant="outline"
              disabled={logWeight.isPending || !typed.trim()}
              className="shrink-0 px-4 min-h-[44px]"
            >
              {logWeight.isPending ? "…" : "Log"}
            </Button>
          </div>
          {error && <p className="t-meta font-semibold text-warn mt-1">{error}</p>}
        </form>
      )}
    </div>
  );
}

export default function Today() {
  const { user } = useAuth();
  const { profile } = useProfile();
  // Re-derives on visibilitychange/focus/a 60s interval so a tab left open (or
  // an iOS home-screen app backgrounded) across local midnight doesn't keep
  // reading yesterday's date with no on-screen indication (today-r1-05).
  const today = useNowDay(profile?.timezone);

  // Morning check-in surfaces (weigh-in) and the muscle-load disclosure — kept
  // local so the home stays the daily-ritual home without depending on the
  // global FAB. (The Stream Note tile was retired — the mobile-strip Stream Note
  // utility is the single canonical entry, so the freed thumb slot now hosts the
  // subjective readiness check-in. Weigh-in is launched from the global FAB fan,
  // so Today no longer carries its own weigh-in tile or modal — dashboard-5.)
  // Subjective readiness check-in (ported from Dashboard) — collapsed to a
  // one-line prompt by default so the teal session CTA stays the single teal
  // primary in the first viewport; the form's "Check In" only materializes once
  // the athlete opens it.
  const { todayWeight: todayWeightRow, isLoading: weighLoading, isFetching: weighFetching } = useTodayBodyWeight(today);
  // Stays open once we see today has no weigh-in, so the "Logged today"
  // confirmation remains after the save.
  const [needsWeighIn, setNeedsWeighIn] = useState(false);
  const [nutritionView, setNutritionViewState] = useState(() => {
    try { return localStorage.getItem("fuelNutritionView") === "consumed" ? "consumed" : "remaining"; }
    catch { return "remaining"; }
  });
  const setNutritionView = (v) => {
    setNutritionViewState(v);
    try { localStorage.setItem("fuelNutritionView", v); } catch { /* private mode */ }
  };
  if (!needsWeighIn && !weighLoading && !weighFetching && todayWeightRow?.weight == null) setNeedsWeighIn(true);

  const { prescription, isLoading: prescriptionLoading, isError: prescriptionError } = useTodayPrescription(today);
  const { state, isLoading: stateLoading, isError: stateError } = useAthleteState(today);

  const { allFoodEntries } = useAllFoodEntries();

  // Today's scheduled program workout (if the athlete is enrolled in a program
  // and the schedule lands a workout on today). When present, the session CTA
  // routes to the program logger so the day completes the program and drives
  // progression instead of being logged as an ad-hoc quick workout.
  const { enrollments, isLoading: enrollmentsLoading, isError: enrollmentsError } = useEnrollments();
  const activeEnrollment = useMemo(
    // Deterministic if two are ever active: the most recently started wins.
    () => [...enrollments]
      .filter((e) => e.status === "active")
      .sort((a, b) =>
        String(b.started_at || "").localeCompare(String(a.started_at || ""))
        || String(b.created_at || "").localeCompare(String(a.created_at || "")))[0] || null,
    [enrollments]
  );
  const todayProgramWorkout = useMemo(() => {
    // Only an ACTIVE enrollment surfaces a program CTA here. A paused program
    // must not be routed to the program logger, since logging it would silently
    // flip it back to active.
    const active = activeEnrollment;
    if (!active) return null;
    const entry = getTodayProgramWorkout(active, active.program?.workouts, profile?.timezone);
    return entry
      // `exercises` rides along so the prescription card can render the APPROVED
      // movement list rather than a second, independently-selected one. Today and
      // the Train tab then read the same source for "which lifts" (program_workouts);
      // the engine still owns sets/reps/RIR/load on top of it.
      // name rides along too -- PrescribedSessionCard's no-prescription branch
      // falls back to "Workout" when it's missing, which is wrong whenever the
      // day's program workout actually has a title.
      ? { programWorkoutId: entry.programWorkoutId, enrollmentId: entry.enrollmentId,
          name: entry.title, exercises: entry.exercises || [], scheduledDate: entry.scheduledDate }
      : null;
  }, [activeEnrollment, profile?.timezone]);

  // Weekly training progress rings — "only if a target exists". The target is
  // NOT program.days_per_week (that's the program's persisted cycle length —
  // see ProgramBuilder.jsx/ProgramCard.jsx/programSchedule.js, none of which
  // read it alone as a weekly workout count). Instead it's the number of the
  // active enrollment's SCHEDULED program workouts (training days with real
  // exercises/cardio, not rest days) that fall in the current calendar week,
  // built from the same getProgramSchedule() helper WeeklySchedule.jsx uses.
  const scheduleEntries = useMemo(() => {
    if (!activeEnrollment?.program?.workouts) return [];
    return getProgramSchedule(activeEnrollment, activeEnrollment.program.workouts, profile?.timezone);
  }, [activeEnrollment, profile?.timezone]);

  const weekStartStr = useMemo(
    () => format(getWeekStart(profile?.timezone), "yyyy-MM-dd"),
    [profile?.timezone]
  );
  const weekEndStr = useMemo(
    () => format(addDays(getWeekStart(profile?.timezone), 6), "yyyy-MM-dd"),
    [profile?.timezone]
  );

  const weeklyTarget = useMemo(() => {
    if (!activeEnrollment) return null;
    return scheduleEntries.filter((e) => e.date >= weekStartStr && e.date <= weekEndStr
      && ((e.exercises?.length > 0) || (e.cardio_sessions?.length > 0))).length;
  }, [scheduleEntries, activeEnrollment, weekStartStr, weekEndStr]);

  // Subjective readiness check-in for today (ported from Dashboard). When a
  // COMPLETED row exists (energy logged), MorningCheckin renders its read-only
  // summary; otherwise the collapsed one-line prompt is offered. A partial row
  // with no energy must NOT force the full editable form open on load — that is
  // what buried the prescribed session under the expanded check-in.
  const { data: todayCheckIn } = useQuery({
    queryKey: ["dailyReadiness", today, user?.id],
    queryFn: async () => {
      const rows = await db.entities.DailyReadiness.filter({ created_by: user.id, checkin_date: today });
      return rows[0] || null;
    },
    enabled: !!user,
  });

  // Recent logs → muscle fatigue heatmap (same source the old dashboard used).
  // enrollment_id rides along so the weekly-rings completed-count below can
  // filter to sessions actually tied to the active enrollment, not just any
  // logged strength day (an ad hoc/quick workout must not advance a
  // program-specific weekly target it was never part of).
  const { data: recentLogs = [], isLoading: recentLogsLoading, isError: heatmapError } = useQuery({
    queryKey: ["todayHeatmapLogs_v3", user?.id],
    queryFn: async () => {
      const since = new Date(); since.setDate(since.getDate() - 10);
      const { data, error } = await supabase
        .from("workout_logs")
        .select("log_date, exercises, enrollment_id")
        .eq("created_by", user.id)
        .gte("log_date", since.toISOString().slice(0, 10))
        .order("log_date", { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!user,
    staleTime: 5 * 60 * 1000,
  });

  const fatigueData = useMemo(() => getRecoveryHeatmapData(recentLogs), [recentLogs]);

  // Completed = distinct days this week with a logged workout tied to the
  // active enrollment (enrollment_id on workout_logs), not any logged day.
  const weeklyCompleted = useMemo(() => {
    if (!activeEnrollment || !weeklyTarget) return 0;
    const days = new Set(
      recentLogs
        .filter((l) => l.enrollment_id === activeEnrollment.id
          && l.log_date >= weekStartStr && l.log_date <= today
          && Array.isArray(l.exercises) && l.exercises.length > 0)
        .map((l) => l.log_date)
    );
    return days.size;
  }, [recentLogs, weeklyTarget, activeEnrollment, weekStartStr, today]);

  // Loading/error: never show a confident "0/N" while recentLogs or
  // enrollments are still resolving, or after either failed to load — hide
  // the rings module entirely in those cases instead (see render below).
  const weeklyRingsUnknown = enrollmentsLoading || enrollmentsError || (!!activeEnrollment && (recentLogsLoading || heatmapError));

  // Did the athlete already log a strength session today? Drives the
  // PrescribedSessionCard done-state instead of nagging "Begin Session".
  const loggedToday = useMemo(
    () => recentLogs.some(
      (l) => l.log_date === today && Array.isArray(l.exercises) && l.exercises.length > 0
    ),
    [recentLogs, today]
  );

  const recovery = useMemo(() => state?.recovery || {}, [state?.recovery]);
  const fatigue = state?.fatigue || {};
  const nutrition = state?.nutrition || {};
  const vdot = state?.vdot_zones || {};
  const score = recovery?.score ?? null;
  // useAthleteState falls back to the latest row on/before today, so the score
  // can be days old. A stale reading keeps its number but drops the teal, says
  // its date, and stops speaking about "today".
  const readinessDate = state?.date ?? null;
  const readinessStale = score != null && readinessDate != null && readinessDate !== today;
  const readinessAsOf = readinessStale ? format(parseISO(readinessDate), "MMM d") : null;

  const intensity = prescription?.mpc_intensity != null ? Number(prescription.mpc_intensity) : null;

  // Any in-progress workout session — surfaced as a banner so it can't be lost.
  // Shares its query and its URL builder with the launch redirect in App.jsx;
  // they must never disagree about where a given session lives.
  const { activeSession, path: activeSessionHref } = useActiveWorkoutSession();
  // Elapsed minutes on the live hero: a ticking clock in state, not Date.now() in render.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  // Sessions past the 24h auto-finish cutoff — neither the global sweep nor
  // the page-level mount check will ever touch these (see
  // useStaleWorkoutSessions for why), so they need an explicit Log/Discard
  // review surface instead of sitting in_progress forever unseen.
  const queryClient = useQueryClient();
  const { data: staleSessions = [] } = useStaleWorkoutSessions();
  const { autoFinishSession, restoreSession, cancelSession } = useWorkoutSession();
  const [loggingStaleId, setLoggingStaleId] = useState(null);
  const [discardTarget, setDiscardTarget] = useState(null); // session pending discard confirmation
  const [discarding, setDiscarding] = useState(false);

  const invalidateStale = () => {
    queryClient.invalidateQueries({ queryKey: ["staleWorkoutSessions", user?.id] });
    queryClient.invalidateQueries({ queryKey: ["activeWorkoutSession"] });
  };

  const handleLogStale = async (session) => {
    setLoggingStaleId(session.id);
    try {
      // Exactly the auto-finish log path (src/lib/autoFinishSession.js) —
      // writes the workout_log first, then flips status, same as the
      // silent 3h sweep does for a fresher session.
      const result = await autoFinishSession(session, profile?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone);
      if (result === "logged") {
        toast.success(`Logged "${session.name}"`);
        invalidateWorkoutLogs(queryClient);
      } else if (result === "cancelled") {
        toast.info(`"${session.name}" had no sets logged. Discarded instead.`);
      } else {
        toast.error("Could not log that session. Retry.");
      }
      invalidateStale();
    } finally {
      setLoggingStaleId(null);
    }
  };

  const handleConfirmDiscardStale = async () => {
    if (!discardTarget) return;
    setDiscarding(true);
    try {
      // Exactly the "Start Fresh" cancel path (WorkoutDetail's
      // handleDismissResume): point the session hook at this row, then
      // cancel it through the same guarded update.
      restoreSession(discardTarget.id, discardTarget.exercises);
      await cancelSession();
      toast.info(`Discarded "${discardTarget.name}"`);
      invalidateStale();
    } finally {
      setDiscarding(false);
      setDiscardTarget(null);
    }
  };

  // ── The single teal-primary selector (dashboard-6) ──────────────────────
  // Teal is THE action color, so the page must show exactly ONE teal primary.
  // Rather than carry parallel coralCta / demoteCta flags that could drift out of
  // sync, ONE selector names which surface owns the teal CTA, and every per-
  // surface flag is derived from it:
  //   "session"  → the prescribed-session card paints teal "Begin Session"
  //                (train day: a prescription exists, not REST, nothing logged,
  //                 no active session demoting it to a ghost).
  //   "checkin"  → no session teal, so the check-in's "Check In" is the one teal
  //                primary (no prescription / rest / already logged).
  // The active-session "tap to continue" banner is deliberately neutral bg-charcoal-surface border border-charcoal-border and
  // never the teal primary, so it doesn't enter this decision.
  // The session row owns the one primary whenever there is something to start:
  // a prescription, a program day, or (no engine call yet) the plain "Log a
  // workout" fallback. Rest days, an already-logged day and a live session
  // (whose continue row leads instead) demote it.
  const tealPrimary =
    prescription?.mpc_action !== "REST" &&
    !loggedToday &&
    !activeSession
      ? "session"
      : "checkin";
  // Derived per-surface flags — single source above.
  // PrescribedSessionCard: its Begin Session is the teal primary only when the
  // session owns it; otherwise it's demoted to a ghost.
  const demoteSessionCta = tealPrimary !== "session";

  // One plain-language verdict line — no engine jargon (ACWR/Form/HRV-trend)
  // on the first screen; that detail already lives one tap away in the
  // consolidated detail card's State tab (MetricTiles below). Today just
  // answers "what do I do": rest, train, or the engine doesn't know yet.
  const verdict = useMemo(() => {
    const action = prescription?.mpc_action;
    if (action === "REST") return "Rest day. Recovery is the call.";
    if (action) {
      return intensity != null
        ? `Train as planned at ${intensity.toFixed(2)}x intensity.`
        : "Train as planned.";
    }
    // No engine prescription yet: the verdict must still agree with the
    // readiness number shown above it, so read it from the score itself.
    if (score != null && readinessStale) {
      return `Last reading ${readinessAsOf}. Check in or sync for today's call.`;
    }
    if (score != null) {
      const s = Math.round(score);
      if (s >= 70) return "Ready to train. No engine prescription yet, so go by plan.";
      if (s >= 50) return "Train, but hold intensity moderate today.";
      return "Low readiness. Keep it easy or take recovery.";
    }
    return "No verdict yet. The engine needs a few more days of data.";
  }, [prescription, intensity, score, readinessStale, readinessAsOf]);

  // Readiness basis: the inputs behind the score, or the default-state line.
  const readinessBasis = useMemo(() => {
    const parts = [
      recovery?.hrv != null && `HRV ${fmt(recovery.hrv)} ms`,
      recovery?.resting_hr != null && `RHR ${fmt(recovery.resting_hr)} bpm`,
      recovery?.sleep_score != null && `Sleep ${fmt(recovery.sleep_score)}`,
      recovery?.body_battery != null && `Battery ${fmt(recovery.body_battery)}%`,
    ].filter(Boolean);
    const base = parts.length ? `Inputs: ${parts.join(" · ")}` : "No check-in, using defaults.";
    return readinessAsOf ? `As of ${readinessAsOf}. ${base}` : base;
  }, [recovery, readinessAsOf]);

  const dailyTargets = useDailyTargets(today);

  // Nutrition-remaining module (Today, above the fold): the same
  // allFoodEntries source + useDailyTargets targets FoodTracker's own "Daily
  // log" ring/bars use — just today's totals in the B mockup's flat 4-column
  // layout instead of a ring, so it fits the module budget here.
  const todayTotals = useMemo(() => {
    // Eaten only: the Fuel ring excludes planned plan rows, so Today must too.
    const rows = eatenOnly(allFoodEntries).filter((e) => e.date === today);
    return rows.reduce((acc, e) => ({
      calories: acc.calories + (Number(e.calories) || 0),
      protein: acc.protein + (Number(e.protein_grams) || 0),
      carbs: acc.carbs + (Number(e.carbs_grams) || 0),
      fats: acc.fats + (Number(e.fats_grams) || 0),
    }), { calories: 0, protein: 0, carbs: 0, fats: 0 });
  }, [allFoodEntries, today]);
  const nutritionCols = [
    { label: "Kcal", consumed: todayTotals.calories, goal: dailyTargets.calories, hue: "var(--text-primary)", unit: "" },
    { label: "Protein", consumed: todayTotals.protein, goal: dailyTargets.protein, hue: "var(--hue-coral)", unit: "g" },
    { label: "Carbs", consumed: todayTotals.carbs, goal: dailyTargets.carbs, hue: "var(--hue-blue)", unit: "g" },
    { label: "Fat", consumed: todayTotals.fats, goal: dailyTargets.fats, hue: "var(--hue-yellow)", unit: "g" },
  ];

  const weightUnit = profile?.weight_unit || "lbs";
  const LBS_PER_KG = 0.45359237;

  // weight_trend_lbs_per_week is always computed in lbs by the engine
  // (confirmed against Progress.jsx/AthleteState.jsx, which render it
  // unconverted too), so a kg-unit profile needs the number itself
  // converted, not just the unit suffix swapped. On- vs off-goal is read
  // from trendAligned (the sign of the trend relative to the current
  // phase), not from a hard-coded hue — the render side colors it green
  // only when aligned, neutral text otherwise (DESIGN.md: no brand/
  // off-palette accent on a plain data line).
  const trendPerWkLbs = nutrition?.weight_trend_lbs_per_week;
  const trendPerWk = trendPerWkLbs == null ? null
    : weightUnit === "kg" ? trendPerWkLbs * LBS_PER_KG
    : trendPerWkLbs;
  const trendAligned = (() => {
    if (trendPerWkLbs == null) return null;
    const phase = nutrition?.phase;
    return phase === "cut" ? trendPerWkLbs < 0
      : phase === "bulk" ? trendPerWkLbs > 0
      : Math.abs(trendPerWkLbs) <= 0.5; // maintenance: holding is on-goal (lbs threshold)
  })();
  const trend = {
    value: trendPerWk == null ? "--"
      : `${trendPerWk > 0 ? "+" : ""}${fmt(trendPerWk, 1)}`,
    caption: trendAligned == null ? `${weightUnit}/wk` : trendAligned ? "on goal" : "off goal",
  };

  // Weight-trend module (Today, above the fold): reuses the same
  // useBodyWeightEntries hook + calculateEWMA util that Progress.jsx's full
  // WeightProgressChart uses — just a compact 30-day scatter+trend instead of
  // the full stat-trio + big chart, so it fits the module budget here. Tapping
  // "Detail ›" still routes to the full chart (Fuel → Body → Weight).
  const { weightEntries } = useBodyWeightEntries();
  // body_weight_entries records no per-entry unit (useWeighIn.js: "No unit
  // conversion: the value is stored exactly as entered, profile weight_unit
  // is display only"), so an athlete who switched lbs<->kg at some point has
  // raw numeric entries in two different units sitting in the same
  // weightEntries array with nothing to distinguish them. Since we can't
  // convert what isn't recorded, the EWMA input is instead RESTRICTED to the
  // display window plus a lead-in (60 days total, ending today) so a stale
  // unit switch further back can't bleed into the trend or the chart's
  // shared y-scale. The lead-in (vs. computing EWMA over just the 30-day
  // display window) still lets the smoothing warm up with real prior data
  // instead of starting cold on the window's first point.
  const EWMA_WINDOW_DAYS = 60;
  const boundedWeightEntries = useMemo(() => {
    const since = new Date(`${today}T00:00:00`);
    since.setDate(since.getDate() - (EWMA_WINDOW_DAYS - 1));
    const sinceStr = since.toISOString().slice(0, 10);
    return weightEntries.filter((e) => e.recorded_date >= sinceStr && e.recorded_date <= today);
  }, [weightEntries, today]);
  const trendedAll = useMemo(() => calculateEWMA(boundedWeightEntries, 0.1), [boundedWeightEntries]);
  const weight30d = useMemo(() => {
    const since = new Date(`${today}T00:00:00`);
    since.setDate(since.getDate() - 29);
    const sinceStr = since.toISOString().slice(0, 10);
    return trendedAll.filter((e) => e.recorded_date >= sinceStr && e.recorded_date <= today);
  }, [trendedAll, today]);
  const latestWeight = weight30d[weight30d.length - 1];
  // A weigh-in inside the last 30 days can still be a week+ stale (no new
  // entry since) — the trend number alone reads as "today's weight" unless
  // the module says otherwise.
  const isWeightStale = latestWeight
    && Math.round((new Date(`${today}T00:00:00`) - new Date(`${latestWeight.recorded_date}T00:00:00`)) / 86400000) > 7;

  // ── Hero: the live session, else the prescribed one ─────────────────────
  // Navigation only: Continue is a plain Link to the session's own route.
  // It never writes the session or the active flag (repo CLAUDE.md, workout
  // restore invariant); WorkoutDetail restores silently on arrival.
  const liveSession = activeSession?.isFresh && activeSessionHref ? activeSession : null;
  const liveStarted = liveSession ? new Date(liveSession.start_time || liveSession.created_at) : null;
  const liveMinutes = liveStarted ? Math.max(0, Math.round((nowMs - liveStarted.getTime()) / 60000)) : null;

  const showRemaining = nutritionView !== "consumed";
  const readinessReady = !(prescriptionLoading || stateLoading);
  const stateBits = [
    fatigue?.tsb != null && `TSB ${fmt(fatigue.tsb)}`,
    fatigue?.acwr != null && `ACWR ${fmt(fatigue.acwr, 2)}`,
    fatigue?.ctl != null && `CTL ${fmt(fatigue.ctl)}`,
    vdot?.current_vdot != null && `VDOT ${fmt(vdot.current_vdot, 1)}`,
    !weeklyRingsUnknown && weeklyTarget > 0 && `${weeklyCompleted} of ${weeklyTarget} this week`,
  ].filter(Boolean);
  const macroCell = (c) => {
    const hasGoal = c.goal != null && c.goal > 0;
    if (!hasGoal) return { figure: "--", caption: "--" };
    const rem = Math.round(c.goal - c.consumed);
    if (showRemaining) {
      return {
        figure: withThousands(Math.abs(rem)),
        caption: c.unit ? `${Math.abs(rem)}g ${rem < 0 ? "over" : "left"}` : `kcal ${rem < 0 ? "over" : "left"}`,
      };
    }
    const eaten = withThousands(c.consumed);
    const goal = withThousands(c.goal);
    return {
      figure: `${eaten}/${goal}`,
      caption: c.unit ? `${eaten}/${goal}${c.unit}` : `${eaten}/${goal}`,
    };
  };

  return (
    <PageContainer
      className="min-h-full pt-2 max-lg:pb-[calc(var(--floating-chrome-bottom)+64px)]"
    >
      <PageHeader
        className="px-0 max-lg:hidden"
        meta={format(nowInTz(profile?.timezone), "EEE d MMM")}
        title="Today"
      />

      {/* Load-failure is an app condition, not a biometric: neutral surface. */}
      {(prescriptionError || stateError) && (
        <div className="bg-charcoal-surface2 rounded-control flex items-center gap-2 px-4 py-3 mb-3 t-body">
          <AlertTriangle className="w-4 h-4 shrink-0 text-muted-2" />
          <span className="font-semibold text-muted-2">Could not load today&apos;s data. Retry.</span>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="ml-auto font-semibold text-brand min-h-[44px] -my-2 px-1"
          >
            Retry
          </button>
        </div>
      )}

      <div className="space-y-4">
        {/* Plain-text Consumed/goal readout for assistive tech and e2e
            (journey-food-after-midnight reads "Kcal" + "consumed/goal"). */}
        {nutritionCols[0].goal > 0 && (
          <div className="sr-only">
            <div>Kcal</div>
            <div className="font-technical">{Math.round(nutritionCols[0].consumed)}/{Math.round(nutritionCols[0].goal)}</div>
          </div>
        )}

        <div>
          <Link to="/fuel" className="grid grid-cols-4 gap-2 min-h-[44px] rounded-control active:scale-[0.99] transition-transform duration-150 ease-out">
            {nutritionCols.map((c) => {
              const cell = macroCell(c);
              return (
                <span key={c.label} className="min-w-0">
                  <span className="block font-technical text-[26px] leading-none tabular-nums text-ink">{cell.figure}</span>
                  <span className="mt-1 block t-meta font-semibold truncate" style={{ color: c.hue }}>{c.label}</span>
                  <span className="block font-technical t-meta tabular-nums text-ink-secondary truncate">{cell.caption}</span>
                </span>
              );
            })}
          </Link>
          {nutritionCols[0].goal > 0 && (
            <div className="mt-2 flex justify-end">
              <SegmentedControl
                options={[{ value: "remaining", label: "Remaining" }, { value: "consumed", label: "Consumed" }]}
                value={nutritionView}
                onChange={setNutritionView}
                size="sm"
                className="inline-flex shrink-0 [&_button]:min-h-[36px] [&_button]:px-2.5"
              />
            </div>
          )}
        </div>

        <div className="px-0.5">
          <div className="flex items-baseline gap-3">
            <span
              className="font-technical text-[28px] leading-none font-bold tabular-nums shrink-0"
              style={{ color: score == null || readinessStale || !readinessReady ? "var(--text-muted)" : "var(--hue-teal)" }}
            >
              {readinessReady && score != null ? Math.round(score) : "--"}
            </span>
            <p className="t-body text-ink-secondary">{readinessReady ? verdict : "Reading today's call."}</p>
          </div>
          <p className="mt-1 t-meta text-muted-2">{readinessBasis}</p>
        </div>

        {/* Session hero. Live session wins; otherwise the prescribed one. */}
        {liveSession ? (
          <div className="surface rounded-card p-4" data-testid="today-live-session">
            <div className="t-meta font-semibold text-brand">Workout in progress</div>
            <div className="mt-0.5 t-meta font-technical text-muted-2 tabular-nums">
              {liveStarted && `Started ${format(liveStarted, "h:mm a")}`}{liveMinutes != null && ` · ${liveMinutes} min`}
            </div>
            <Link to={activeSessionHref} className={buttonVariants({ variant: "volt", size: "block", className: "mt-3 max-lg:hidden" })}>
              Continue
            </Link>
            <PrescribedSessionCard today={today} loggedToday={loggedToday} demoteCta programWorkout={todayProgramWorkout} todayCheckin={todayCheckIn} compact showWork hideStart muscles={fatigueData} />
            <StickyActionBar
              className="lg:hidden"
              primary={(
                <Link to={activeSessionHref} className={buttonVariants({ variant: "volt", size: "block" })}>
                  Continue
                </Link>
              )}
            />
          </div>
        ) : !(activeSession && !prescription) && (
          <div className="surface rounded-card p-4">
            <ProgramCompleteCard className="mb-3" />
            <PrescribedSessionCard today={today} loggedToday={loggedToday} demoteCta={demoteSessionCta} programWorkout={todayProgramWorkout} todayCheckin={todayCheckIn} compact showWork muscles={fatigueData} />
          </div>
        )}

        <Link to="/fuel?tab=body" className="flex items-baseline justify-between gap-3 min-h-[44px] px-0.5">
          <span className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 min-w-0">
            <span className="flex items-baseline gap-1.5">
              {/* .type-display.text-2xl is the e2e hook for the trend value. */}
              <span className="type-display text-2xl font-semibold tabular-nums">
                {latestWeight ? fmt(latestWeight.trendWeight, 1) : "--"}
              </span>
              <span className="t-body font-semibold text-muted">{weightUnit}</span>
            </span>
            {trend.value !== "--" && (
              <span
                className="t-body font-semibold"
                style={{ color: trendAligned ? "var(--hue-green)" : "var(--text-secondary)" }}
              >
                {trend.value} {weightUnit}/wk
                <span className={trendAligned ? "" : "text-muted"}>{` · ${trend.caption}`}</span>
              </span>
            )}
            {isWeightStale && latestWeight && (
              <span className="t-meta font-semibold text-muted-2">
                as of {format(parseISO(latestWeight.recorded_date), "MMM d")}
              </span>
            )}
          </span>
          <span className="t-body font-semibold text-muted-2 shrink-0">Detail</span>
        </Link>

        <Link to="/athlete-state" className="block min-h-[44px] px-0.5 t-meta font-technical text-ink-secondary">
          {heatmapError
            ? "Could not load training state."
            : (stateBits.length ? stateBits.join(" · ") : "No training state yet.")}
          {fatigue?.interpretation ? ` · ${String(fatigue.interpretation).replace(/_/g, " ")}` : ""}
        </Link>

        {needsWeighIn && (
          <div className="px-0.5">
            <WeighInRow today={today} weightUnit={weightUnit} />
          </div>
        )}

        <TodayActions today={today} />

        {/* Unfinished-session review: never auto-resolved; explicit Log or
            Discard (confirmed via sheet). Self-hides when empty. */}
        {staleSessions.length > 0 && (
          <Module label="Unfinished sessions">
            <div className="flex flex-col gap-2">
              {staleSessions.map((session) => (
                <div
                  key={session.id}
                  data-testid={`stale-session-${session.id}`}
                  className="flex items-center justify-between gap-3 py-1"
                >
                  <div className="min-w-0">
                    <div className="t-body font-semibold text-ink truncate">{session.name}</div>
                    <div className="t-meta font-semibold text-muted-2 tabular-nums">
                      Started {format(new Date(session.start_time || session.created_at), "MMM d")}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      variant="outline"
                      size="sm"
                      className="min-h-[44px]"
                      onClick={() => setDiscardTarget(session)}
                      disabled={loggingStaleId === session.id}
                    >
                      Discard
                    </Button>
                    <Button
                      variant="volt"
                      size="sm"
                      className="min-h-[44px]"
                      onClick={() => handleLogStale(session)}
                      disabled={loggingStaleId === session.id}
                    >
                      {loggingStaleId === session.id ? "Logging" : "Log"}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </Module>
        )}

        <ConfirmDialog
          open={!!discardTarget}
          onOpenChange={(open) => { if (!open) setDiscardTarget(null); }}
          title="Discard this session?"
          description={discardTarget ? `"${discardTarget.name}" will be closed with no workout log written. This can't be undone.` : ""}
          confirmText="Discard"
          cancelText="Cancel"
          variant="danger"
          loading={discarding}
          onConfirm={handleConfirmDiscardStale}
        />


      </div>
    </PageContainer>
  );
}
