import { useEffect, useRef, useState } from "react";
import { Check, Minus, Plus, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";

// Round-based bodyweight work (Stew Smith super sets, PT pyramid). The engine tags
// these with `circuit` ({rounds, interval_s, steps, round_reps?}). One logged set =
// one round, so saving, history and the collapsed row keep working unchanged; the
// card just shows the recipe first and a round counter instead of N set rows.
const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export default function CircuitCard({ exercise, exerciseIndex, circuit, onUpdateSet }) {
  const sets = exercise.sets || [];
  const total = sets.length || circuit.rounds || 0;
  const doneCount = sets.filter((s) => s.completed).length;
  const current = Math.min(doneCount, total - 1);
  const allDone = total > 0 && doneCount >= total;
  const interval = Number(circuit.interval_s) || 0;
  const roundReps = (i) => circuit.round_reps?.[i] ?? (Number(sets[i]?.reps) || 0);

  // Interval clock: starts on the first tap, resets each round.
  const [endsAt, setEndsAt] = useState(null);
  const [now, setNow] = useState(0);
  const tick = useRef(null);
  useEffect(() => {
    if (!endsAt) return undefined;
    tick.current = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(tick.current);
  }, [endsAt]);
  const left = endsAt ? Math.max(0, Math.ceil((endsAt - now) / 1000)) : interval;
  const overdue = endsAt && left === 0;

  const finishRound = () => {
    if (allDone) return;
    onUpdateSet(exerciseIndex, current, "reps", roundReps(current));
    onUpdateSet(exerciseIndex, current, "weight", 0);
    onUpdateSet(exerciseIndex, current, "completed", true);
    if (interval) { setEndsAt(Date.now() + interval * 1000); setNow(Date.now()); }
  };
  const undoRound = () => {
    if (!doneCount) return;
    onUpdateSet(exerciseIndex, doneCount - 1, "completed", false);
  };
  const adjustReps = (i, d) =>
    onUpdateSet(exerciseIndex, i, "reps", Math.max(0, (Number(sets[i]?.reps) || 0) + d));

  return (
    <div className="rise-in bg-charcoal-surface border-t border-b border-charcoal-border px-4 py-4">
      <div className="text-title font-bold text-ink">{exercise.name}</div>

      {/* The recipe, always on top: what one round is. */}
      <div className="mt-3 rounded-control border border-charcoal-border">
        <div className="px-3 py-2 text-caption font-bold tracking-[0.04em] text-ink-muted border-b border-charcoal-border">
          {circuit.round_reps ? "Each round" : `Each round${interval ? `, every ${fmt(interval)}` : ""}`}
        </div>
        {circuit.steps.map((st, i) => (
          <div key={i} className="flex justify-between px-3 py-2 text-body">
            <span className="text-ink">{st.name}</span>
            <span className="font-technical tabular-nums text-ink-secondary">{st.reps}</span>
          </div>
        ))}
      </div>

      {/* Round counter + clock + one big button. */}
      <div className="mt-4 flex items-end justify-between">
        <div>
          <div className="text-caption font-bold tracking-[0.04em] text-ink-muted">Round</div>
          <div className="font-technical tabular-nums text-display font-bold text-ink">
            {allDone ? total : current + 1}<span className="text-ink-faint">/{total}</span>
          </div>
          {circuit.round_reps && !allDone && (
            <div className="text-body text-ink-secondary">{roundReps(current)} push-ups this round</div>
          )}
        </div>
        {interval > 0 && !allDone && (
          <div className="text-right">
            <div className="text-caption font-bold tracking-[0.04em] text-ink-muted">
              {endsAt ? (overdue ? "Go" : "Next round in") : "Clock"}
            </div>
            <div className={`font-technical tabular-nums text-display font-bold ${overdue ? "text-up" : "text-ink"}`}>
              {fmt(left)}
            </div>
          </div>
        )}
      </div>

      <div className="mt-3 flex gap-2">
        <Button
          onClick={finishRound}
          disabled={allDone}
          data-testid={`circuit-done-${exerciseIndex}`}
          className="flex-1 min-h-[52px]"
        >
          {allDone ? "All rounds done" : `Round ${current + 1} done`}
        </Button>
        <button
          type="button"
          onClick={undoRound}
          disabled={!doneCount}
          aria-label="Undo last round"
          className="min-h-[52px] w-[52px] grid place-items-center rounded-control border border-charcoal-border text-ink-secondary disabled:opacity-40"
        >
          <RotateCcw className="w-4 h-4" />
        </button>
      </div>

      {/* Compact round strip: tap a done round to fix its push-up count. */}
      <div className="mt-4 flex flex-wrap gap-1.5">
        {Array.from({ length: total }, (_, i) => {
          const s = sets[i] || {};
          return (
            <div
              key={i}
              className={`flex items-center gap-1 rounded-control px-2 py-1 font-technical text-caption tabular-nums ${
                s.completed ? "bg-charcoal-surface2 text-ink" : "border border-charcoal-border text-ink-faint"
              }`}
            >
              {s.completed && <Check className="w-3 h-3 text-up" strokeWidth={3} />}
              {s.completed ? (
                <>
                  <button type="button" aria-label="Fewer reps" onClick={() => adjustReps(i, -1)}><Minus className="w-3 h-3" /></button>
                  <span>{s.reps}</span>
                  <button type="button" aria-label="More reps" onClick={() => adjustReps(i, 1)}><Plus className="w-3 h-3" /></button>
                </>
              ) : (
                <span>{i + 1}</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
