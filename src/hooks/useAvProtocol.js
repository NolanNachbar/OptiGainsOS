// Aesthetic Villain protocol checklist state. One localStorage key per day
// (av-protocol:<yyyy-mm-dd>) holding {itemId: true}. Pure functions are exported
// so they are unit-testable without a DOM; the hook is a thin wrapper.

import { useState, useCallback, useMemo } from "react";
import data from "@/data/avProtocol.json";

export const WHEN_ORDER = ["wake", "morning", "pre", "intra", "post", "evening", "bed", "daily"];
export const WHEN_LABEL = {
  wake: "Wake", morning: "Morning", pre: "Pre-workout", intra: "Intra-workout",
  post: "Post-workout", evening: "Evening", bed: "Bed", daily: "Daily",
};

export const storageKey = (date) => `av-protocol:${date}`;

export function parseDay(raw) {
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter(([, x]) => x === true));
  } catch {
    return {};
  }
}

export function toggleId(state, id) {
  const next = { ...state };
  if (next[id]) delete next[id];
  else next[id] = true;
  return next;
}

export function loadDay(storage, date) {
  try {
    return parseDay(storage?.getItem(storageKey(date)));
  } catch {
    return {};
  }
}

export function saveDay(storage, date, state) {
  try {
    storage?.setItem(storageKey(date), JSON.stringify(state));
  } catch {
    /* storage blocked: state stays in memory for the session */
  }
}

export function progress(items, state) {
  return { done: items.filter((i) => state[i.id]).length, total: items.length };
}

// Checklist items grouped by `when` in day order; domain 'avoid' goes to its own list.
export function groupChecklist(items) {
  const list = items.filter((i) => i.checklist);
  const avoid = list.filter((i) => i.domain === "avoid");
  const rest = list.filter((i) => i.domain !== "avoid");
  const groups = WHEN_ORDER
    .map((when) => ({ when, items: rest.filter((i) => i.checklist.when === when) }))
    .filter((g) => g.items.length);
  return { groups, avoid };
}

export const AV_GROUPED = groupChecklist(data.items);

const browserStorage = () => (typeof localStorage !== "undefined" ? localStorage : undefined);

export function useAvProtocol(date) {
  const [byDate, setByDate] = useState(() => ({ [date]: loadDay(browserStorage(), date) }));
  const checked = byDate[date] ?? loadDay(browserStorage(), date);

  const toggle = useCallback((id) => {
    setByDate((prev) => {
      const next = toggleId(prev[date] ?? loadDay(browserStorage(), date), id);
      saveDay(browserStorage(), date, next);
      return { ...prev, [date]: next };
    });
  }, [date]);

  const grouped = useMemo(() => AV_GROUPED, []);
  return { checked, toggle, ...grouped };
}
