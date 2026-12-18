import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/api/supabaseClient";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Skeleton } from "@/components/ui/skeleton";
import { MetricBlock, EmptyState } from "@/components/ui";
import {
  Plus, Pill, Droplets, Trash2, CheckCircle2, Clock, X, Pencil,
} from "lucide-react";
import { format, parseISO } from "date-fns";
import { getTodayString, dayWindowUtc } from "@/utils/dateUtils";
import { useProfile } from "@/hooks/useUserQueries";
import { toast } from "sonner";

const DEFAULT_WATER_GOAL_ML = 3000;
const WATER_INCREMENTS = [100, 250, 500];

// Personalized hydration target: ~35 ml per kg bodyweight, rounded to 50 ml.
function waterGoalMl(profile) {
  const w = profile?.current_weight;
  if (!w) return DEFAULT_WATER_GOAL_ML;
  const kg = profile.weight_unit === "kg" ? w : w / 2.205;
  return Math.round((kg * 35) / 50) * 50;
}

// ─── Water Card ────────────────────────────────────────────────────────────────
function WaterCard({ today }) {
  const { user } = useAuth();
  const { profile } = useProfile();
  const queryClient = useQueryClient();
  const WATER_GOAL_ML = waterGoalMl(profile);

  const dayWindow = dayWindowUtc(today, profile?.timezone);

  const { data: todayWater = [], isLoading: waterLoading, isError: waterError } = useQuery({
    queryKey: ["water-logs", today, user?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("water_logs")
        .select("*")
        .eq("created_by", user.id)
        .gte("logged_at", dayWindow.start)
        .lt("logged_at", dayWindow.end)
        .order("logged_at", { ascending: true });
      if (error) throw error;
      return data || [];
    },
    enabled: !!user,
  });

  const totalMl = todayWater.reduce((s, e) => s + e.amount_ml, 0);
  const pct = Math.min(100, (totalMl / WATER_GOAL_ML) * 100);

  const addWater = useMutation({
    mutationFn: async (ml) => {
      const { error } = await supabase.from("water_logs").insert({
        created_by: user.id,
        amount_ml: ml,
      });
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["water-logs", today] }),
    onError: () => toast.error("Water not logged. Try again."),
  });

  const deleteEntry = useMutation({
    mutationFn: async (id) => {
      const { error } = await supabase.from("water_logs").delete().eq("id", id).eq("created_by", user.id);
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["water-logs", today] }),
  });

  return (
    <Card className="glass glass-interactive">
      <CardContent className="p-card pt-4">
        <div className="flex items-center gap-s-2 mb-s-2 t-meta text-ink-muted">
          <Droplets className="w-4 h-4 text-carb" aria-hidden="true" />
          <h3 className="t-meta font-semibold text-ink">Water</h3>
        </div>
        {waterLoading
          ? <Skeleton className="h-14 w-40 rounded mb-s-3" />
          : <MetricBlock label="Today" value={totalMl.toLocaleString()} unit="ml" hint={`of ${WATER_GOAL_ML.toLocaleString()} ml goal`} className="mb-s-3" />}
        <div className="h-2 glass-inset rounded-full mb-s-3 overflow-hidden">
          <div
            className="h-full bg-carb rounded-full transition-all duration-500"
            style={{ width: `${pct}%` }}
          />
        </div>
        <div className="flex gap-2">
          {WATER_INCREMENTS.map(ml => (
            <Button
              key={ml}
              variant="ghost"
              size="sm"
              onClick={() => addWater.mutate(ml)}
              disabled={addWater.isPending}
              // min-w-0: SF Pro (Ledger) renders this bold label a few px
              // wider per button than Manrope did; flex-1 alone won't shrink
              // below content's intrinsic width, so 3 across overflowed the
              // row (and bled into document scrollWidth) without it.
              className="flex-1 min-w-0 min-h-[44px] glass-inset hover:bg-carb/10 hover:text-carb text-secondary t-meta font-semibold"
            >
              +{ml >= 1000 ? `${ml / 1000}L` : `${ml}ml`}
            </Button>
          ))}
        </div>
        {waterLoading && (
          <div className="space-y-1.5 mt-s-3">
            <Skeleton className="h-4 w-full rounded" />
            <Skeleton className="h-4 w-3/4 rounded" />
          </div>
        )}
        {!waterLoading && waterError && (
          <p className="t-meta text-warn text-center py-2">Could not load water data</p>
        )}
        {!waterLoading && !waterError && todayWater.length > 0 && (
          <div className="space-y-1 max-h-32 overflow-y-auto pr-1 mt-s-3">
            {[...todayWater].reverse().map(entry => (
              <div key={entry.id} className="flex items-center justify-between group t-meta text-muted-2">
                <span>{format(parseISO(entry.logged_at), "h:mm a")} · {entry.amount_ml}ml</span>
                <button
                  aria-label="Delete water entry"
                  onClick={() => deleteEntry.mutate(entry.id)}
                  className="flex items-center justify-center min-h-[44px] min-w-[44px] -my-2 -mr-2 opacity-60 sm:opacity-0 sm:group-hover:opacity-100 hover:text-bad transition-all"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Supplement Type Form ──────────────────────────────────────────────────────
function SupplementForm({ initial, onSave, onClose }) {
  const [name, setName] = useState(initial?.name || "");
  const [dose, setDose] = useState(initial?.default_dose || "");
  const [unit, setUnit] = useState(initial?.unit || "mg");
  const [timing, setTiming] = useState(initial?.timing_note || "");

  return (
    <div className="space-y-4">
      <div>
        <Label className="t-meta text-ink-muted mb-1.5 block">Name</Label>
        <Input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Creatine" />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label className="t-meta text-ink-muted mb-1.5 block">Default Dose</Label>
          <Input type="number" inputMode="decimal" value={dose} onChange={e => setDose(e.target.value)} placeholder="5" />
        </div>
        <div>
          <Label className="t-meta text-ink-muted mb-1.5 block">Unit</Label>
          <Input value={unit} onChange={e => setUnit(e.target.value)} placeholder="mg, g, IU, cap" />
        </div>
      </div>
      <div>
        <Label className="t-meta text-ink-muted mb-1.5 block">Timing note (optional)</Label>
        <Input value={timing} onChange={e => setTiming(e.target.value)} placeholder="e.g. With breakfast" />
      </div>
      <div className="flex gap-2 pt-2">
        <Button variant="ghost" size="lg" onClick={onClose} className="flex-1">Cancel</Button>
        <Button
          variant="volt"
          size="lg"
          onClick={() => onSave({ name, default_dose: dose ? parseFloat(dose) : null, unit, timing_note: timing })}
          disabled={!name.trim()}
          className="flex-1"
        >
          Save
        </Button>
      </div>
    </div>
  );
}

// ─── Main Page ─────────────────────────────────────────────────────────────────
// Units show in lowercase whatever was typed or seeded ("G" -> "g",
// "MG" -> "mg"), except IU, which stays an abbreviation.
function formatUnit(u) {
  if (!u) return "";
  const t = String(u).trim();
  return /^iu$/i.test(t) ? "IU" : t.toLowerCase();
}

export default function Supplements({ embedded = false }) {
  const { user } = useAuth();
  const { profile } = useProfile();
  const queryClient = useQueryClient();
  const today = getTodayString(profile?.timezone);
  const dayWindow = dayWindowUtc(today, profile?.timezone);

  const [showAddType, setShowAddType] = useState(false);
  const [editingType, setEditingType] = useState(null);
  const [deletingType, setDeletingType] = useState(null);
  const [logDoses, setLogDoses] = useState({});

  const { data: suppTypes = [], isLoading: typesLoading, isError: typesError, refetch: refetchTypes } = useQuery({
    queryKey: ["supplement-types", user?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("supplement_types")
        .select("*")
        .eq("created_by", user.id)
        .order("name");
      if (error) throw error;
      return data || [];
    },
    enabled: !!user,
  });

  const { data: todayLogs = [] } = useQuery({
    queryKey: ["supplement-logs", today, user?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("supplement_logs")
        .select("*")
        .eq("created_by", user.id)
        .gte("taken_at", dayWindow.start)
        .lt("taken_at", dayWindow.end)
        .order("taken_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!user,
  });

  const addType = useMutation({
    mutationFn: async (fields) => {
      const { error } = await supabase.from("supplement_types").insert({ ...fields, created_by: user.id });
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["supplement-types"] });
      setShowAddType(false);
      toast.success("Supplement saved.");
    },
    onError: () => toast.error("Supplement not saved. Try again."),
  });

  const updateType = useMutation({
    mutationFn: async ({ id, fields }) => {
      const { error } = await supabase.from("supplement_types").update(fields).eq("id", id).eq("created_by", user.id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["supplement-types"] });
      setEditingType(null);
      toast.success("Supplement updated.");
    },
    onError: () => toast.error("Supplement not updated. Try again."),
  });

  const deleteType = useMutation({
    mutationFn: async (id) => {
      const { error } = await supabase.from("supplement_types").delete().eq("id", id).eq("created_by", user.id);
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["supplement-types"] }),
    onError: () => toast.error("Supplement not deleted. Try again."),
  });

  const logSupp = useMutation({
    mutationFn: async ({ type, dose }) => {
      const { error } = await supabase.from("supplement_logs").insert({
        created_by: user.id,
        supplement_type_id: type.id,
        supplement_name: type.name,
        dose: parseFloat(dose) || type.default_dose,
        unit: type.unit,
      });
      if (error) throw error;
    },
    onSuccess: (_, { type }) => {
      queryClient.invalidateQueries({ queryKey: ["supplement-logs", today] });
      setLogDoses(prev => ({ ...prev, [type.id]: "" }));
      toast.success(`${type.name} logged`);
    },
    onError: () => toast.error("Supplement not logged. Try again."),
  });

  const deleteLog = useMutation({
    mutationFn: async (id) => {
      const { error } = await supabase.from("supplement_logs").delete().eq("id", id).eq("created_by", user.id);
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["supplement-logs", today] }),
  });

  const takenNames = new Set(todayLogs.map(l => l.supplement_name));

  return (
    <div className={embedded ? "" : "px-4 py-6 md:px-8 min-h-screen"}>
      <div className={embedded ? "" : "max-w-2xl mx-auto"}>
        <header className={embedded ? "mb-s-3 flex items-center justify-between" : "mb-8"}>
          {embedded ? (
            <>
              <h2 className="t-section text-ink lg:hidden">Hydration</h2>
              <h2 className="t-page text-ink hidden lg:block">Hydration</h2>
            </>
          ) : (
            <div>
              <h1 className="t-section font-semibold text-ink">Supplements & Water</h1>
              <p className="t-meta text-ink-muted mt-0.5">{format(new Date(), "EEEE, MMMM d")}</p>
            </div>
          )}
          {suppTypes.length > 0 && (
            <Button variant="secondary" size="sm" onClick={() => setShowAddType(true)} className="gap-1.5 min-h-[44px]">
              <Plus className="w-3.5 h-3.5" /> Add supplement
            </Button>
          )}
        </header>

        {/* Water */}
        <div className="mb-s-4">
          <WaterCard today={today} />
        </div>

        {/* Quick add: one tap logs the default dose of a supplement not yet taken today. */}
        {suppTypes.length > 0 && (
          <div className="mb-s-3">
            <h2 className="section-label mb-2">Quick add</h2>
            <div className="flex flex-wrap gap-2">
              {suppTypes.map(type => {
                const taken = takenNames.has(type.name);
                return (
                  <button
                    key={type.id}
                    type="button"
                    aria-label={`Quick log ${type.name}`}
                    disabled={logSupp.isPending}
                    onClick={() => logSupp.mutate({ type, dose: type.default_dose })}
                    className={`min-h-[44px] px-3 rounded-full inline-flex items-center gap-1.5 t-meta font-semibold active:scale-95 transition-transform duration-200 [transition-timing-function:var(--ease)] ${taken ? "glass-brand text-ink" : "glass-inset text-ink-secondary hover:text-ink"}`}
                  >
                    {taken ? <CheckCircle2 className="w-3.5 h-3.5 text-brand shrink-0" /> : <Plus className="w-3.5 h-3.5 shrink-0" />}
                    {type.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Today's supplement status */}
        {suppTypes.length > 0 && (
          <div className="mb-6">
            <h2 className="section-label mb-3">Today</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {suppTypes.map(type => {
                const taken = takenNames.has(type.name);
                const dose = logDoses[type.id] ?? "";
                return (
                  <div
                    key={type.id}
                    className={`p-4 rounded-xl ${taken ? "glass-brand" : "glass glass-interactive"}`}
                  >
                    <div className="flex items-start justify-between mb-2">
                      <div>
                        <div className="flex items-center gap-2">
                          {taken && <CheckCircle2 className="w-3.5 h-3.5 text-brand shrink-0" />}
                          <span className="text-body font-semibold text-ink">{type.name}</span>
                        </div>
                        {type.timing_note && (
                          <div className="flex items-center gap-1 mt-0.5">
                            <Clock className="w-3 h-3 text-muted-2" />
                            <span className="t-meta text-muted-2">{type.timing_note}</span>
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          aria-label="Edit supplement"
                          onClick={() => setEditingType(type)}
                          className="flex items-center justify-center min-h-[44px] min-w-[44px] -my-2 text-muted-2 hover:text-brand transition-colors"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          aria-label="Delete supplement"
                          onClick={() => setDeletingType(type)}
                          className="flex items-center justify-center min-h-[44px] min-w-[44px] -my-2 -mr-2 text-muted-2 hover:text-bad transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                    <div className="flex gap-2 items-center">
                      <Input
                        type="number" inputMode="decimal"
                        value={dose}
                        onChange={e => setLogDoses(prev => ({ ...prev, [type.id]: e.target.value }))}
                        placeholder={type.default_dose ? `${type.default_dose} ${formatUnit(type.unit)}` : "dose"}
                        className="min-h-[44px] t-meta normal-case flex-1 glass-inset"
                      />
                      <Button
                        size="sm"
                        variant={taken ? "ghost" : "volt"}
                        className="min-h-[44px] px-3 t-meta shrink-0"
                        onClick={() => logSupp.mutate({ type, dose: dose || type.default_dose })}
                        disabled={logSupp.isPending}
                      >
                        {taken ? "Log Again" : "Log"}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Today's log entries */}
        {todayLogs.length > 0 && (
          <div className="mb-6">
            <h2 className="section-label mb-3">Taken today</h2>
            <div className="space-y-2">
              {todayLogs.map(log => (
                <div key={log.id} className="flex items-center justify-between px-4 py-2.5 glass-inset group">
                  <div className="flex items-center gap-3">
                    <CheckCircle2 className="w-3.5 h-3.5 text-brand shrink-0" />
                    <span className="text-body text-ink font-medium">{log.supplement_name}</span>
                    {log.dose && (
                      <Badge variant="outline" className="t-meta normal-case text-muted-2 hairline bg-transparent">
                        {log.dose} {formatUnit(log.unit)}
                      </Badge>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-technical t-meta text-muted-2 tabular-nums">{format(parseISO(log.taken_at), "h:mm a")}</span>
                    <button
                      aria-label="Delete supplement log"
                      onClick={() => deleteLog.mutate(log.id)}
                      className="flex items-center justify-center min-h-[44px] min-w-[44px] -my-2 -mr-2 opacity-60 sm:opacity-0 sm:group-hover:opacity-100 text-muted-2 hover:text-bad transition-all"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {typesLoading && (
          <div className="space-y-3">
            <Skeleton className="h-16 rounded-xl" />
          </div>
        )}

        {typesError && (
          <div className="py-8 text-center glass-inset">
            <p className="text-body text-muted-2">Couldn't load supplements.</p>
            <Button variant="ghost" size="sm" className="mt-3" onClick={() => refetchTypes()}>
              Retry
            </Button>
          </div>
        )}

        {!typesLoading && !typesError && suppTypes.length === 0 && (
          <EmptyState
            icon={Pill}
            title="No supplements configured"
            body="Add your stack to enable one-tap daily logging."
            className="!py-s-4"
            action={(
              <Button variant="volt" size="lg" onClick={() => setShowAddType(true)}>
                <Plus className="w-3.5 h-3.5 mr-1.5" /> Add First Supplement
              </Button>
            )}
          />
        )}
      </div>

      {/* Add supplement type dialog */}
      <Dialog open={showAddType} onOpenChange={setShowAddType}>
        <DialogContent className="glass glass-interactive max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-ink">Add Supplement</DialogTitle>
          </DialogHeader>
          <SupplementForm onSave={(fields) => addType.mutate(fields)} onClose={() => setShowAddType(false)} />
        </DialogContent>
      </Dialog>

      {/* Delete supplement type confirmation */}
      <ConfirmDialog
        open={!!deletingType}
        onOpenChange={(open) => { if (!open) setDeletingType(null); }}
        title="Delete supplement?"
        description={`"${deletingType?.name}" will be removed from your stack.`}
        confirmText="Delete"
        variant="danger"
        loading={deleteType.isPending}
        onConfirm={() => deleteType.mutate(deletingType.id, { onSettled: () => setDeletingType(null) })}
      />

      {/* Edit supplement type dialog */}
      <Dialog open={!!editingType} onOpenChange={() => setEditingType(null)}>
        <DialogContent className="glass glass-interactive max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-ink">Edit Supplement</DialogTitle>
          </DialogHeader>
          {editingType && (
            <SupplementForm
              initial={editingType}
              onSave={(fields) => updateType.mutate({ id: editingType.id, fields })}
              onClose={() => setEditingType(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
