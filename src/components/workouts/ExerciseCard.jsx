import { Fragment, useState, useRef, useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Plus, X, AlertTriangle, HelpCircle, Check } from "lucide-react";
import { evaluateSetPerformance } from "@/utils/programProgression";
import { getBetweenSetCoaching } from "@/utils/coachingEngine";
import { getSmartRestDuration } from "@/utils/fatigueManagement";
import { getLibraryNames, getExerciseInfo, inferSetKind } from "@/utils/exerciseLibrary";
import { FAILURE_REASONS, reasonsForExercise, stickingPointReasons, isMissedSet } from "@/config/failureReasons";
import { estimateOneRepMax, isE1rmEligibleSet, previousSetForRow } from "@/utils/exerciseStats";
import { SET_MARKS, SET_MARK_LABEL, SET_MARK_TAG, currentMark, markPatch, isWarmupSet, baseType } from "@/utils/setTypes";

import E1rmSparkModule from "./exercise/E1rmSparkModule";
import LoadWhy from "./exercise/LoadWhy";
import ExerciseVitals from "./exercise/ExerciseVitals";
import ExerciseNotes from "./exercise/ExerciseNotes";
import ReplaceExerciseDialog from "./exercise/ReplaceExerciseDialog";
import ExerciseCuesDialog from "./exercise/ExerciseCuesDialog";
import KeypadSheet from "./exercise/KeypadSheet";
import ExerciseHeader from "./exercise/ExerciseHeader";
import ExerciseCollapsedRow from "./exercise/ExerciseCollapsedRow";
import CircuitCard from "./exercise/CircuitCard";

export default function ExerciseCard({
  exercise,
  exerciseIndex,
  weightUnit,
  onUpdateSet,
  onAddSet,
  onRemoveSet,
  onRemoveExercise,
  onUpdateNotes,
  onUpdateName,
  originalExercise = null,
  lastPerformance = null,
  loadWhy = null,
  programExercise = null, // exercise config from program_workouts
  progressionTargets = null, // from calculateDailyTargets
  onNudge = null, // callback when a nudge is generated
  onStartRestTimer = null, // callback to start the centralized rest timer
  showRIR = true, // whether to show RIR column
  onReplaceExercise = null,
  allExerciseNames = [],
  workoutLogs = [],          // all historical logs for between-set coaching (Phase 3)
  coachingPhase = 1,         // from getCoachingPhase()
  onApplyCoachingSuggestion = null, // (exerciseIndex, setIndex, weight) => void
  liked = false,            // exercise is in exercise_preferences.preferred
  onToggleLike = null,      // () => void ; toggles the like (steers future programming)
  dragHandleProps = null,  // { attributes, listeners } from useSortable, spread onto the drag handle
  showShotList = false,     // "Shot list" toggle state, lifted from the workout page
  shotNote = null,          // recommended-shot text for this exercise, or null if none defined
  // Focused-exercise model (Ledger rebuild): exactly one exercise is "focused"
  // (full rich card — header, vitals, set table, tools); every other exercise
  // in the session renders as a compact one-line row via this same component
  // (same hooks/effects/keys/drag identity — only the JSX branch differs, so
  // switching focus never unmounts/remounts a card mid-interaction). Tapping
  // a compact row calls onFocus to make it the new focused exercise.
  isFocused = true,
  // Live program logger: name lives in the sticky top row, so the card
  // drops its tall title and leads with Target + kebab on one line.
  compactHeader = false,
  onFocus = null,
  // Reorder mode (Ledger rebuild): drag handles are hidden on every row
  // (focused card + compact .nx rows) until explicitly chosen from the
  // kebab, matching the mockup's flush, handle-free rows. Both booleans are
  // lifted to WorkoutDetail since one toggle governs every ExerciseCard.
  reorderMode = false,
  onToggleReorderMode = null,
  // True when this is the last compact row in the "Next" module — suppresses
  // its own bottom rule so the module's rows read as N-1 internal dividers,
  // not N (which would double up against the module container's own edge).
  isLastRow = false,
  // e1RM sparkline data (Ledger rebuild, mockup .mod "e1RM · last N
  // sessions"): [{date, e1rm}] sorted oldest -> newest, from the exact same
  // getExerciseE1rmHistory() used by Lifts.jsx — no separate fetch, no
  // reimplemented eligibility rule. WorkoutDetail computes this ONLY for the
  // focused exercise (it's already loading allWorkoutLogs for the whole
  // page, but running the per-exercise history filter for every compact row
  // too would be wasted work for data nobody sees), so this is null for
  // every non-focused row.
  e1rmHistory = null,
  // Cancel workout / Calculators (Phase A, MF-referenced header rebuild):
  // the header lost its own kebab down to just back/duration/rest/Finish, so
  // these two live in the focused exercise's kebab instead, per Nolan's
  // spec. Only wired on the focused card (WorkoutDetail passes these only to
  // isFocused) — the compact .nx rows' kebab-less rows don't need them.
  onRequestCancelWorkout = null,
  onOpenCalculators = null,
}) {
  const [openMenu, setOpenMenu] = useState(false);
  const [editingNotes, setEditingNotes] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nudgeMessage, setNudgeMessage] = useState(null);
  const confirmedHeavyRef = useRef({});
  const [coachingChip, setCoachingChip] = useState(null); // { message, suggestedWeight, type, targetSetIndex }
  const [showReplaceDialog, setShowReplaceDialog] = useState(false);
  const [customExerciseName, setCustomExerciseName] = useState("");
  const [libNames, setLibNames] = useState([]); // free-exercise-db names, lazy-loaded
  const [showCues, setShowCues] = useState(false);
  const [cuesInfo, setCuesInfo] = useState(undefined); // undefined=loading, null=none, object=loaded
  const menuRef = useRef(null);
  const menuTriggerRef = useRef(null);
  const menuContentRef = useRef(null);
  const [menuStyle, setMenuStyle] = useState({});
  const nudgeTimerRef = useRef(null);
  // Whether the "Notes & cues" kebab item has something worth a dot — a live
  // advisory nudge, a between-set coaching chip, or an on-toggle shot note.
  const hasPendingNotes = !!(nudgeMessage || coachingChip || (showShotList && shotNote));

  // Select the value AND lift the field above the on-screen keyboard. Without the
  // scroll, focusing a bottom-row set input leaves it hidden behind the keyboard.
  // The on-screen keyboard opening fires a visualViewport resize; scroll THEN, so
  // the field lands inside the shrunken (above-keyboard) viewport instead of
  // guessing the animation duration (the old fixed 250ms timeout was flaky and
  // left the input behind the keyboard). Fallback timeout covers desktop / an
  // already-open keyboard where no resize fires.
  const handleInputFocus = (e) => {
    // With the custom keypad the field is never edited through the DOM
    // selection: KeypadSheet owns a `fresh` buffer whose first key replaces the
    // value. Selecting here only painted iOS text-selection handles over the
    // number, so select only on the native-keyboard path.
    if (!useKeypad) e.target.select();
    // Review r4f minor: when the custom keypad sheet is active, its own
    // effect calls scrollActiveIntoView() via requestAnimationFrame once the
    // sheet's real height is published, and that already owns positioning
    // for this field (inputMode="none" means no OS keyboard, so no
    // visualViewport resize ever fires to cancel this function's own
    // fallback timer anyway). Without this guard the two scrolls race: the
    // sheet settles the row correctly, then ~400ms later this fallback fires
    // and re-centers the same field, visibly jiggling the page a second
    // time right after it had already settled.
    if (useKeypad) return;
    const el = e.target;
    const bringIntoView = () => el.scrollIntoView({ block: "center", behavior: "smooth" });
    const vv = window.visualViewport;
    if (vv) {
      const onResize = () => { vv.removeEventListener("resize", onResize); bringIntoView(); };
      vv.addEventListener("resize", onResize);
      // Fallback if no resize fires (keyboard already open, or desktop).
      setTimeout(() => { vv.removeEventListener("resize", onResize); bringIntoView(); }, 400);
    } else {
      setTimeout(bringIntoView, 250);
    }
  };

  const smartRest = getSmartRestDuration(exercise.name);
  const isProgramMode = !!programExercise;
  // Timed holds (planks, hangs, carries) log seconds in place of reps.
  const isHold = (exercise.kind || inferSetKind(exercise.name)) === "hold";

  // Presentation only: the first un-completed set is the "active" set.
  const activeSetIndex = exercise.sets.findIndex((s) => !s.completed);

  // Ledger per-exercise vitals (DESIGN.md dB .vit4): Target / Volume vs last /
  // Best set — all derived from props already in memory (programExercise,
  // progressionTargets, originalExercise, lastPerformance, exercise.sets), so
  // this adds no fetch and can't change offline behavior. Any cell whose data
  // doesn't exist is simply omitted (rendered null below), per spec "only
  // where data exists". The Target cell reuses exactly the same conditional
  // logic as the pre-existing header target line — same data, same rule.
  const vitals = useMemo(() => {
    let target = null;
    if (isProgramMode && progressionTargets) {
      const bits = [];
      if (progressionTargets.workingWeight) bits.push(`${progressionTargets.workingWeight} ${weightUnit}`);
      if (progressionTargets.dailyMin) bits.push(`min ${progressionTargets.dailyMin}`);
      if (bits.length) {
        target = { primary: bits.join(' · '), sub: programExercise?.rir_target ? `RIR ${programExercise.rir_target}` : null };
      }
    } else if (!isProgramMode && originalExercise) {
      const setCount = Array.isArray(originalExercise.sets) ? originalExercise.sets.length : (originalExercise.sets || 3);
      target = { primary: `${setCount} × ${originalExercise.reps || 10}`, sub: null };
    }

    const repsOf = (s) => (isHold ? s.duration_s : s.reps);
    const completedSets = exercise.sets.filter(
      (s) => s.completed && !isWarmupSet(s) && Number(s.weight) > 0 && Number(repsOf(s)) > 0
    );
    const currentVolume = completedSets.reduce((sum, s) => sum + Number(s.weight) * Number(repsOf(s)), 0);
    // Apples-to-apples comparison (coordinator review, r4d/step3): comparing
    // in-progress volume (only the sets done SO FAR) against last session's
    // FULL total made an honest mid-workout state read as "+550%" or a scary
    // negative before the workout was even done. Compare against only the
    // first N sets of last time, N = completedSets.length here, so both
    // sides cover the same amount of work. No last session, or fewer than N
    // sets logged last time (rep scheme not comparable), -> null ("–").
    // getLastExercisePerformance returns EVERY set from that log (weight/reps
    // zeroed, not dropped, for an incomplete set), carrying set_type. Filtering
    // to nonzero weight/reps before slicing keeps a zeroed leftover set from
    // last time from occupying one of the first N slots and silently deflating
    // lastVolume (the "+550%" symptom). Warm-ups are skipped on both sides.
    const lastComparableSets = (lastPerformance?.sets ?? [])
      .filter((s) => !isWarmupSet(s) && Number(s.weight) > 0 && Number(s.reps) > 0)
      .slice(0, completedSets.length);
    const comparable = lastComparableSets.length === completedSets.length;
    const lastVolume = comparable
      ? lastComparableSets.reduce((sum, s) => sum + Number(s.weight || 0) * Number(s.reps || 0), 0)
      : 0;
    // current shows whenever there's real volume so far; deltaPct is null
    // ("–" in the UI) whenever the comparison isn't apples-to-apples
    // (no last session, or fewer comparable sets logged last time).
    const volume = currentVolume > 0
      ? {
          current: Math.round(currentVolume),
          deltaPct: comparable && lastVolume > 0
            ? Math.round(((currentVolume - lastVolume) / lastVolume) * 100)
            : null,
        }
      : null;

    let best = null;
    if (completedSets.length > 0) {
      const bestSet = completedSets.reduce((a, b) => (Number(b.weight) > Number(a.weight) ? b : a));
      best = {
        weight: bestSet.weight,
        reps: repsOf(bestSet),
        e1rm: !isHold && isE1rmEligibleSet(bestSet) ? Math.round(estimateOneRepMax(bestSet.weight, bestSet.reps)) : null,
      };
    }

    if (!target && !volume && !best) return null;
    return { target, volume, best };
  }, [isProgramMode, progressionTargets, programExercise, originalExercise, exercise.sets, isHold, lastPerformance, weightUnit]);

  // e1RM sparkline (mockup .mod "e1RM · last N sessions"): hidden outright
  // with fewer than 2 sessions of history (a single point isn't a trend and
  // the mockup's delta figure would have nothing to compare against).
  // e1rmHistory is already sorted oldest -> newest by getExerciseE1rmHistory.
  const e1rmSpark = useMemo(() => {
    if (!e1rmHistory || e1rmHistory.length < 2) return null;
    const points = e1rmHistory.slice(-8);
    const values = points.map((p) => p.e1rm);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = max - min || 1;
    const w = 200;
    const h = 36;
    const pad = 4;
    const coords = points.map((p, i) => ({
      x: points.length > 1 ? pad + (i / (points.length - 1)) * (w - pad * 2) : w / 2,
      y: h - pad - ((p.e1rm - min) / range) * (h - pad * 2),
    }));
    const path = coords.map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
    const current = Math.round(points[points.length - 1].e1rm);
    const prior = Math.round(points[points.length - 2].e1rm);
    return { coords, path, current, delta: current - prior, count: points.length, w, h };
  }, [e1rmHistory]);

  // Set-grid template (DESIGN.md dB .st) — SET | PREV | LOAD | REPS | (RIR) |
  // E1RM | ✓ | ✕. LOAD/REPS/RIR are real <input>s and ✓/✕ are real buttons,
  // so all five stay 44px (touch-target floor) at every breakpoint; SET (a
  // label) and E1RM (read-only text) are the only tracks allowed to shrink.
  // Measured at 428px viewport: the card's inner content area is 362px once
  // the page's p-4, the card's 1px border, and CardContent's px-4 are
  // subtracted. 22+52(Prev min)+44+44+44+36+44+44 + 7×4px gaps = 358px, so
  // all 8 tracks fit with 4px to spare — no column needs to drop on mobile.
  // Phase A (MF-referenced): dropped the e1RM column entirely, so one fewer
  // track per row — Set | Prev | Weight | Reps | (RIR) | Done | Remove.
  const gridCols = showRIR
    ? "grid grid-cols-[22px_minmax(36px,1fr)_64px_54px_46px_52px_28px] sm:grid-cols-[32px_minmax(64px,1fr)_96px_80px_64px_56px_36px]"
    : "grid grid-cols-[22px_minmax(36px,1fr)_72px_64px_52px_28px] sm:grid-cols-[32px_minmax(64px,1fr)_104px_88px_56px_36px]";

  // Flat raised-gray input (MF-referenced): no border, no per-cell active
  // highlight (the row's own bg-charcoal-surface2 already marks the active
  // row) — just a 1.5px off-white focus outline so keyboard/tap focus is
  // still obvious. cellBase carries everything except bg/text color so the
  // RIR cell below can swap those two for its tint instead.
  const cellBase =
    "h-10 w-full min-w-0 rounded-control text-center font-numeral font-semibold text-emph tabular-nums " +
    "placeholder:text-ink-faint placeholder:font-semibold border-0 touch-manipulation " +
    "focus:outline focus:outline-[1.5px] focus:outline-offset-0 focus:outline-white/90 focus:ring-0";

  // The current set's cells read a step up: taller, ringed, full-ink text, so
  // the row being logged outranks done/upcoming rows at a glance.
  // Active set is the hero: tall, 20px numerals, high-contrast fill.
  const activeCell = '!h-14 !text-[20px] !font-bold !bg-[var(--text-primary)]/[0.08] ring-1 ring-inset ring-ink/50 !text-ink';
  const setCell = (isActive, muted = false) =>
    `${cellBase} bg-charcoal-surface2 ${muted ? 'text-ink-faint' : 'text-ink'}${isActive ? ` ${activeCell}` : ''}`;

  // RIR cell tint (MF scale, design-reference only — our own palette tokens
  // where they exist): 0 = red (failure), 1-2 = amber, 3-4 = green (the
  // trained-to-near-failure sweet spot), 5+ = blue (a lot left in the tank).
  // Tints only this one cell, never the whole row.
  const rirCell = (rirValue, isActive = false) => {
    if (rirValue == null) return `${cellBase} bg-charcoal-surface2 ${isActive ? `text-ink-muted ${activeCell}` : 'text-ink-faint'}`;
    const tint =
      rirValue <= 0 ? 'bg-bad/20 text-bad'
      : rirValue <= 2 ? 'bg-warn/20 text-warn'
      : rirValue <= 4 ? 'bg-leaf/20 text-leaf'
      : 'bg-info/20 text-info';
    return `${cellBase} ${tint}${isActive ? ` ${activeCell}` : ''}`;
  };

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (!openMenu) return;
      const inTrigger = menuTriggerRef.current?.contains(e.target);
      const inMenu = menuContentRef.current?.contains(e.target);
      if (!inTrigger && !inMenu) setOpenMenu(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [openMenu]);

  // The dropdown is portaled to <body> (fixed positioning, flips up if it
  // won't fit below) so it can never be clipped by a scroll container or
  // buried under the sticky logging action bar the way an `absolute`-positioned
  // menu anchored inside the card could be — this is the same pattern
  // combobox.jsx uses for the same class of bug.
  useEffect(() => {
    if (!openMenu || !menuTriggerRef.current) return;
    const MENU_H = 236; // 5 rows max, roughly — used only for the flip decision
    const updatePosition = () => {
      if (!menuTriggerRef.current) return;
      const rect = menuTriggerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const flipUp = spaceBelow < MENU_H && rect.top > spaceBelow;
      setMenuStyle(
        flipUp
          ? { bottom: window.innerHeight - rect.top + 4, right: window.innerWidth - rect.right }
          : { top: rect.bottom + 4, right: window.innerWidth - rect.right }
      );
    };
    let rafId = null;
    const onScroll = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(updatePosition);
    };
    updatePosition();
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", updatePosition);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", updatePosition);
    };
  }, [openMenu]);

  // Clear nudge timer on unmount to prevent setState on unmounted component
  useEffect(() => {
    return () => { if (nudgeTimerRef.current) clearTimeout(nudgeTimerRef.current); };
  }, []);

  // Lazy-load the full exercise library only when the swap dialog opens.
  useEffect(() => {
    if (showReplaceDialog && libNames.length === 0) {
      getLibraryNames().then(setLibNames).catch(() => {});
    }
  }, [showReplaceDialog, libNames.length]);

  // Lazy-load how-to instructions for THIS exercise when the cues dialog opens.
  useEffect(() => {
    if (showCues) {
      setCuesInfo(undefined);
      getExerciseInfo(exercise.name).then((info) => setCuesInfo(info)).catch(() => setCuesInfo(null));
    }
  }, [showCues, exercise.name]);

  // Top sets must carry an RIR: e1RM treats a blank RIR as 0, so an un-RIR'd
  // top single reads as a max effort and stalls load progression. The target
  // is never pre-filled, so completing a blank top set routes to the RIR
  // input instead. RIR 0 is a real value (null-check, not truthiness).
  const [rirRequiredIndex, setRirRequiredIndex] = useState(null);
  // Which row's set-type menu (working / warm-up / drop / failure) is open.
  const [markMenuIndex, setMarkMenuIndex] = useState(null);
  const handleSetCompleted = (setIndex, completed) => {
    const target = exercise.sets[setIndex];
    // Completing a set without touching RIR records an assumed RIR instead of making
    // the athlete type it. The model trains to failure, so the default is 0. A
    // prescribed non-zero RIR is kept only on a top set, where the buffer is an
    // intentional strength choice (a range like "1-2" takes its first value). Flagged
    // rir_assumed so the log can tell a confirmed number from a defaulted one; any
    // edit through handleRirChange clears the flag. A top set with no prescription
    // assumes nothing, so the top-set gate below still applies.
    const prescribedRir = parseFloat(target.rir_target ?? exercise.prescribed?.rir ?? programExercise?.rir_target);
    const assumedRir = completed && showRIR && target.rir == null && target.rpe == null && !isWarmupSet(target)
      ? (baseType(target) === 'top_set' ? prescribedRir : 0)
      : NaN;
    if (Number.isFinite(assumedRir)) {
      onUpdateSet(exerciseIndex, setIndex, 'rir', assumedRir);
      onUpdateSet(exerciseIndex, setIndex, 'rir_assumed', true);
    }
    if (
      completed && showRIR && baseType(target) === 'top_set'
      && !Number.isFinite(assumedRir)
      && target.rir == null && target.rpe == null
    ) {
      setRirRequiredIndex(setIndex);
      if (useKeypad) setActiveField({ setIndex, field: 'rir' });
      else rirInputRefs.current[setIndex]?.focus();
      return;
    }
    // Sweaty-thumb guard (r1-01): a fat-fingered extra digit (1710 for 171)
    // sails past any per-field max and becomes the e1RM/PR/progression
    // baseline the moment the set is marked complete. Catch it here, once,
    // right before it's treated as real data — not in onChange, so typing
    // isn't interrupted mid-entry. Tunable UI threshold, not engine semantics.
    if (completed) {
      const weight = exercise.sets[setIndex]?.weight;
      const lastWeight = lastPerformance?.lastWeight;
      // Once the athlete confirms a heavy weight for this exercise, don't ask
      // again for later sets at or below it (a light last session, or a unit
      // switch, would otherwise nag on every working set). Keyed by name, not
      // card index: cards are keyed by index and a drag-reorder reuses them.
      const confirmedMax = confirmedHeavyRef.current[exercise.name] ?? 0;
      if (
        typeof weight === 'number' && Number.isFinite(weight)
        && typeof lastWeight === 'number' && lastWeight > 0
        && weight > lastWeight * 2
        && weight > confirmedMax
      ) {
        const ok = window.confirm(
          `${weight} ${weightUnit} is much heavier than your last ${lastWeight} ${weightUnit} on this exercise. Save it anyway?`
        );
        if (!ok) return;
        confirmedHeavyRef.current[exercise.name] = weight;
      }
    }

    onUpdateSet(exerciseIndex, setIndex, 'completed', completed);

    // Start rest timer when set is completed
    // BUG FIX: use exercise.rest_seconds first, then program config, then smart default
    if (completed && onStartRestTimer) {
      const restDuration = exercise.rest_seconds || programExercise?.rest_seconds || smartRest;
      onStartRestTimer(restDuration);
    }

    // Evaluate performance if RIR is logged
    if (completed) {
      const set = exercise.sets[setIndex];
      const rir = set.rir ?? set.rpe ?? (Number.isFinite(assumedRir) ? assumedRir : undefined);

      // Program mode nudge
      if (rir != null && programExercise && progressionTargets) {
        const nudge = evaluateSetPerformance(
          programExercise,
          { rir, weight: set.weight, set_type: baseType(set) || 'working', set_number: set.set_number },
          progressionTargets.workingWeight,
          exercise.sets.length
        );
        if (nudge) {
          setNudgeMessage(nudge);
          onNudge?.(nudge);
          if (nudgeTimerRef.current) clearTimeout(nudgeTimerRef.current);
          nudgeTimerRef.current = setTimeout(() => setNudgeMessage(null), 8000);
        }
      }

      // Phase 3 between-set coaching (free workout mode)
      if (rir != null && coachingPhase >= 3 && !programExercise) {
        const chip = getBetweenSetCoaching(
          workoutLogs,
          exercise.name,
          { weight: set.weight, reps: set.reps, rir, set_number: set.set_number ?? setIndex + 1 },
          exercise.sets.length,
          exercise.sets.filter(s => s.completed)
        );
        if (chip) {
          const nextSetIndex = setIndex + 1 < exercise.sets.length ? setIndex + 1 : null;
          setCoachingChip({ ...chip, targetSetIndex: nextSetIndex });
        }
      }
    }
  };

  const handleRirChange = (setIndex, rir) => {
    if (rir != null) setRirRequiredIndex((cur) => (cur === setIndex ? null : cur));
    onUpdateSet(exerciseIndex, setIndex, 'rir', rir);
    if (exercise.sets[setIndex]?.rir_assumed) onUpdateSet(exerciseIndex, setIndex, 'rir_assumed', false);

    const set = exercise.sets[setIndex];

    if (set.completed && programExercise && progressionTargets) {
      const nudge = evaluateSetPerformance(
        programExercise,
        { rir, weight: set.weight, set_type: baseType(set) || 'working', set_number: set.set_number },
        progressionTargets.workingWeight,
        exercise.sets.length
      );
      if (nudge) {
        setNudgeMessage(nudge);
        onNudge?.(nudge);
        if (nudgeTimerRef.current) clearTimeout(nudgeTimerRef.current);
        nudgeTimerRef.current = setTimeout(() => setNudgeMessage(null), 8000);
      }
    }

    // Phase 3 chip triggered when RIR is entered on a completed set in free mode
    if (set.completed && coachingPhase >= 3 && !programExercise) {
      const chip = getBetweenSetCoaching(
        workoutLogs,
        exercise.name,
        { weight: set.weight, reps: set.reps, rir, set_number: set.set_number ?? setIndex + 1 },
        exercise.sets.length,
        exercise.sets.filter(s => s.completed)
      );
      if (chip) {
        const nextSetIndex = setIndex + 1 < exercise.sets.length ? setIndex + 1 : null;
        setCoachingChip({ ...chip, targetSetIndex: nextSetIndex });
      }
    }
  };

  // Shared commit functions (Phase B keypad): the real <input>s' onChange
  // handlers and the custom keypad sheet both call these, so a value typed
  // on a hardware keyboard and a value tapped on the keypad go through the
  // exact same clamp/null/parse rules. Extracted verbatim from the inputs
  // below — same 2000 max clamp on weight, same null-on-empty, same
  // parseInt for reps, RIR still routed through handleRirChange (which
  // fires the program-mode nudge / Phase-3 coaching chip side effects).
  const commitWeight = (setIndex, raw) => {
    let next = raw === "" || raw == null ? null : parseFloat(raw);
    if (Number.isFinite(next) && next > 2000) next = 2000;
    onUpdateSet(exerciseIndex, setIndex, 'weight', Number.isFinite(next) ? next : null);
  };

  const commitReps = (setIndex, raw) => {
    const next = raw === "" || raw == null ? null : parseInt(raw, 10);
    onUpdateSet(
      exerciseIndex,
      setIndex,
      isHold ? 'duration_s' : 'reps',
      Number.isFinite(next) ? next : null
    );
  };

  const commitRir = (setIndex, raw) => {
    const rir = raw === "" || raw == null ? null : parseFloat(raw);
    handleRirChange(setIndex, rir);
  };

  // Phase B keypad: which field is being edited via the custom bottom-sheet
  // keypad (touch/coarse-pointer only; fine pointers keep native inputs and
  // never set this). null when the sheet is closed. Lives here, not in
  // WorkoutDetail, per advisor guidance -- this is the component that owns
  // handleSetCompleted / commitWeight / commitReps / commitRir.
  const [activeField, setActiveField] = useState(null); // { setIndex, field: 'weight'|'reps'|'rir' }

  // Coarse pointer (touch) -> use the custom keypad sheet instead of the
  // native OS keyboard. Read once per mount via matchMedia rather than on
  // every render; a real device doesn't flip from coarse to fine mid-session,
  // and this keeps SSR/test environments (jsdom, no matchMedia) safe via the
  // `?.` + default-false fallback.
  const [useKeypad] = useState(() => {
    try {
      return typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;
    } catch {
      return false;
    }
  });
  // Ref maps (keyed by setIndex) so the keypad's "Next" key can move real
  // DOM focus to the next field -- that focus event is what opens the sheet
  // on that field via the existing onFocus handlers above, so Next doesn't
  // need its own copy of the open logic.
  const weightInputRefs = useRef({});
  const repsInputRefs = useRef({});
  const rirInputRefs = useRef({});

  // Phase B: completing a set from the keypad (RIR-pill tap, or "Done")
  // must NOT call handleSetCompleted in the same synchronous handler that
  // just committed the RIR/weight/reps value -- handleSetCompleted closes
  // over the CURRENT-render's `exercise` prop, which is still the
  // pre-commit value at that point (the parent's setState from commitRir
  // hasn't re-rendered this component yet). Route through a pending index
  // + effect instead: the commit's setState and this setPendingDoneIndex
  // call batch into the same render, so by the time the effect below runs,
  // `exercise` (and the `handleSetCompleted` closure built from it) is
  // fresh -- the native tap-the-checkbox path gets this for free because a
  // whole extra render happens between typing and tapping; this recreates
  // that same ordering for the keypad's one-tap completion path.
  const [pendingDoneIndex, setPendingDoneIndex] = useState(null);
  useEffect(() => {
    if (pendingDoneIndex == null) return;
    // Review r4f MAJOR 1: this effect fires both when a set is being
    // completed for the first time AND when the keypad is just correcting a
    // value (weight/reps/RIR) on a set that's already done -- onDone/pickRir
    // don't distinguish the two, they always route through here. Re-calling
    // handleSetCompleted(true) on an already-completed set re-fires its
    // "completed" branch: onStartRestTimer unconditionally overwrites the
    // rest timer with a fresh full-duration deadline (no guard for one
    // already running), and the weight-typo guard / progression nudge can
    // re-trigger too. If the set is already done, the field's value was
    // already committed by commitWeight/commitReps/commitRir above -- just
    // close out the pending-done gesture without re-running completion.
    if (exercise.sets[pendingDoneIndex]?.completed) {
      setPendingDoneIndex(null);
      return;
    }
    handleSetCompleted(pendingDoneIndex, true);
    setPendingDoneIndex(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingDoneIndex]);

  const fieldRef = (setIndex, field) =>
    field === 'weight' ? weightInputRefs.current[setIndex]
    : field === 'reps' ? repsInputRefs.current[setIndex]
    : rirInputRefs.current[setIndex];

  // Blur the real input before closing so a later tap on it re-fires focus
  // (and re-opens the sheet) instead of landing on an already-focused,
  // silently-inert field -- inputMode="none" means no OS keyboard exists to
  // fall back to.
  const closeKeypad = () => {
    if (activeField) fieldRef(activeField.setIndex, activeField.field)?.blur();
    setActiveField(null);
  };

  // Review r4f minor: when isFocused flips false (auto-advance moved focus
  // elsewhere, or the exercise was removed/reordered out from under it), the
  // compact-row branch below unmounts the keypad sheet's portal, but this
  // component itself stays mounted -- activeField is its own state and
  // survives the switch. If this exercise is re-focused later, the stale
  // activeField reopens the sheet on a field the user never tapped this
  // time. Every OTHER way of leaving a field (tapping another row/chip, the
  // outside-pointerdown listener) already clears it via closeKeypad; this
  // covers the one path that doesn't -- isFocused itself changing.
  useEffect(() => {
    if (!isFocused) setActiveField(null);
  }, [isFocused]);

  // Compact one-line row for every exercise other than the focused one
  // (mockup .nx: "name · target · last time"). Ledger rebuild (coordinator
  // review, r4d/step3): the old version was a boxed bg-charcoal-surface2 rounded-control card with a
  // big gap, an always-visible (usually empty) drag-handle slot, and an
  // empty check circle — heavy for a row that mostly just says "up next".
  // Rebuilt full-bleed and flush: no card chrome, no rounded box, just a 1px
  // rule under each row (the LAST row's rule is suppressed by the caller via
  // isLastRow, matching a module's closing edge instead of doubling it with
  // the module container's own border). Upcoming rows read as plain text;
  // done rows mute to ink-muted with a small check + "done/target" in place
  // of the target string. All hooks above still run every render regardless
  // of isFocused, so toggling focus never changes this component's hook
  // order.
  if (!isFocused) {
    const doneCount = exercise.sets.filter((s) => s.completed).length;
    const totalCount = exercise.sets.length;
    const isDone = totalCount > 0 && doneCount === totalCount;
    const isCircuit = !!(programExercise?.circuit || originalExercise?.circuit);
    const targetText = isCircuit ? `${totalCount} rounds` : (vitals?.target?.primary ?? (totalCount ? `${totalCount} sets` : null));
    const lastTimeText = lastPerformance?.lastWeight
      ? `${lastPerformance.lastWeight}${weightUnit}×${lastPerformance.lastReps}`
      : null;
    return (
      <ExerciseCollapsedRow doneCount={doneCount} dragHandleProps={dragHandleProps} exercise={exercise} exerciseIndex={exerciseIndex} isDone={isDone} isLastRow={isLastRow} lastTimeText={lastTimeText} onFocus={onFocus} reorderMode={reorderMode} targetText={targetText} totalCount={totalCount} />
    );
  }

  // Round-based work (super sets, pyramids): one card with the recipe on top and a
  // round counter, instead of a row per round with the instructions buried below.
  const circuit = programExercise?.circuit || originalExercise?.circuit;
  if (circuit?.steps?.length) {
    return <CircuitCard exercise={exercise} exerciseIndex={exerciseIndex} circuit={circuit} onUpdateSet={onUpdateSet} />;
  }

  return (
    <>
    {/* Full-bleed module per DESIGN.md, matching the Next list below it: 1px
        top/bottom rule, no radius, no shadow. Card applies a border +
        shadow on all four sides (radius was already 0, so that border+shadow
        combo — not radius — is what read as a "rounded, inset card" per the
        coordinator, r4f), so this module now uses a plain div instead of
        Card. */}
    <div className="rise-in bg-charcoal-surface border-t border-b border-charcoal-border">
      <CardHeader className={compactHeader ? "pb-1 pt-1" : "pb-2 pt-4"}>
        <ExerciseHeader leading={compactHeader ? (
          <span className="flex items-baseline gap-2 min-w-0 t-meta">
            <span className="text-ink-muted shrink-0">Target</span>
            <span className="truncate font-numeral tabular-nums text-ink">{vitals?.target?.primary ?? `${exercise.sets.length} sets`}</span>
          </span>
        ) : null} dragHandleProps={dragHandleProps} editingName={editingName} exercise={exercise} exerciseIndex={exerciseIndex} hasPendingNotes={hasPendingNotes} isProgramMode={isProgramMode} liked={liked} menuContentRef={menuContentRef} menuRef={menuRef} menuStyle={menuStyle} menuTriggerRef={menuTriggerRef} onAddSet={onAddSet} onOpenCalculators={onOpenCalculators} onRemoveExercise={onRemoveExercise} onReplaceExercise={onReplaceExercise} onRequestCancelWorkout={onRequestCancelWorkout} onToggleLike={onToggleLike} onToggleReorderMode={onToggleReorderMode} onUpdateName={onUpdateName} openMenu={openMenu} progressionTargets={progressionTargets} reorderMode={reorderMode} setEditingName={setEditingName} setEditingNotes={setEditingNotes} setOpenMenu={setOpenMenu} setShowCues={setShowCues} setShowReplaceDialog={setShowReplaceDialog} />

        {/* Per-exercise icon-button toolbar (Phase A, MF-referenced):
            fast-access variants of items also reachable from the kebab
            above, so the athlete doesn't have to open the menu for the
            three things they'd reach for mid-set. 44px targets, muted
            icons, no labels — required aria-labels carry the meaning.
            Target moved onto this same row (coordinator, r4f) — it used to
            stack as its own two-line block ("TARGET" over "1 × 10") inside
            the vitals grid below, which Nolan specifically dislikes.
            Right-aligned, one line, muted labels + full-contrast values, so
            it reads as a caption on the toolbar rather than its own module
            cell. Volume/Best set stay in the vitals grid below exactly as
            before — they only exist once there's logged data, unlike Target
            which is static program info available from the first render. */}
        {/* The history/swap/notes icon row is gone: all three live in the kebab
            ("Notes & cues", "Replace exercise", "Add notes"), so a free-mode
            card no longer spends a 44px row on four unlabeled controls. */}
        {vitals?.target && !compactHeader && (
        <div className="mt-1 flex items-baseline gap-2 min-w-0">
          <span className="text-micro text-ink-muted shrink-0">Target</span>
          <span className="truncate text-emph font-numeral tabular-nums text-ink">
            {vitals.target.primary}
            {vitals.target.sub && (
              <span className="text-caption text-ink-muted font-normal"> · {vitals.target.sub}</span>
            )}
          </span>
        </div>
        )}
      </CardHeader>
      <CardContent className="pt-0">
        {/* Advisory nudge, between-set coaching chip, and shot-list note all moved
            below the set table (Ledger rebuild, vertical-space budget): they're
            occasional/contextual, not always-there chrome, so they no longer sit
            between the header and the table pushing it toward the fold. The
            set-progress segment strip that used to live here is dropped outright
            — it duplicated the "N/M sets" count already in the page meta line
            above the logger. */}

        {/* e1RM module (mockup .mod "e1RM · last N sessions"): sparkline over
            up to the last 8 sessions plus a hero current-e1RM figure and a
            vs-last-session delta. Hidden entirely below 2 sessions of
            history (e1rmSpark is null in that case). */}
        <E1rmSparkModule e1rmSpark={e1rmSpark} weightUnit={weightUnit} />

        {/* Why this weight: only lines the engine wrote for this lift (load,
            % of e1RM, reps @ RIR, its own notes). Absent data renders nothing. */}
        <LoadWhy loadWhy={loadWhy} lastPerformance={lastPerformance} weightUnit={weightUnit} />

        {/* Column header */}
        <div className={`${gridCols} gap-1 sm:gap-1.5 items-end pb-1 border-b border-charcoal-borderSoft mb-1 text-micro text-ink-muted`}>
          <span className="pl-0.5">Set</span>
          <span>Prev</span>
          <span className="text-center">{weightUnit}</span>
          <span className="text-center">{isHold ? "Sec" : "Reps"}</span>
          {showRIR && (
            <span className="text-center flex items-center justify-center gap-1">
              RIR
              <span className="group relative">
                <HelpCircle className="w-3 h-3 cursor-help" />
                <span className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover:block z-50 w-48 p-2 bg-charcoal-surface2 border border-charcoal-border shadow-lg rounded-control text-ink text-caption font-semibold normal-case tracking-normal text-left">
                  Reps in reserve, 0 to 10. 0 is failure, 2 is two reps left.
                </span>
              </span>
            </span>
          )}
          <span className="text-center">Done</span>
          <span></span>
        </div>

        {/* Set rows */}
        {exercise.sets.map((set, setIndex) => {
          const isActive = !set.completed && setIndex === activeSetIndex;
          // This row's own previous-session set (same position; falls back to
          // the last one). Display + tap-to-copy only; saved data is untouched.
          const prevSet = previousSetForRow(lastPerformance?.sets, exercise.sets, setIndex);
          // Compare against what was PRESCRIBED for this set (working/daily-min
          // weight × the exercise's rep target), not a heavier all-time best — so
          // programmed-lighter sets that hit their target aren't flagged as misses.
          const prescribedWeight = baseType(set) === 'daily_min'
            ? progressionTargets?.dailyMin
            : progressionTargets?.workingWeight;
          // A back-off set's target is its own reps, not the exercise's headline
          // rep_target (the top set's) — comparing a 5-rep back-off against a
          // 3-rep target flags every made set as a miss.
          const prescribedReps = (set.set_label ? Number(set.reps) : parseInt(programExercise?.rep_target)) || 0;
          const missed = isMissedSet(set, { weight: prescribedWeight, reps: prescribedReps });
          // Two tag modes, miss wins: a missed set tags WHY (failure_reason → nutrition +
          // programming); a MADE near-failure set (RIR ≤ 1) tags WHERE it stalled
          // (sticking_point → programming only). Big-3 only for sticking points.
          const rir = set.rir != null ? set.rir : (set.rpe != null ? 10 - set.rpe : null);
          const hardMake = !!set.completed && !missed && rir != null && rir <= 1;
          const tagField = (missed || set.failure_reason) ? 'failure_reason'
            : (hardMake || set.sticking_point) ? 'sticking_point' : null;
          const reasonKeys = tagField === 'failure_reason' ? reasonsForExercise(exercise.name)
            : tagField === 'sticking_point' ? stickingPointReasons(exercise.name) : [];
          // A merged lift (heavy top set, then back-offs) is one exercise whose
          // sets are not all the same prescription. Head each block once so the
          // card reads the way the lift is written, without inventing a second
          // exercise row for the back-offs.
          const blockLabel = set.set_label
            && (setIndex === 0 || exercise.sets[setIndex - 1]?.set_label !== set.set_label)
            ? set.set_label : null;
          return (
          <div key={setIndex}>
            {blockLabel && (
              <div className="pt-2 pb-1 text-micro font-technical font-bold text-ink-faint">
                {blockLabel}
              </div>
            )}
            <div
              className={`${gridCols} gap-1 sm:gap-1.5 items-center tabular-nums transition-colors [transition-timing-function:var(--ease)] duration-base motion-reduce:transition-none ${
                isActive ? 'min-h-[72px] my-1.5 bg-charcoal-surface2 rounded-control -mx-2 px-2 shadow-[inset_3px_0_0_var(--text-primary)]' : set.completed ? 'h-10' : 'h-12'
              } ${!set.completed && !isActive ? 'text-ink-faint' : ''} ${set.completed ? 'opacity-55' : ''}`}
              aria-current={isActive ? 'step' : undefined}
            >
              <button
                type="button"
                onClick={() => setMarkMenuIndex((cur) => (cur === setIndex ? null : setIndex))}
                aria-expanded={markMenuIndex === setIndex}
                aria-label={`Set ${set.set_number}${currentMark(set) ? `, ${SET_MARK_LABEL[currentMark(set)]}` : ''}. Change set type`}
                className={`relative font-numeral tabular-nums text-emph font-semibold pl-0.5 text-left touch-manipulation min-h-[44px] -my-3.5 after:content-[''] after:absolute after:inset-y-0 after:-left-2 after:right-0 ${
                  baseType(set) === 'daily_min' ? 'text-info' : currentMark(set) ? 'text-brand' : (set.completed || isActive) ? 'text-ink' : 'text-ink-faint'
                }`}
              >
                {currentMark(set) ? SET_MARK_TAG[currentMark(set)] : set.set_number}
              </button>
              <button
                type="button"
                disabled={!prevSet}
                onClick={() => {
                  // Tap the previous set to copy it into this row (Hevy-style prefill).
                  onUpdateSet(exerciseIndex, setIndex, 'weight', prevSet.weight);
                  onUpdateSet(exerciseIndex, setIndex, 'reps', prevSet.reps);
                }}
                aria-label={prevSet ? `Previous set ${prevSet.weight} by ${prevSet.reps}, tap to use` : 'No previous set'}
                className="font-numeral text-caption text-ink-muted pr-1 text-left tabular-nums disabled:cursor-default enabled:active:text-brand min-h-[44px] min-w-0 max-w-full overflow-hidden -my-3.5 flex items-center"
              >
                <span className="min-w-0 truncate whitespace-nowrap">{prevSet ? `${prevSet.weight}×${prevSet.reps}` : '—'}</span>
              </button>
              <div className="relative min-w-0">
                <input
                  ref={(el) => { weightInputRefs.current[setIndex] = el; }}
                  type="number"
                  // Phase B: on a coarse pointer (touch), the keypad sheet
                  // opens on focus and owns entry, so the native OS number
                  // pad is suppressed (inputMode="none"). Fine pointers
                  // (mouse/trackpad, i.e. desktop) keep the native numeric
                  // keyboard behavior. The input stays a real, editable
                  // <input> either way -- never readOnly -- so Playwright's
                  // fill() and a hardware keyboard both still work unchanged.
                  inputMode={useKeypad ? "none" : "decimal"}
                  aria-label={`Set ${set.set_number} weight in ${weightUnit}`}
                  // `?? ""`, not `|| ""`: a logged 0 is a real load (every
                  // bodyweight movement) and `||` blanked the field out from
                  // under him. And an empty field means empty, not zero — with
                  // `|| 0` the box refilled itself with "0" the instant it was
                  // cleared, so a mistyped weight could not be deleted, only
                  // typed over, and the RIR input three rows down had the
                  // null-on-empty handling this one was missing.
                  value={set.weight ?? ""}
                  onChange={(e) => commitWeight(setIndex, e.target.value)}
                  onFocus={(e) => {
                    handleInputFocus(e);
                    if (useKeypad) setActiveField({ setIndex, field: 'weight' });
                  }}
                  placeholder={
                    isProgramMode && baseType(set) === 'daily_min' && progressionTargets?.dailyMin
                      ? String(progressionTargets.dailyMin)
                      : isProgramMode && progressionTargets?.workingWeight
                      ? String(progressionTargets.workingWeight)
                      : lastPerformance?.lastWeight
                      ? String(lastPerformance.lastWeight)
                      : "0"
                  }
                  min="0"
                  // A fat-fingered extra digit (2255 for 225) is indistinguishable
                  // from a real lift downstream: it becomes the e1RM, the PR, and
                  // the progression baseline. 2000 is far above anything human and
                  // still catches the common slip. Enforced for real in onChange above.
                  max="2000"
                  step="2.5"
                  className={setCell(isActive, !set.completed && !isActive)}
                />
                {/* Ledger "+5" up-delta (DESIGN.md .up, gain-green): a completed set
                    that beats the last logged weight for this exercise. Absolutely
                    positioned + pointer-events-none so it never shrinks the input's
                    44px hit area or intercepts the tap. */}
                {set.completed && lastPerformance?.lastWeight != null && Number(set.weight) > Number(lastPerformance.lastWeight) && (
                  <span className="pointer-events-none absolute -top-1 -right-0.5 font-technical text-caption font-bold text-leaf bg-[var(--color-bg)] px-0.5 rounded">
                    +{Math.round(Number(set.weight) - Number(lastPerformance.lastWeight))}
                  </span>
                )}
              </div>
              <input
                ref={(el) => { repsInputRefs.current[setIndex] = el; }}
                type="number"
                inputMode={useKeypad ? "none" : "numeric"}
                aria-label={isHold ? `Set ${set.set_number} hold seconds` : `Set ${set.set_number} reps`}
                value={(isHold ? set.duration_s : set.reps) ?? ""}
                onChange={(e) => commitReps(setIndex, e.target.value)}
                onFocus={(e) => {
                  handleInputFocus(e);
                  if (useKeypad) setActiveField({ setIndex, field: 'reps' });
                }}
                placeholder={isHold ? String(parseInt(programExercise?.rep_target, 10) || 60) : (lastPerformance?.lastReps ? String(lastPerformance.lastReps) : "0")}
                min="0"
                // Holds are seconds, reps are reps, so the ceiling differs: an
                // hour-long plank and a 500-rep set are both absurd, and either
                // number wrecks the volume totals it feeds.
                max={isHold ? "3600" : "500"}
                className={setCell(isActive, !set.completed && !isActive)}
              />
              {showRIR && (
                <input
                  ref={(el) => { rirInputRefs.current[setIndex] = el; }}
                  type="number"
                  inputMode={useKeypad ? "none" : "decimal"}
                  aria-label={`Set ${set.set_number} reps in reserve`}
                  value={(set.rir != null ? set.rir : (set.rpe != null ? 10 - set.rpe : null)) ?? ""}
                  onChange={(e) => commitRir(setIndex, e.target.value)}
                  onFocus={(e) => {
                    handleInputFocus(e);
                    if (useKeypad) setActiveField({ setIndex, field: 'rir' });
                  }}
                  placeholder={String(baseType(set) === 'top_set' ? (set.rir_target ?? exercise.prescribed?.rir ?? "--") : 0)}
                  min="0"
                  max="10"
                  step="0.5"
                  className={`${rirCell(set.rir != null ? set.rir : (set.rpe != null ? 10 - set.rpe : null), isActive)}${set.rir_assumed ? ' opacity-60' : ''}`}
                />
              )}
              <button
                type="button"
                role="checkbox"
                aria-checked={set.completed}
                aria-label={`Mark set ${set.set_number} ${set.completed ? 'incomplete' : 'complete'}`}
                onClick={() => handleSetCompleted(setIndex, !set.completed)}
                className="group min-h-tap min-w-tap w-full flex items-center justify-center touch-manipulation"
              >
                {/* Rounded-square fill (MF-referenced), not a circle: full
                    gain-green fill + dark check when done, bordered when not. */}
                <span className={`w-9 h-9 rounded-control flex items-center justify-center transition-[transform,background-color,border-color] duration-fast ease-out group-active:scale-[0.94] motion-reduce:transition-none motion-reduce:group-active:scale-100 ${
                  set.completed
                    ? 'bg-ink text-charcoal'
                    : isActive
                    ? '!w-12 !h-12 border-2 border-ink bg-ink/10 text-ink'
                    : 'border border-charcoal-border bg-charcoal-surface2 text-ink-faint hover:border-ink-muted hover:text-ink'
                }`}>
                  <Check className="w-4 h-4" strokeWidth={3} />
                </span>
              </button>
              <button
                type="button"
                aria-label={`Remove set ${set.set_number}`}
                onClick={() => onRemoveSet(exerciseIndex, setIndex)}
                // ml gap keeps delete (✕) off the completion check's (✓) edge so a
                // confirm-set tap doesn't sit one stray thumb from deleting the set.
                // Ghost, smaller glyph pushed to the far edge: the check is
                // the row's primary, remove is a quiet escape hatch.
                className="min-h-[44px] w-full flex items-center justify-end pr-0.5 text-ink-faint/50 hover:text-bad focus-visible:text-bad touch-manipulation"
              >
                <X className="w-3.5 h-3.5" strokeWidth={2} />
              </button>
            </div>

            {markMenuIndex === setIndex && (
              <div role="group" aria-label={`Set ${set.set_number} type`} className="flex gap-1.5 pb-1.5 pl-0.5">
                {['working', ...SET_MARKS].map((m) => {
                  const on = (currentMark(set) || 'working') === m;
                  return (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={on}
                      onClick={() => {
                        const patch = markPatch(set, m);
                        onUpdateSet(exerciseIndex, setIndex, 'set_type', patch.set_type);
                        onUpdateSet(exerciseIndex, setIndex, 'set_type_base', patch.set_type_base);
                        setMarkMenuIndex(null);
                      }}
                      className={`min-h-[36px] px-2.5 rounded-control text-caption font-bold touch-manipulation ${
                        on ? 'bg-brand/20 text-brand' : 'bg-charcoal-surface2 text-ink-muted'
                      }`}
                    >
                      {SET_MARK_LABEL[m]}
                    </button>
                  );
                })}
              </div>
            )}

            {rirRequiredIndex === setIndex && !set.completed && set.rir == null && (
              <div role="alert" className="pb-1.5 pl-0.5 text-caption font-semibold text-warn">
                RIR required on top sets
              </div>
            )}

            {/* Tag capture. failure_reason (miss): WHY it fell short — technical reasons
                route to programming, "out of gas" eases the cut. sticking_point (made,
                RIR ≤ 1): WHERE it stalled, programming only, never the cut signal. */}
            {reasonKeys.length > 0 && tagField && (
              <div className="flex flex-wrap items-center gap-1.5 pb-2 pl-0.5 -mt-0.5">
                <span className={`inline-flex items-center gap-1 text-micro ${
                  tagField === 'failure_reason' ? 'text-warn' : 'text-info'
                }`}>
                  <AlertTriangle className="w-3 h-3" />
                  {tagField === 'failure_reason' ? 'Missed, why?' : 'Where did it stall?'}
                </span>
                {reasonKeys.map((rk, ri) => {
                  const sel = set[tagField] === rk;
                  // Lift-specific keys (where on the bar path) come first; the first
                  // universal key (how it failed) starts a second row.
                  const startsHow = !FAILURE_REASONS[rk]?.lifts && ri > 0
                    && !!FAILURE_REASONS[reasonKeys[ri - 1]]?.lifts;
                  return (
                    <Fragment key={rk}>
                    {startsHow && <span className="basis-full h-0" aria-hidden="true" />}
                    <button
                      type="button"
                      onClick={() => onUpdateSet(exerciseIndex, setIndex, tagField, sel ? null : rk)}
                      className={`text-caption font-semibold rounded-full px-2.5 py-1 border transition-colors ${
                        sel
                          ? 'bg-brand/[0.16] border-brand/40 text-brand'
                          : 'border-charcoal-border text-ink-muted hover:border-brand/30 hover:text-ink'
                      }`}
                    >
                      {FAILURE_REASONS[rk]?.label || rk}
                    </button>
                    </Fragment>
                  );
                })}
                {/* Free text on "Other": let the athlete type WHY when no bucket fits. */}
                {tagField === 'failure_reason' && set.failure_reason === 'other' && (
                  <input
                    type="text"
                    value={set.failure_note || ""}
                    onChange={(e) => onUpdateSet(exerciseIndex, setIndex, 'failure_note', e.target.value)}
                    onFocus={handleInputFocus}
                    placeholder="What happened?"
                    aria-label={`Set ${set.set_number} — what happened`}
                    className="w-full mt-1 text-caption rounded-control px-2.5 py-1.5 bg-transparent border border-charcoal-border text-ink placeholder:text-ink-faint focus:border-brand/50 focus:outline-none touch-manipulation"
                  />
                )}
              </div>
            )}
          </div>
          );
        })}
        <Button
          variant="ghost"
          onClick={() => onAddSet(exerciseIndex)}
          className="mt-2 text-brand min-h-[44px]"
        >
          <Plus className="w-4 h-4 mr-1" />
          Add set
        </Button>

        {/* Volume / Best set sit BELOW the set table now. They only exist once a
            set is logged, so rendering them above the table made the first tick
            shove the row being edited down by ~150px mid-set. */}
        {/* Per-exercise vitals (DESIGN.md dB .vit4): Volume vs last / Best
            set. Only rendered cells with real data; the row itself is
            skipped entirely when there's nothing to show. Target used to
            live here as a third stacked cell ("TARGET" over "1 × 10") —
            moved up onto the icon-toolbar row above (coordinator, r4f:
            Nolan dislikes vertical stacking, and Target is static program
            info that's available before there's any set data, unlike these
            two, which appear only once the athlete has actually logged
            something). vitals.target itself is unchanged (still computed
            above) — only where it renders moved. */}
        <ExerciseVitals vitals={vitals} weightUnit={weightUnit} />

        {/* Advisory nudge, between-set coaching chip, and the shot-list note
            do NOT render inline here any more (Phase A: "none of them sit in
            the main flow"). They now render inside the "Notes & cues" kebab
            dialog (below, shared with the how-to instructions) via
            hasPendingNotes / the dialog body. A completed set that fires a
            nudge or coaching chip auto-opens that dialog once (see the
            useEffect beside showCues) so the feedback isn't silently lost
            behind a menu tap, without giving it permanent layout space. */}

        <ExerciseNotes editingNotes={editingNotes} setEditingNotes={setEditingNotes} exercise={exercise} exerciseIndex={exerciseIndex} onUpdateNotes={onUpdateNotes} originalExercise={originalExercise} />
      </CardContent>
    </div>

    {/* Replace exercise dialog (triggered from menu) */}
    <ReplaceExerciseDialog showReplaceDialog={showReplaceDialog} setShowReplaceDialog={setShowReplaceDialog} exercise={exercise} customExerciseName={customExerciseName} setCustomExerciseName={setCustomExerciseName} allExerciseNames={allExerciseNames} libNames={libNames} onReplaceExercise={onReplaceExercise} />

    {/* Notes & cues — advisory nudge, between-set coaching chip, the
        on-toggle shot note, and how-to instructions from the free-exercise-db
        library, all in one kebab-triggered dialog (Phase A: none of these
        sit in the main logging flow; the kebab dot signals when the first
        three have something live). */}
    <ExerciseCuesDialog showCues={showCues} setShowCues={setShowCues} exercise={exercise} exerciseIndex={exerciseIndex} cuesInfo={cuesInfo} nudgeMessage={nudgeMessage} setNudgeMessage={setNudgeMessage} coachingChip={coachingChip} setCoachingChip={setCoachingChip} onApplyCoachingSuggestion={onApplyCoachingSuggestion} showShotList={showShotList} shotNote={shotNote} />

    {/* Phase B custom keypad (Ledger-styled bottom sheet). A plain
        createPortal div, NOT the shared Dialog/Sheet primitive: Radix's
        modal mode aria-hides and sets pointer-events:none on the rest of
        the page, which would break the "Mark set N" checkbox and the
        Playwright locators that click it. Mounted only while a field on
        THIS exercise is active. */}
    {activeField && createPortal(
      <KeypadSheet
        activeField={activeField}
        exercise={exercise}
        weightUnit={weightUnit}
        isHold={isHold}
        showRIR={showRIR}
        rirRequired={rirRequiredIndex === activeField.setIndex}
        lastPerformance={lastPerformance}
        commitWeight={commitWeight}
        commitReps={commitReps}
        commitRir={commitRir}
        onClose={closeKeypad}
        onDone={(setIndex) => {
          // Close FIRST, then complete the set -- otherwise the weight-typo
          // guard's window.confirm() renders underneath the sheet. Route
          // through pendingDoneIndex (see above) rather than calling
          // handleSetCompleted directly, so it sees this tick's committed
          // value, not the pre-commit one.
          closeKeypad();
          setPendingDoneIndex(setIndex);
        }}
        focusField={(field) => fieldRef(activeField.setIndex, field)?.focus()}
        scrollActiveIntoView={() =>
          fieldRef(activeField.setIndex, activeField.field)?.scrollIntoView({ block: "end", behavior: "smooth" })
        }
      />,
      document.body
    )}
  </>
  );
}

