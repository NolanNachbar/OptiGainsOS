// Which meal group opens by default on the Fuel log (goal: ui-density).
// Slot end times (local clock): a meal is "upcoming" until its window closes.
const WINDOWS = [
  ["breakfast", 10 * 60 + 30],
  ["lunch", 15 * 60],
  ["dinner", 21 * 60],
];

export function nextMealType(now = new Date()) {
  const mins = now.getHours() * 60 + now.getMinutes();
  const hit = WINDOWS.find(([, end]) => mins < end);
  return hit ? hit[0] : "snack";
}

const FRESH_MS = 15 * 60 * 1000;

// An entry logged in the last 15 minutes (or still optimistic, no created_at).
export function isFreshEntry(entry, now = Date.now()) {
  if (!entry?.created_at) return true;
  const t = new Date(entry.created_at).getTime();
  return Number.isFinite(t) && now - t < FRESH_MS;
}
