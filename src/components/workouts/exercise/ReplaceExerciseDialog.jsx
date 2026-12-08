import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { EXERCISE_DB } from "@/ml/exerciseDB";
import { useState } from "react";
import { toast } from "sonner";
import { useProfile, useRememberSwap } from "@/hooks/useUserQueries";

const DB_NAMES = EXERCISE_DB.map(e => e.name).sort((a, b) =>
  a.toLowerCase().localeCompare(b.toLowerCase())
);

export default function ReplaceExerciseDialog({ showReplaceDialog, setShowReplaceDialog, exercise, customExerciseName, setCustomExerciseName, allExerciseNames, libNames, onReplaceExercise }) {
  // "Just today" swaps only this session; "Always" stores a permanent swap the
  // engine substitutes into every future session. A one-time swap repeated is
  // suggested as permanent (see utils/swapMemory.js).
  const [scope, setScope] = useState("today");
  const { profile } = useProfile();
  const rememberSwap = useRememberSwap();

  const commit = () => {
    const newName = customExerciseName.trim();
    if (!newName) return;
    const oldName = exercise.name;
    if (onReplaceExercise) onReplaceExercise(oldName, { name: newName });
    rememberSwap.mutate(
      { profile, oldName, newName, scope },
      {
        onSuccess: ({ suggestPermanent } = {}) => {
          if (scope === "always") {
            toast.success(`Will use ${newName} instead of ${oldName} from now on`);
          } else if (suggestPermanent) {
            toast(`You've swapped ${oldName} for ${newName} twice`, {
              action: {
                label: "Always do this",
                onClick: () => rememberSwap.mutate(
                  { profile, oldName, newName, scope: "always" },
                  { onSuccess: () => toast.success(`Will use ${newName} instead of ${oldName} from now on`) }
                ),
              },
            });
          }
        },
      }
    );
    setCustomExerciseName("");
    setScope("today");
    setShowReplaceDialog(false);
  };

  return (
    <>
    <Dialog open={showReplaceDialog} onOpenChange={setShowReplaceDialog}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Choose a replacement</DialogTitle>
          <DialogDescription>
            Pick an alternative for <span className="font-semibold">{exercise.name}</span>
          </DialogDescription>
        </DialogHeader>
        <div className="mt-2">
          <p className="text-xs font-semibold text-ink-muted mb-2">Swap to another exercise</p>
          <div className="flex gap-2">
            <div className="flex-1">
              <Combobox
                value={customExerciseName}
                onValueChange={setCustomExerciseName}
                items={(allExerciseNames.length || libNames.length) ? [...new Set([...allExerciseNames, ...libNames])] : DB_NAMES}
                excludeValue={exercise.name}
                placeholder="Enter exercise name…"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && customExerciseName.trim()) commit();
                }}
              />
            </div>
            <Button
              size="sm"
              disabled={!customExerciseName.trim()}
              onClick={commit}
            >
              Use
            </Button>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2" role="radiogroup" aria-label="How long should this swap last">
            <Button
              type="button"
              size="sm"
              role="radio"
              aria-checked={scope === "today"}
              variant={scope === "today" ? "default" : "outline"}
              onClick={() => setScope("today")}
            >
              Just today
            </Button>
            <Button
              type="button"
              size="sm"
              role="radio"
              aria-checked={scope === "always"}
              variant={scope === "always" ? "default" : "outline"}
              onClick={() => setScope("always")}
            >
              Always
            </Button>
          </div>
          <p className="mt-2 text-xs text-ink-muted">
            {scope === "always"
              ? `Future sessions will program this instead of ${exercise.name}.`
              : "Only this workout changes. Swap the same pair again and I'll offer to make it permanent."}
          </p>
        </div>
        <Button variant="ghost" className="w-full mt-2 text-ink-muted" onClick={() => { setCustomExerciseName(""); setShowReplaceDialog(false); }}>
          Keep current exercise
        </Button>
      </DialogContent>
    </Dialog>
    </>
  );
}
