import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/api/supabaseClient";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent } from "@/components/ui/card";
import { PageContainer, Section } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { getTodayString } from "@/utils/dateUtils";
import { useEngineParams } from "@/hooks/useEngineQueries";
import { useDailyTargets } from "@/hooks/useDailyTargets";
import { useProfile } from "@/hooks/useUserQueries";
import PSTTracker from "@/components/PSTTracker";
import VdotZonesCard from "@/components/workouts/VdotZonesCard";
import { Link } from "react-router-dom";
import { format, parseISO } from "date-fns";
import { BarChart3, Heart, AlertTriangle, Camera, ChevronRight } from "lucide-react";
import AdaptiveEnginePanel from "@/components/athlete/AdaptiveEnginePanel";
import WeeklyPlanPanel from "@/components/athlete/WeeklyPlanPanel";
import StrengthSection from "@/components/athlete/StrengthSection";
import HypertrophySection from "@/components/athlete/HypertrophySection";
import FatigueSection from "@/components/athlete/FatigueSection";
import EnduranceSection from "@/components/athlete/EnduranceSection";
import NutritionSection from "@/components/athlete/NutritionSection";
import { pstCountdown } from "@/components/athlete/athleteUtils";
import { SummaryStrip, SummaryStripSkeleton } from "@/components/athlete/SummaryStrip";
import { KeyInsights } from "@/components/athlete/KeyInsights";

function summarize(state, today) {
  if (!state) return {};
  const lifts = Object.values(state.strength || {}).filter((d) => d && typeof d === "object");
  const muscles = Object.values(state.hypertrophy || {}).filter((d) => d && typeof d === "object" && d.weekly_sets != null);
  const sets = muscles.reduce((a, d) => a + (Number(d.weekly_sets) || 0), 0);
  const f = state.fatigue;
  const pst = pstCountdown(state.endurance, state.date, today);
  const n = state.nutrition;
  const cal = n?.avg_calories_7d ?? n?.avg_daily_calories_7d;
  return {
    strength: lifts.length ? `${lifts.length} lift${lifts.length === 1 ? "" : "s"}` : "No data",
    volume: muscles.length ? `${Math.round(sets)} sets · ${muscles.length} muscles` : "No data",
    fatigue: f?.tsb != null ? `TSB ${f.tsb > 0 ? "+" : ""}${f.tsb.toFixed(1)}` : undefined,
    endurance: pst ? (pst.passed ? "PST passed" : `${pst.days} days to PST`) : undefined,
    nutrition: n ? [n.phase, cal ? `${Math.round(cal)} kcal avg` : null].filter(Boolean).join(" · ") : undefined,
  };
}

export default function AthleteState({ hideHeader = false }) {
  const { user } = useAuth();
  const { profile } = useProfile();
  const today = getTodayString(profile?.timezone);

  // The engine's learned volume landmarks live in engine_params, not athlete_state,
  // so pull them here to overlay onto the (otherwise template) volume bars.
  const { engineParams } = useEngineParams(today);
  const dailyTargets = useDailyTargets(today);

  const { data: state, isLoading, isError, refetch } = useQuery({
    queryKey: ["athlete-state", today, user?.id],
    queryFn: async () => {
      // The engine writes one row per day, but it may not have run yet for the
      // exact current date (timezone, pre-morning-brief, missed cron). Filtering
      // strictly on today then collapsed the whole surface to an empty state even
      // though recent strength/recovery data exists. Fall back to the most recent
      // row so the page always surfaces the latest computed analysis.
      const { data, error } = await supabase
        .from("athlete_state")
        .select("*")
        .eq("created_by", user.id)
        .lte("date", today)
        .order("date", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    enabled: !!user,
    staleTime: 5 * 60 * 1000,
  });

  // When the surfaced row predates today, note it so the page can flag the data
  // as carried-forward rather than silently implying it was computed this morning.
  const isStale = !!state?.date && state.date !== today;
  // Older than 2 days: the numbers are last-known, not live. Lead with that.
  const daysOld = state?.date ? Math.round((parseISO(today) - parseISO(state.date)) / 86400000) : 0;
  const isOld = isStale && daysOld > 2;
  const asOf = isStale ? `As of ${format(parseISO(state.date), "MMM d")}` : null;
  const staleNote = isStale && (
    <span className="ml-2 text-faint">
      Recomputes each morning.{" "}
      <button type="button" onClick={() => refetch()} className="underline underline-offset-2 text-muted-2 min-h-[44px] lg:min-h-0">
        Refresh
      </button>
    </span>
  );

  const summaries = summarize(state, today);

  return (
    <div className={`py-s-4 lg:py-s-6 ${hideHeader ? "pt-0 min-h-0" : ""}`}>
      <PageContainer className={hideHeader ? "!px-0" : ""}>
        {!hideHeader && (
          <div className="mb-s-4 rise-in">
            {/* Title reconciled to the dock label ("Recovery"). On mobile the shared
                Layout header already prints the title, so the in-page H1 is
                desktop-only to keep the title appearing exactly once; the
                computed/last-updated caption is surfaced on every viewport. */}
            <h1 className="type-display t-page hidden lg:block">Recovery</h1>
            {/* Desktop: full provenance caption (no shared header date to dup).
                Mobile: Layout already prints today's date in the header, so the
                page caption collapses to a single faint "Updated HH:MM" line to
                avoid restating the date. */}
            <p className="hidden lg:block font-technical text-body font-semibold text-muted-2 lg:mt-0.5">
              {isStale ? asOf : `Computed daily · ${format(parseISO(today), "MMM d")}`}
              {staleNote}
              {!isStale && state?.computed_at && (
                <span className="ml-2 text-faint">
                  Last updated {new Date(state.computed_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </span>
              )}
            </p>
            {(isStale || state?.computed_at) && (
              <p className="lg:hidden font-technical t-meta font-semibold text-faint">
                {isStale ? <>{asOf}{staleNote}</> : `Updated ${new Date(state.computed_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`}
              </p>
            )}
          </div>
        )}

        {isLoading && (
          <>
            <SummaryStripSkeleton />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {[0, 1, 2, 3].map((i) => (
                <Card key={i} className="bg-charcoal-surface border border-charcoal-border hover:bg-charcoal-surface2 transition-colors duration-base">
                  <CardContent className="p-4 space-y-2">
                    <div className="pulse-loop rounded-lg bg-track h-3.5 w-2/5" />
                    <div className="pulse-loop rounded-lg bg-track h-4 w-3/4" />
                    <div className="pulse-loop rounded-lg bg-track h-4 w-1/2" />
                  </CardContent>
                </Card>
              ))}
            </div>
          </>
        )}

        {!isLoading && isError && (
          <Card className="mb-6">
            <CardContent className="pb-8 text-center">
              <div className="pt-8">
                <AlertTriangle className="w-8 h-8 text-warn mx-auto mb-3" />
                <p className="t-body text-ink font-bold">Couldn&apos;t load athlete state</p>
                <p className="t-meta font-semibold text-muted-2 mt-1 max-w-xs mx-auto">
                  Something went wrong fetching today&apos;s analysis.
                </p>
                <Button variant="outline" className="mt-4 h-11" onClick={() => refetch()}>Retry</Button>
              </div>
            </CardContent>
          </Card>
        )}

        {!isLoading && !isError && !state && (
          <Card className="mb-6">
            <CardContent className="pb-8 text-center">
              <div className="pt-8">
                <BarChart3 className="w-8 h-8 text-faint mx-auto mb-3" />
                <p className="t-body text-ink font-bold">No analysis yet</p>
                <p className="t-meta font-semibold text-muted-2 mt-1 max-w-xs mx-auto">
                  Your athlete state refreshes automatically each morning. Give the engine
                  something to work with and it builds your strength, recovery, and fatigue picture.
                </p>
                {/* Single coral primary action (log a workout = the main loop),
                    with secondary ghost paths so the empty state never dead-ends. */}
                <div className="mt-4 flex flex-col items-center gap-2 max-w-[260px] mx-auto">
                  <Button asChild className="w-full h-11">
                    <Link to="/train">Log a workout</Link>
                  </Button>
                  <div className="flex w-full gap-2">
                    <Button asChild variant="outline" className="flex-1 h-11">
                      <Link to="/fuel">Log weigh-in</Link>
                    </Button>
                    <Button asChild variant="outline" className="flex-1 h-11">
                      <Link to="/recovery">Recovery</Link>
                    </Button>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {!isLoading && !isError && state && isOld && (
          <div role="status" className="mb-4 bg-charcoal-surface border border-charcoal-border rounded-control px-4 py-3 flex items-start gap-3">
            <AlertTriangle className="w-4 h-4 text-warn shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0">
              <p className="t-body font-bold text-ink">State is {daysOld} days old</p>
              <p className="t-meta font-semibold text-muted-2 mt-0.5 leading-snug">
                Last computed {format(parseISO(state.date), "MMM d")}. Numbers below are last-known values, not today&apos;s.
              </p>
            </div>
            <Button variant="outline" className="h-11 shrink-0" onClick={() => refetch()}>Refresh</Button>
          </div>
        )}

        {!isLoading && !isError && state && (
          <SummaryStrip state={state} vdot={engineParams?.vdot_state?.vdot} today={today} stale={isOld} />
        )}

        {!isLoading && !isError && state && (
          <KeyInsights state={state} today={today} stale={isOld} />
        )}

        {!isLoading && !isError && state && (
          <div className={isOld ? "opacity-60" : ""}>
            <Section title="Strength goals" meta={summaries.strength}>
              <StrengthSection data={state?.strength} />
            </Section>
            <Section title="Muscle volume" meta={summaries.volume}>
              <HypertrophySection
                data={state?.hypertrophy}
                landmarks={engineParams?.guardrail_state?.mrv_state?.landmarks}
              />
            </Section>
            {state?.fatigue && (
              <Section title="Fatigue / load" meta={summaries.fatigue} defaultOpen>
                <FatigueSection data={state?.fatigue} />
              </Section>
            )}
            {state?.endurance && (
              <Section title="Endurance / BUD/S readiness" meta={summaries.endurance}>
                <EnduranceSection data={state?.endurance} asOfDate={state?.date} today={today} />
                <PSTTracker />
              </Section>
            )}
            {state?.nutrition && (
              <Section title="Nutrition" meta={summaries.nutrition}>
                <NutritionSection data={state?.nutrition} targets={dailyTargets} />
              </Section>
            )}
            <Section title="Full plan details" meta="Engine · weekly plan">
              <AdaptiveEnginePanel date={today} />
              <WeeklyPlanPanel />
            </Section>
            <Section title="Run pace zones" meta="VDOT">
              <VdotZonesCard />
            </Section>
          </div>
        )}

        {/* Drill-downs — physique photos + recovery trends (mobile only: on desktop the sidebar sub-nav already lists both). As the page's last
            in-flow content this carries the dock clearance so it (and the engine
            accordion above it) always clear the floating mobile dock; the wrapper
            no longer pads so clearance lives on the true last child. */}
        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3 rise-in-3 pb-[var(--dock-clearance)] lg:pb-0 lg:hidden">
          <Link to="/physique" className="bg-charcoal-surface border border-charcoal-border hover:bg-charcoal-surface2 transition-colors duration-base px-4 py-3 flex items-center gap-3">
            <span className="w-9 h-9 rounded-lg shrink-0 flex items-center justify-center bg-charcoal-surface2 text-muted-2">
              <Camera className="w-4 h-4" />
            </span>
            <span className="flex-1 min-w-0">
              <span className="block t-body font-extrabold text-ink">Physique photos</span>
              <span className="block t-meta font-semibold text-muted-2 truncate">Upload · AI body-comp estimate · trend</span>
            </span>
            <ChevronRight className="w-4 h-4 text-faint shrink-0" />
          </Link>
          <Link to="/recovery" className="bg-charcoal-surface border border-charcoal-border hover:bg-charcoal-surface2 transition-colors duration-base px-4 py-3 flex items-center gap-3">
            <span className="w-9 h-9 rounded-lg shrink-0 flex items-center justify-center bg-teal/[0.13] text-teal">
              <Heart className="w-4 h-4" />
            </span>
            <span className="flex-1 min-w-0">
              <span className="block t-body font-extrabold text-ink">Recovery detail</span>
              <span className="block t-meta font-semibold text-muted-2 truncate">HRV · RHR · sleep · ACWR trends</span>
            </span>
            <ChevronRight className="w-4 h-4 text-faint shrink-0" />
          </Link>
        </div>
      </PageContainer>
    </div>
  );
}
