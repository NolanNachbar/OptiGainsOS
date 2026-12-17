import { MetricBlock } from "@/components/ui/system";
import { pstCountdown } from "./athleteUtils";

// ── Summary strip ─────────────────────────────────────────────────────────────
// Headline numbers first. Every value comes straight from athlete_state (or
// engine_params for VDOT); nothing is derived beyond a sum / sort of real rows.
function buildMetrics(state, vdot, today, stale = false) {
  const recovery = state?.recovery;
  const fatigue = state?.fatigue;
  const muscles = Object.entries(state?.hypertrophy || {})
    .filter(([, d]) => d && typeof d === "object" && d.weekly_sets != null);
  const totalSets = muscles.reduce((a, [, d]) => a + (Number(d.weekly_sets) || 0), 0);
  const topMuscles = muscles
    .filter(([, d]) => d.fatigue_score != null)
    .sort((a, b) => b[1].fatigue_score - a[1].fatigue_score)
    .slice(0, 2);
  const pst = pstCountdown(state?.endurance, state?.date, today);

  const tiles = [
    recovery?.data_available && {
      label: "Recovery", value: recovery.score, unit: "/100", accent: "var(--hue-teal)",
      hint: recovery.hrv ? `HRV ${recovery.hrv}ms` : undefined,
    },
    fatigue?.tsb != null && {
      label: "TSB",
      value: `${fatigue.tsb > 0 ? "+" : ""}${fatigue.tsb.toFixed(1)}`,
      accent: fatigue.tsb > 5 ? "var(--hue-teal)" : fatigue.tsb > -5 ? "var(--text-muted)" : "var(--bad)",
      hint: (fatigue.interpretation || "").replace(/_/g, " ") || undefined,
    },
    muscles.length > 0 && { label: "Weekly sets", value: Math.round(totalSets), hint: `${muscles.length} muscles` },
    ...topMuscles.map(([m, d]) => ({
      label: `${m.replace(/_/g, " ")} fatigue`,
      value: Math.round(d.fatigue_score * 100), unit: "%",
      accent: d.fatigue_score >= 0.75 ? "var(--bad)" : "var(--text-muted)",
      hint: `${d.weekly_sets} sets`,
    })),
    vdot != null && { label: "VDOT", value: Number(vdot).toFixed(1), accent: "var(--hue-teal)" },
    pst && !pst.passed && { label: "Days to PST", value: pst.days, accent: "var(--hue-gold)", hint: `${pst.label} deadline` },
  ].filter(Boolean).slice(0, 6);
  return tiles.map((t) => (stale ? { ...t, accent: "var(--text-muted)" } : t));
}

export function SummaryStrip({ state, vdot, today, stale = false }) {
  const tiles = buildMetrics(state, vdot, today, stale);
  if (tiles.length === 0) return null;
  return (
    <div className={`grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-s-2 mb-s-4 rise-in${stale ? " opacity-60" : ""}`}>
      {tiles.map((t, i) => (
        <MetricBlock key={t.label} className={i >= 4 ? "max-sm:hidden" : ""} size="sm" label={t.label} value={t.value} unit={t.unit} accent={t.accent} hint={t.hint} />
      ))}
    </div>
  );
}

export function SummaryStripSkeleton() {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-4">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="bg-charcoal-surface2 rounded-control px-3 py-2.5">
          <div className="pulse-loop rounded bg-track h-2.5 w-2/3" />
          <div className="pulse-loop rounded bg-track h-5 w-1/2 mt-2" />
        </div>
      ))}
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────
