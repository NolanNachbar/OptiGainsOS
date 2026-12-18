import { useEffect, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Camera, Plus, MoreHorizontal, LineChart } from "lucide-react";
import { format } from "date-fns";
import { getTodayString } from "@/utils/dateUtils";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/system";

const ICON_BTN = "flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg text-ink-muted hover:text-ink hover:bg-charcoal-surface transition-colors duration-200 [transition-timing-function:var(--ease)]";

// Secondary actions live behind one quiet "More actions" button.
function OverflowMenu({ items }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onDown); window.removeEventListener("keydown", onKey); };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-label="More actions" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={ICON_BTN}>
        <MoreHorizontal className="w-[18px] h-[18px]" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full mt-1 z-30 min-w-[200px] py-1 rounded-control border border-charcoal-border bg-[var(--sheet-bg)] shadow-elev-3">
          {items.map(({ key, label, onClick }) => (
            <button
              key={key}
              type="button"
              role="menuitem"
              onClick={() => { setOpen(false); onClick(); }}
              className="w-full text-left px-s-3 min-h-[44px] t-body text-ink-secondary hover:text-ink hover:bg-charcoal-surface2/60"
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Sticky Fuel header, shared by Log / Timing / Week: day nav, remaining kcal as
// the hero, three thin macro bars, one primary Log food. Everything else sits
// behind "Trends & goals" (sheet) or the overflow menu.
export default function TrackerDateBar({ totals, targets, changeDate, isViewingToday, resetForm, selectedDate, setSelectedDate, setShowAddDialog, setShowBarcodeScanner, showAddDialog, fuelNutritionView, setFuelNutritionViewPersist, onOpenSheet, menuItems }) {
  const isToday = selectedDate === getTodayString();
  const calsGoal = targets?.calories || 0;
  const calsEaten = totals?.calories || 0;
  const showRemaining = isToday && fuelNutritionView === "remaining";
  const left = calsGoal > 0 ? Math.round(calsGoal - calsEaten) : null;
  const macros = [
    { label: "Protein", consumed: totals?.protein || 0, goal: targets?.protein, hue: "var(--hue-coral)" },
    { label: "Carbs", consumed: totals?.carbs || 0, goal: targets?.carbs, hue: "var(--hue-blue)" },
    { label: "Fat", consumed: totals?.fats || 0, goal: targets?.fats, hue: "var(--hue-yellow)" },
  ];
  return (
    <div className="sticky top-[var(--layout-header-height,0px)] z-20 border-b border-charcoal-border bg-charcoal">
      <div className="max-w-[760px] mx-auto px-4 sm:px-6 py-s-2 space-y-s-2">
        <div className="flex items-center justify-between gap-s-2">
          <div className="flex items-center gap-0.5">
            <button onClick={() => changeDate(-1)} aria-label="Previous day" className={`${ICON_BTN} w-11 h-11`}>
              <ChevronLeft className="w-4 h-4" />
            </button>
            {/* Native date picker is the invisible top layer of the pill. */}
            <label className="relative flex items-center h-11 px-3 glass-inset cursor-pointer">
              {isViewingToday && <CalendarDays className="w-4 h-4 text-ink-secondary lg:hidden" aria-hidden="true" />}
              <span className={`font-technical tabular-nums t-body font-semibold text-ink${isViewingToday ? " max-lg:sr-only" : ""}`}>
                {format(new Date(selectedDate + 'T00:00:00'), 'EEE, MMM d')}
              </span>
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                aria-label="Select date"
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
            </label>
            <button onClick={() => changeDate(1)} aria-label="Next day" className={`${ICON_BTN} w-11 h-11`}>
              <ChevronRight className="w-4 h-4" />
            </button>
            {!isViewingToday && (
              <button
                onClick={() => setSelectedDate(getTodayString())}
                className="t-meta font-semibold text-ink-secondary hover:text-ink px-2 h-11 flex items-center"
              >
                Today
              </button>
            )}
          </div>
          <div className="flex items-center gap-0.5">
            {/* Accessible name keeps "Templates, recipes" (e2e entry to the library). */}
            <button
              type="button"
              onClick={onOpenSheet}
              aria-label="Trends & goals: Templates, recipes & ideas"
              className={`${ICON_BTN} max-sm:hidden gap-1.5 px-2 t-meta font-semibold`}
            >
              <LineChart className="w-[18px] h-[18px]" aria-hidden="true" />
              <span className="hidden md:inline">Trends &amp; goals</span>
            </button>
            {/* Hidden while the Add dialog is open so its own scan/submit
                controls (same names) never collide. */}
            {!showAddDialog && (
              <button
                type="button"
                onClick={() => { resetForm(); setShowAddDialog(true); setShowBarcodeScanner(true); }}
                aria-label="Scan barcode"
                title="Scan a barcode"
                className={`${ICON_BTN} max-[380px]:hidden`}
              >
                <Camera className="w-[18px] h-[18px]" />
              </button>
            )}
            <OverflowMenu items={menuItems} />
            {!showAddDialog && (
              <Button
                variant="volt"
                size="lg"
                onClick={() => { resetForm(); setShowAddDialog(true); }}
                aria-label="Add Food"
                className="ml-1 max-sm:px-3"
              >
                <Plus className="w-4 h-4" />
                <span>Log<span className="max-[400px]:hidden"> food</span></span>
              </Button>
            )}
          </div>
        </div>

        {calsGoal > 0 && (
          <div data-tutorial="nutrition-rings" className="flex flex-wrap items-center gap-x-s-4 gap-y-s-2">
            <div className="flex items-baseline gap-1.5 min-w-0" aria-live="polite">
              {showRemaining ? (
                <>
                  <span className="font-technical t-metric leading-none text-ink">{Math.abs(left).toLocaleString()}</span>
                  <span className="t-meta text-ink-muted">kcal {left < 0 ? 'over' : 'left'}</span>
                </>
              ) : (
                <>
                  <span className="font-technical t-metric leading-none text-ink">{`${Math.round(calsEaten).toLocaleString()}/${Math.round(calsGoal).toLocaleString()}`}</span>
                  <span className="t-meta text-ink-muted">kcal</span>
                </>
              )}
            </div>
            <button
              type="button"
              onClick={onOpenSheet}
              aria-label="Trends & goals: Templates, recipes & ideas"
              className={`${ICON_BTN} sm:hidden ml-auto`}
            >
              <LineChart className="w-[18px] h-[18px]" aria-hidden="true" />
            </button>
            {isToday && (
              <SegmentedControl
                options={[{ value: "remaining", label: "Remaining" }, { value: "consumed", label: "Consumed" }]}
                value={fuelNutritionView}
                onChange={setFuelNutritionViewPersist}
                size="sm"
                className="sm:ml-auto sm:order-last inline-flex shrink-0 [&_button]:min-h-[36px] [&_button]:px-2.5"
              />
            )}
            <div className="basis-full sm:basis-auto sm:flex-1 grid grid-cols-3 gap-s-3 min-w-0">
              {macros.map((m) => {
                const hasGoal = m.goal > 0;
                const rem = hasGoal ? Math.round(m.goal - m.consumed) : null;
                const pct = hasGoal ? Math.min(100, (m.consumed / m.goal) * 100) : 0;
                const caption = !hasGoal ? "--"
                  : showRemaining ? (rem < 0 ? `${Math.abs(rem)}g over` : `${rem}g left`)
                  : `${Math.round(m.consumed)}/${Math.round(m.goal)}g`;
                return (
                  <div key={m.label} className="min-w-0">
                    <div className="flex items-baseline justify-between gap-1 t-meta">
                      <span className="font-semibold" style={{ color: m.hue }}>{m.label}</span>
                      <span className="font-technical tabular-nums text-ink-secondary whitespace-nowrap">{caption}</span>
                    </div>
                    <div className="mt-1 h-1 rounded-full bg-track overflow-hidden">
                      <div className="h-full rounded-full opacity-90" style={{ width: `${pct}%`, background: m.hue }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
