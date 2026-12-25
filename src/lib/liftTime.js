// Per-day lift and run clock, set on the Fuel log. The engine's fuel_timing
// stays the default. A stored time only overrides that day's schedule so the
// meal slots move around the session he actually has.
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const key = (kind, date) => `optigains.${kind}.${date}`;

function read(kind, date) {
  try {
    const v = localStorage.getItem(key(kind, date));
    return HHMM.test(v || "") ? v : "";
  } catch {
    return "";
  }
}

export function liftClock(date) {
  const liftTime = date ? read("liftTime", date) : "";
  const runTime = date ? read("runTime", date) : "";
  const override = (liftTime || runTime)
    ? { ...(liftTime ? { liftTime } : {}), ...(runTime ? { runTime } : {}) }
    : undefined;
  return { liftTime, runTime, override };
}

export function writeLiftClock(date, kind, value) {
  if (!date) return;
  try {
    if (HHMM.test(value || "")) localStorage.setItem(key(kind, date), value);
    else localStorage.removeItem(key(kind, date));
  } catch {
    /* private mode: the clock just won't persist */
  }
}
