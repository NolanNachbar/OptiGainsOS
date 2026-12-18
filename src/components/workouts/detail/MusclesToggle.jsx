import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { getWorkoutBodyData } from "@/utils/muscleVolumeUtils";
import MuscleHeatMap from "@/components/MuscleHeatMap";
import { SegmentedControl } from "@/components/ui/system";

// Collapsible muscle figure. Closed by default; open state is local and never
// persisted, so every visit (and every logging session) starts collapsed.
export default function MusclesToggle({ workout, muscleView, setMuscleView, maxWidth = 160, defaultOpen = false, className = "" }) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyData = workout.exercises?.length > 0 ? getWorkoutBodyData(workout.exercises) : [];
  if (bodyData.length === 0) return null;
  return (
    <div className={className}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 min-h-tap px-1 text-micro font-semibold tracking-[0.08em] text-ink-muted hover:text-ink touch-manipulation"
      >
        {open ? "Hide muscles" : "Show muscles"}
        <ChevronDown className={`w-4 h-4 transition-transform duration-200 ${open ? "rotate-180" : ""}`} aria-hidden="true" />
      </button>
      {open && (
        <div className="flex flex-col items-center gap-3 pt-2">
          <SegmentedControl
            value={muscleView}
            onChange={setMuscleView}
            options={[
              { value: "anterior", label: "Front" },
              { value: "posterior", label: "Back" },
            ]}
          />
          <MuscleHeatMap data={bodyData} view={muscleView} maxWidth={maxWidth} />
        </div>
      )}
    </div>
  );
}
