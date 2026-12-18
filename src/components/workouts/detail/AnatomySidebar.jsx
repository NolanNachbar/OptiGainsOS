import MusclesToggle from "./MusclesToggle";

// Desktop-only muscle sidebar. Pre-start it is open but compact; while logging
// it starts collapsed behind "Show muscles" so the set grid owns attention.
export default function AnatomySidebar({ isLogging, muscleView, setMuscleView, workout }) {
  return (
    <div
      className="hidden lg:block w-44 shrink-0 sticky"
      style={{ top: isLogging ? 'calc(var(--layout-header-height, 56px) + 8rem)' : 'calc(var(--layout-header-height, 56px) + 1.5rem)' }}
    >
      <MusclesToggle
        key={isLogging ? "logging" : "detail"}
        workout={workout}
        muscleView={muscleView}
        setMuscleView={setMuscleView}
        maxWidth={160}
        defaultOpen={!isLogging}
      />
    </div>
  );
}
