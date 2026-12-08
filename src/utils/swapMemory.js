/**
 * How a mid-workout exercise swap is remembered, kept pure so it can be tested.
 *
 * user_profiles.exercise_preferences carries:
 *   swaps:       { "Old": "New" }       permanent; the engine substitutes it everywhere
 *   swap_counts: { "Old>>New": n }      how many one-time swaps of that pair so far
 *
 * 'today'  -> nothing changes for the program; the pair's counter goes up, and the
 *             second time the same pair is swapped the caller suggests making it
 *             permanent.
 * 'always' -> the pair is stored as a permanent swap and its counter is cleared.
 */
const norm = (n) => String(n || '').trim().toLowerCase();
export const swapKey = (oldName, newName) => `${norm(oldName)}>>${norm(newName)}`;

export const REPEATS_BEFORE_NUDGE = 2;

/** @returns {{prefs:object, suggestPermanent:boolean}} */
export function applySwapChoice(prefs, oldName, newName, scope) {
  const base = prefs && typeof prefs === 'object' ? prefs : {};
  const swaps = { ...(base.swaps || {}) };
  const counts = { ...(base.swap_counts || {}) };
  const key = swapKey(oldName, newName);

  if (!norm(oldName) || !norm(newName) || norm(oldName) === norm(newName)) {
    return { prefs: base, suggestPermanent: false };
  }

  if (scope === 'always') {
    // One live swap per old exercise; a later choice replaces it.
    for (const k of Object.keys(swaps)) if (norm(k) === norm(oldName)) delete swaps[k];
    swaps[oldName] = newName;
    delete counts[key];
    return { prefs: { ...base, swaps, swap_counts: counts }, suggestPermanent: false };
  }

  counts[key] = (Number(counts[key]) || 0) + 1;
  const alreadyPermanent = Object.entries(swaps).some(([o, n]) => norm(o) === norm(oldName) && norm(n) === norm(newName));
  return {
    prefs: { ...base, swap_counts: counts },
    suggestPermanent: !alreadyPermanent && counts[key] >= REPEATS_BEFORE_NUDGE,
  };
}

/** Undo a permanent swap. */
export function forgetSwap(prefs, oldName) {
  const base = prefs && typeof prefs === 'object' ? prefs : {};
  const swaps = { ...(base.swaps || {}) };
  for (const k of Object.keys(swaps)) if (norm(k) === norm(oldName)) delete swaps[k];
  return { ...base, swaps };
}
