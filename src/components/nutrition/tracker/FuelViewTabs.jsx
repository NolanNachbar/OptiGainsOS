import { SegmentedControl } from "@/components/ui/system";

// Log / Timing / Week segmented control for the Fuel food page (URL `view`).
// The week option reads "Week plan" so the long-standing /Week plan/ entry
// point (approve flow, target override) still resolves by name.
export default function FuelViewTabs({ value, onChange }) {
  return (
    <SegmentedControl
      options={[
        { value: "log", label: "Log" },
        { value: "timing", label: "Timing" },
        { value: "week", label: "Week plan" },
      ]}
      value={value}
      onChange={onChange}
      size="sm"
      className="w-full [&_button]:flex-1 [&_button]:min-h-[40px]"
    />
  );
}
