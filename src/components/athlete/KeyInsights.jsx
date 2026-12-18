import { Card, CardContent } from "@/components/ui/card";
import { pstCountdown } from "./athleteUtils";

// ── Key insights ──────────────────────────────────────────────────────────────
// One card of plain-language lines built ONLY from fields the page already
// loads (athlete_state row + engine_params VDOT). Nothing is derived beyond
// reading a value or picking a max; every line names its source on the right.
// A line is skipped when its field is missing, so no invented numbers.
function buildInsights(state, today) {
  if (!state) return [];
  const out = [];
  const f = state.fatigue;
  if (f?.tsb != null) {
    const read = (f.interpretation || "").replace(/_/g, " ");
    out.push({
      key: "load",
      text: `Form (TSB) is ${f.tsb > 0 ? "+" : ""}${f.tsb.toFixed(1)}${read ? `, ${read}` : ""}${f.acwr != null ? `. ACWR ${f.acwr.toFixed(2)}` : ""}.`,
      source: "Fatigue / load",
    });
  }
  const r = state.recovery;
  if (r?.data_available && r.score != null) {
    out.push({
      key: "recovery",
      text: `Recovery score ${Math.round(r.score)}/100${r.hrv ? `, HRV ${r.hrv} ms` : ""}.`,
      source: "Recovery",
    });
  }
  const top = Object.entries(state.hypertrophy || {})
    .filter(([, d]) => d && typeof d === "object" && d.fatigue_score != null)
    .sort((a, b) => b[1].fatigue_score - a[1].fatigue_score)[0];
  if (top) {
    out.push({
      key: "muscle",
      text: `Most fatigued: ${top[0].replace(/_/g, " ")} at ${Math.round(top[1].fatigue_score * 100)}%${top[1].weekly_sets != null ? ` (${top[1].weekly_sets} sets this week)` : ""}.`,
      source: "Muscle volume",
    });
  }
  const pst = pstCountdown(state.endurance, state.date, today);
  if (pst) {
    out.push({
      key: "pst",
      text: pst.passed ? "PST passed." : `${pst.days} days to the ${pst.label} PST deadline.`,
      source: "Endurance",
    });
  }
  const n = state.nutrition;
  const cal = n?.avg_calories_7d ?? n?.avg_daily_calories_7d;
  if (n && (n.phase || cal)) {
    out.push({
      key: "nutrition",
      text: [n.phase && `Phase: ${n.phase}`, cal ? `${Math.round(cal)} kcal/day 7-day average` : null].filter(Boolean).join(". ") + ".",
      source: "Nutrition",
    });
  }
  return out;
}

export function KeyInsights({ state, today, stale = false }) {
  const lines = buildInsights(state, today);
  if (lines.length === 0) return null;
  return (
    <Card className={`mb-s-3 ${stale ? "opacity-60" : ""}`}>
      <CardContent className="p-3">
        <h2 className="t-section text-ink mb-s-2">Key insights</h2>
        <ul className="grid grid-cols-1 lg:grid-cols-2 gap-x-s-5 gap-y-s-2">
          {lines.map((l, i) => (
            <li key={l.key} className={`flex flex-col${i >= 3 ? " max-sm:hidden" : ""}`}>
              <span className="t-body text-ink-secondary">{l.text}</span>
              <span className="t-meta text-ink-muted">{l.source}</span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
