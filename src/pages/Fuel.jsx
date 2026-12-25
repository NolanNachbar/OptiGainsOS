import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import FoodTracker from "./FoodTracker";
import Supplements from "./Supplements";
import Progress from "./Progress";
import WeeklyPlanCard from "@/components/nutrition/WeeklyPlanCard";
import { TodaySlotTimeline } from "@/components/nutrition/SlotTimeline";
import { Droplets, Utensils, LineChart } from "lucide-react";
import { SubTabs } from "@/components/ui/system";

export default function Fuel() {
  const [searchParams, setSearchParams] = useSearchParams();
  // The URL is the single source of truth, sidebar/sub-tab links both work.
  const tabParam = searchParams.get("tab");
  // Legacy "wellness" alias redirects to the canonical Body tab so the URL
  // never lingers on a name the nav no longer surfaces.
  useEffect(() => {
    if (tabParam === "wellness") setSearchParams({ tab: "body" }, { replace: true });
  }, [tabParam, setSearchParams]);
  const activeTab = tabParam === "body" || tabParam === "wellness"
    ? "body"
    : tabParam === "hydration"
    ? "hydration"
    : "nutrition";
  const switchTab = (t) => setSearchParams(t === "nutrition" ? {} : { tab: t });
  const viewParam = searchParams.get("view");
  // Timing is no longer its own page. A stored ?view=timing falls through to
  // the log, where the day's slots sit under the lift-time control.
  const view = viewParam === "week" ? "week" : "log";
  const setView = (v) => {
    const next = new URLSearchParams(searchParams);
    if (v === "log") next.delete("view"); else next.set("view", v);
    setSearchParams(next);
  };
  return (
    <div className="bg-charcoal text-ink">
      <SubTabs
        tabs={[
          { id: "nutrition", label: "Food", icon: Utensils },
          { id: "body", label: "Body", icon: LineChart },
          { id: "hydration", label: "Hydration", icon: Droplets },
        ]}
        active={activeTab}
        onChange={switchTab}
      />

      <div className="max-w-page-wide mx-auto">
        {activeTab === "nutrition" ? (
          <>
            {/* Log / Timing / Week live in one segmented control (URL `view`);
                the week plan and fuel timing render inline in their tabs. */}
            <FoodTracker
              view={view}
              onViewChange={setView}
              timing={<TodaySlotTimeline />}
              week={<WeeklyPlanCard bare />}
            />
          </>
        ) : activeTab === "body" ? (
          // Body & Progress — weight (logger + trend), measurements, photos.
          // Merged in from the retired standalone /progress route. No padding
          // wrapper here (matches the nutrition tab's bare <FoodTracker/>):
          // Progress.jsx owns its own px-4 sm:px-6 gutter so its Module
          // cards' bleed negative-margins land flush with the viewport edge
          // on mobile, the same convention Today.jsx/FoodTracker.jsx use.
          <div className="max-w-3xl mx-auto px-4 sm:px-6 py-3 pb-[var(--dock-clearance)] space-y-2">
            <Progress />
          </div>
        ) : (
          <div className="px-4 pt-4 max-w-2xl mx-auto space-y-6 pb-[var(--dock-clearance)]">

            {/* Water + supplements (full type management) — reused from Supplements */}
            <Supplements embedded />
          </div>
        )}
      </div>
    </div>
  );
}
