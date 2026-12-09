import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import data from "@/data/avProtocol.json";
import AvProtocolCard from "./AvProtocolCard";
import { storageKey, saveDay, loadDay, toggleId } from "@/hooks/useAvProtocol";

const DATE = "2026-12-08";
const memStore = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
};
const html = () => renderToString(createElement(AvProtocolCard, { date: DATE })).replace(/<!-- -->/g, "");
const daily = data.items.filter((i) => i.checklist?.when === "daily" && i.domain !== "avoid");

describe("AvProtocolCard", () => {
  beforeEach(() => { globalThis.localStorage = memStore(); });
  afterEach(() => { delete globalThis.localStorage; });

  it("renders group headers with counts and opens only the daily group", () => {
    const out = html();
    expect(out).toMatch(/AV Protocol/);
    expect(out).toMatch(/Wake/);
    expect(out).toMatch(/Bed/);
    expect(out).toMatch(/Daily/);
    expect(out).toContain(daily[0].checklist.label.replace(/'/g, "&#x27;").replace(/&/g, "&amp;"));
    const wake = data.items.find((i) => i.checklist?.when === "wake" && i.domain !== "avoid");
    expect(out).not.toContain(wake.checklist.label.replace(/'/g, "&#x27;").replace(/&/g, "&amp;"));
  });

  it("keeps the avoid list collapsed", () => {
    const out = html();
    expect(out).toMatch(/Avoid list/);
    const av = data.items.find((i) => i.domain === "avoid" && i.checklist);
    expect(out).not.toContain(av.checklist.label.replace(/'/g, "&#x27;").replace(/&/g, "&amp;"));
  });

  it("checks an item and the state persists", () => {
    const id = daily[0].id;
    expect(html()).toMatch(/aria-checked="false"/);
    const next = toggleId(loadDay(globalThis.localStorage, DATE), id);
    saveDay(globalThis.localStorage, DATE, next);
    expect(globalThis.localStorage.getItem(storageKey(DATE))).toContain(id);
    const out = html();
    expect(out).toMatch(/aria-checked="true"/);
    expect(out).toMatch(new RegExp(`1/${data.items.filter((i) => i.checklist && i.domain !== "avoid").length}`));
  });
});
