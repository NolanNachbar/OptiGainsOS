import { useState, useEffect } from "react";
import { ListRow } from "@/components/ui";
import { useSearchParams } from "react-router-dom";
import FoodTracker from "./FoodTracker";
import Supplements from "./Supplements";
import Progress from "./Progress";
import WeeklyPlanCard from "@/components/nutrition/WeeklyPlanCard";
import { TodaySlotTimeline } from "@/components/nutrition/SlotTimeline";
import AvProtocolCard from "@/components/nutrition/AvProtocolCard";
import { Droplets, Utensils, CalendarRange, LineChart } from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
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
  const [showWeekPlan, setShowWeekPlan] = useState(false);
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

      <div className="max-w-5xl mx-auto">
        {activeTab === "nutrition" ? (
          <>
            {/* Today leads: the calorie ring + macro bars land first. The week
                plan (carb cycle, shopping list, approve) is a navigate-elsewhere
                row, so it sits BELOW the daily log where it never crowds it. */}
            <FoodTracker />
            {/* Read-only fuel timing for the rest of today: slot, why, tier. */}
            <div className="max-w-3xl mx-auto bg-charcoal-surface">
              <TodaySlotTimeline />
            </div>
            <AvProtocolCard />
            <div className="pb-[var(--dock-clearance)] max-w-3xl mx-auto border-t border-charcoal-border bg-charcoal-surface">
              <ListRow
                onClick={() => setShowWeekPlan(true)}
                aria-haspopup="dialog"
                aria-expanded={showWeekPlan}
                leading={<CalendarRange className="w-4 h-4" />}
                title="Week plan"
                detail="Carb-cycled targets, shopping list, approve"
              />
            </div>

            <Dialog open={showWeekPlan} onOpenChange={setShowWeekPlan}>
              <DialogContent className="max-w-lg p-0 max-h-[85vh] overflow-y-auto">
                <WeeklyPlanCard bare />
              </DialogContent>
            </Dialog>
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
