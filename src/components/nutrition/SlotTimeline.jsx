// /fuel slot timeline: the day's plan grouped into fuel slots, time-ordered,
// each slot with its foods, protein/carbs, an estimated leucine figure, a tier
// badge and the one-line why. Slots are derived at render with slotForRow and
// the optimizer's `relaxed` list; nothing here reads slot columns from the DB.
// Read-only and seen daily, so no animation (emil-design-eng: frequent = none).

import { useMemo, useState } from "react";
import { Info } from "lucide-react";
import { liftClock, writeLiftClock } from "@/lib/liftTime";
import { scheduleForDate } from "@/utils/dayPlan";
import { Badge } from "@/components/ui/badge";
import { SLOTS, RULE_BY_ID, DEFAULT_SCHEDULE } from "@/config/fuelSlots";
import { slotForRow, FOOD_CATALOG } from "@/config/dietPlans";
import { useAuth } from "@/contexts/AuthContext";
import { useProfile, useCustomFoods } from "@/hooks/useUserQueries";
import { useDailyTargets } from "@/hooks/useDailyTargets";
import { useDayPlanContext } from "@/hooks/useDayPlanContext";
import { resolveDayPlan } from "@/utils/dayPlan";
import { getTodayString } from "@/utils/dateUtils";

// Fallback leucine share of protein for foods without a catalog leucinePct:
// mixed animal protein runs about 8% leucine (USDA amino-acid profiles). // tunable
const DEFAULT_LEUCINE_PCT = 0.08; // tunable
// Must match MIN_DAYS_PER_ARM in scripts/engine/fuel_feedback.py. // tunable
export const FEEDBACK_MIN_DAYS = 10; // tunable
const LEUCINE_TARGET = RULE_BY_ID.protein_spread.tunable.leucine_g_min;

const LEUCINE_PCT = Object.fromEntries(FOOD_CATALOG.map((f) => [f.food, f.leucinePct]));
const ruleText = (id) => RULE_BY_ID[id]?.text;
const TIER_RANK = { STRONG: 3, SOFT: 2, HARD: 1 };
const TIER_VARIANT = { STRONG: "volt", SOFT: "default", HARD: "outline" };
// SOFT steps back (no border, muted ink) so STRONG reads first at a glance.
const TIER_CLASS = { STRONG: "", SOFT: "border-transparent bg-transparent text-ink-muted", HARD: "" };

const toMin = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const toHHMM = (min) => {
  const m = ((min % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
// Offsets from the session start. Same spacing as the SLOTS defaults around a
// 06:00 lift and 17:30 run. // tunable
const SESSION_OFFSET = { pre_lift: ["liftTime", -15], intra_lift: ["liftTime", 30], post_lift: ["liftTime", 90], intra_run: ["runTime", 20] }; // tunable

/** Clock time for a slot under a schedule; peri-workout slots follow the session. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested alongside the component
export function slotClock(slotId, schedule = DEFAULT_SCHEDULE) {
  const s = { ...DEFAULT_SCHEDULE, ...(schedule || {}) };
  const off = SESSION_OFFSET[slotId];
  if (off) return toHHMM(toMin(s[off[0]]) + off[1]);
  return SLOTS.find((x) => x.id === slotId)?.defaultTime || "12:00";
}

const leucineOf = (r) => (r.protein_grams || 0) * (LEUCINE_PCT[r.food_name] ?? DEFAULT_LEUCINE_PCT);

/** rows -> [{ id, label, time, rows, protein, carbs, leucine, why }] sorted by time. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested alongside the component
export function buildTimeline(rows, schedule = DEFAULT_SCHEDULE) {
  const s = { ...DEFAULT_SCHEDULE, ...(schedule || {}) };
  const noRun = s.runTime === s.liftTime;
  const by = new Map();
  for (const r of rows || []) {
    let slot = slotForRow(r, s);
    if (r.slot && SLOTS.some((x) => x.id === r.slot)) slot = r.slot; // optimizer / swap slot wins
    if (noRun && slot === "intra_run") slot = "post_lift";
    if (!by.has(slot)) by.set(slot, []);
    by.get(slot).push(r);
  }
  return SLOTS.filter((x) => by.has(x.id))
    .map((x) => {
      const items = by.get(x.id);
      const why = items.map((r) => r.why).filter(Boolean)
        .reduce((best, w) => (!best || (TIER_RANK[w.tier] || 0) > (TIER_RANK[best.tier] || 0) ? w : best), null);
      return {
        id: x.id,
        label: x.label,
        time: slotClock(x.id, s),
        rows: items,
        protein: items.reduce((t, r) => t + (r.protein_grams || 0), 0),
        carbs: items.reduce((t, r) => t + (r.carbs_grams || 0), 0),
        leucine: Math.round(items.reduce((t, r) => t + leucineOf(r), 0) * 10) / 10,
        why,
      };
    })
    .sort((a, b) => toMin(a.time) - toMin(b.time));
}

function FeedbackLine({ feedback }) {
  if (!feedback) return null;
  if (feedback.status !== "ok") {
    const n = Math.min(feedback.n_with || 0, feedback.n_without || 0);
    return (
      <p className="t-meta text-ink-muted">
        {`Not enough data yet: ${n} of ${FEEDBACK_MIN_DAYS} days in each arm (with / without intra-lift carbs).`}
      </p>
    );
  }
  const d = feedback.deltas?.late_set_drop_pct;
  const p = feedback.deltas?.run_pace_per_hr;
  const parts = [];
  if (typeof d === "number") parts.push(`late-set rep drop ${d > 0 ? "+" : ""}${d.toFixed(1)} pts`);
  if (typeof p === "number") parts.push(`run efficiency ${p > 0 ? "+" : ""}${p.toFixed(2)} m/beat`);
  return (
    <p className="t-meta text-ink-secondary">
      Days with intra-lift carbs vs without ({feedback.n_with} / {feedback.n_without}): {parts.join(", ") || "no measurable difference"}.{" "}
      <span className="text-ink-muted">{feedback.note || "association, not causal"}</span>
    </p>
  );
}

export default function SlotTimeline({ rows, schedule, relaxed = [], feedback = null, showWhy = true }) {
  const timeline = useMemo(() => buildTimeline(rows, schedule), [rows, schedule]);
  if (!timeline.length) return null;
  return (
    <section aria-label="Fuel timing" className="px-3.5 py-3 space-y-3">
      <ol className="relative space-y-3 border-l border-charcoal-border ml-[2.75rem]">
        {timeline.map((s, i) => (
          <li key={s.id} className="relative pl-3">
            <span className="absolute -left-[2.9rem] top-0 w-10 text-right font-technical t-meta text-ink-muted tabular-nums">{s.time}</span>
            <span aria-hidden className={`absolute -left-[4px] top-1 h-2 w-2 rounded-full ${s.why?.tier === "STRONG" ? "bg-brand" : "bg-charcoal-border"}`} />
            <div className="flex items-center gap-2">
              <span className="t-meta font-semibold text-ink flex-1">{s.label}</span>
              {s.why?.tier && <Badge variant={TIER_VARIANT[s.why.tier]} className={`shrink-0 ${TIER_CLASS[s.why.tier] || ""}`}>{s.why.tier}</Badge>}
            </div>
            {/* Same why as the slot above: say it once, the badge still marks the tier. */}
            {showWhy && s.why?.text && s.why.text !== timeline[i - 1]?.why?.text && (
              <p className="t-meta text-ink-muted mt-0.5 text-pretty">{s.why.text}</p>
            )}
            <ul className="mt-1">
              {s.rows.map((r) => (
                <li key={r.food_name} className="flex items-baseline gap-2 t-meta py-px">
                  <span className="text-ink-secondary flex-1 min-w-0 break-words">{r.food_name}</span>
                  <span className="shrink-0 font-technical text-ink-muted tabular-nums">{`${r.serving_size} g`}</span>
                </li>
              ))}
            </ul>
            <div className="mt-1 flex gap-3 font-technical t-meta tabular-nums">
              <span className="text-coral">{Math.round(s.protein)}p</span>
              <span className="text-carb">{Math.round(s.carbs)}c</span>
              {s.protein >= 8 && (
                <span className={s.leucine >= LEUCINE_TARGET ? "text-ink-secondary" : "text-ink-faint"}>{`~${s.leucine} g leucine`}</span>
              )}
            </div>
          </li>
        ))}
      </ol>
      {relaxed.length > 0 && (
        <p className="ml-[3.5rem] t-meta text-ink-muted">
          <span className="text-ink-secondary">Relaxed to hit macros:</span> {relaxed.map((id) => ruleText(id) || id).join(" ")}
        </p>
      )}
      <div className="ml-[3.5rem]"><FeedbackLine feedback={feedback} /></div>
    </section>
  );
}

function useLiftClock(date) {
  const [, setRev] = useState(0);
  const set = (kind, value) => {
    writeLiftClock(date, kind, value);
    setRev((n) => n + 1);
  };
  return [liftClock(date), set];
}

function ClockField({ label, value, onChange }) {
  return (
    <label className="flex items-center gap-2 min-h-[44px] min-w-0">
      <span className="t-meta text-ink-muted shrink-0">{label}</span>
      <input
        type="time"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="bg-transparent font-technical t-body text-ink tabular-nums min-h-[44px] w-[6.5rem]"
      />
    </label>
  );
}

/** Today's plan for /fuel, solved exactly as the week view solves a day.
 *  A lift or run time set here overrides the engine clock for this date and
 *  re-slots the same plan around that session. */
export function TodaySlotTimeline() {
  const { user } = useAuth();
  const { profile } = useProfile();
  const { customFoods } = useCustomFoods();
  const today = getTodayString(profile?.timezone);
  const t = useDailyTargets(today);
  const dates = useMemo(() => [today], [today]);
  const { dayContext, isTrainingDay } = useDayPlanContext(dates, { enabled: !!t.calories && !!user });
  const [clock, setClock] = useLiftClock(today);
  const [whyOpen, setWhyOpen] = useState(false);
  const engine = dayContext ? scheduleForDate(dayContext, today) : null;
  const day = useMemo(
    () => (t.calories && dayContext ? resolveDayPlan({
      date: today, trainingDay: isTrainingDay(today), dayContext,
      calTarget: t.calories, proteinTarget: t.protein, fatTarget: t.fats,
      isCut: t.isCut, profile, aggressiveCut: t.aggressiveCut, customFoods,
      scheduleOverride: clock.override,
    }) : null),
    [today, dayContext, isTrainingDay, t.calories, t.protein, t.fats, t.isCut, t.aggressiveCut, profile, customFoods, clock]
  );
  if (!day?.rows.length) return null;
  const showRun = engine?.runTime && engine.runTime !== engine.liftTime;
  return (
    <div className="border-t border-charcoal-border">
      <div className="px-3.5 flex flex-wrap items-center gap-x-3">
        <ClockField
          label="Lift at"
          value={clock.liftTime || engine?.liftTime || ""}
          onChange={(v) => setClock("liftTime", v)}
        />
        {showRun && (
          <ClockField
            label="Run at"
            value={clock.runTime || engine?.runTime || ""}
            onChange={(v) => setClock("runTime", v)}
          />
        )}
        <button
          type="button"
          aria-pressed={whyOpen}
          aria-label="Why these meals"
          onClick={() => setWhyOpen((v) => !v)}
          className="ml-auto shrink-0 inline-flex items-center justify-center h-11 w-11 text-ink-muted"
        >
          <Info className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      {(clock.liftTime || clock.runTime) && (
        <div className="px-3.5 -mt-1">
          <button
            type="button"
            onClick={() => { setClock("liftTime", ""); setClock("runTime", ""); }}
            className="t-meta font-semibold text-ink-muted min-h-[44px]"
          >
            Use the plan
          </button>
        </div>
      )}
      <SlotTimeline showWhy={whyOpen} rows={day.rows} schedule={day.schedule} relaxed={day.relaxed} feedback={dayContext?.fuelFeedback?.[today]} />
    </div>
  );
}
