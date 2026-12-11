/**
 * Standardize a hand-typed exercise name so "pushups", "push ups" and "Push-ups"
 * all save as one exercise. Typed at the gym, names drift in case, spacing,
 * hyphens and plurals, which splits history and breaks progression autofill.
 *
 * Match order (comparison ignores case, spaces, hyphens, punctuation and a
 * trailing plural "s"):
 *   1. the spelling he already uses most in his own logs / program
 *   2. the app's exercise catalog and exercise DB
 *   3. otherwise tidy it: canon() title case, plus hyphens on push-up, pull-up,
 *      chin-up, sit-up, step-up.
 */
import catalog from "@/data/exerciseCatalog.json";
import { EXERCISE_DB } from "@/ml/exerciseDB";
import { canon } from "@/utils/exerciseCatalog";

/** Comparison key: "Push-ups" / "push ups" / "PUSHUP" -> "pushup". */
export const squashName = (name) => {
  const k = String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  return k.length > 3 && k.endsWith("s") && !k.endsWith("ss") ? k.slice(0, -1) : k;
};

const HYPHENATE = /\b(push|pull|chin|sit|step)[\s-]*(ups?)\b/gi;

/** Fallback formatting for a name nothing matched. */
export const tidyName = (name) => {
  const c = canon(name);
  if (!c) return "";
  return c.replace(HYPHENATE, (_, a, b) => `${a}-${b.toLowerCase()}`);
};

const referenceNames = () => [
  ...Object.keys(catalog.exercises || {}),
  ...Object.values(catalog.aliases || {}),
  ...EXERCISE_DB.map((e) => e.name),
];

/**
 * Build a lookup from squash key to preferred spelling. `ownNames` (his logged /
 * programmed names, repeats allowed) win by frequency over the reference lists.
 */
export const buildNameIndex = (ownNames = []) => {
  const counts = new Map();
  for (const n of ownNames) {
    const name = String(n || "").trim();
    if (!name) continue;
    const key = squashName(name);
    const byName = counts.get(key) || new Map();
    byName.set(name, (byName.get(name) || 0) + 1);
    counts.set(key, byName);
  }
  const index = new Map();
  for (const n of referenceNames()) {
    const key = squashName(n);
    if (!index.has(key)) index.set(key, n);
  }
  for (const [key, byName] of counts) {
    const best = [...byName.entries()].sort((a, b) => b[1] - a[1])[0][0];
    index.set(key, best);
  }
  return index;
};

export const standardizeExerciseName = (name, index = buildNameIndex()) => {
  const raw = String(name || "").trim();
  if (!raw) return raw;
  return index.get(squashName(raw)) || tidyName(raw);
};

/** Names in a list of logs ({exercises:[{name}]}) or program rows, with repeats. */
export const namesFromRows = (rows) =>
  (rows || []).flatMap((r) => (r?.exercises || []).map((e) => e?.name)).filter(Boolean);

/** Standardize every exercise name in an exercises array (returns a new array). */
export const standardizeExercises = (exercises, index) =>
  Array.isArray(exercises)
    ? exercises.map((e) => (e && e.name ? { ...e, name: standardizeExerciseName(e.name, index) } : e))
    : exercises;
