import { describe, it, expect } from "vitest";
import data from "@/data/avProtocol.json";
import {
  storageKey, parseDay, toggleId, groupChecklist, WHEN_ORDER, loadDay, saveDay, progress,
} from "./useAvProtocol";

const memStore = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), _m: m };
};

describe("useAvProtocol pure functions", () => {
  it("keys state per day", () => {
    expect(storageKey("2026-12-08")).toBe("av-protocol:2026-12-08");
  });

  it("parseDay tolerates junk", () => {
    expect(parseDay(null)).toEqual({});
    expect(parseDay("{bad")).toEqual({});
    expect(parseDay('["x"]')).toEqual({});
    expect(parseDay('{"a":true,"b":false}')).toEqual({ a: true });
  });

  it("toggleId flips without mutating", () => {
    const a = {};
    const b = toggleId(a, "x");
    expect(b).toEqual({ x: true });
    expect(a).toEqual({});
    expect(toggleId(b, "x")).toEqual({});
  });

  it("saves and loads a day and keeps days separate", () => {
    const s = memStore();
    saveDay(s, "2026-12-08", { x: true });
    expect(loadDay(s, "2026-12-08")).toEqual({ x: true });
    expect(loadDay(s, "2026-12-09")).toEqual({});
    expect(loadDay(undefined, "2026-12-08")).toEqual({});
  });

  it("groups checklist items by when, avoid items split out", () => {
    const g = groupChecklist(data.items);
    expect(g.groups.map((x) => x.when)).toEqual(WHEN_ORDER.filter((w) => g.groups.some((x) => x.when === w)));
    expect(g.groups.find((x) => x.when === "daily")).toBeTruthy();
    expect(g.avoid.length).toBeGreaterThan(0);
    expect(g.groups.flatMap((x) => x.items).every((i) => i.domain !== "avoid")).toBe(true);
    const total = data.items.filter((i) => i.checklist).length;
    expect(g.groups.flatMap((x) => x.items).length + g.avoid.length).toBe(total);
  });

  it("progress counts checked items among the given ones", () => {
    expect(progress([{ id: "a" }, { id: "b" }], { a: true, z: true })).toEqual({ done: 1, total: 2 });
  });
});
