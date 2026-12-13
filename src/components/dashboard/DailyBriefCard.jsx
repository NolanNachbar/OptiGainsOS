import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/api/supabaseClient";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Dumbbell, Activity, Apple, Scale, BookOpen,
  Lightbulb, ChevronDown, ChevronUp, Bot, History,
} from "lucide-react";
import { Link } from "react-router-dom";
import { getTodayString } from "@/utils/dateUtils";
import { useDietPhase } from "@/hooks/useDietPhase";
import { BRIEF_REMINDERS } from "@/config/fuelSlots";
import { format, parseISO } from "date-fns";

// Career was cut from the IA — its coach is dropped here so the brief never
// renders an orphaned section.
const COACHES = [
  { key: "performance",  label: "Performance",  icon: Dumbbell },
  { key: "endurance",    label: "Endurance",    icon: Activity },
  { key: "nutrition",    label: "Nutrition",    icon: Apple },
  { key: "body_comp",    label: "Body Comp",    icon: Scale },
  { key: "learning",     label: "Learning",     icon: BookOpen },
];

/** Coach-persona tag — tiny chip. Teal ONLY when the section is open
 *  (the active datum); collapsed it rests as neutral ink so teal stays a state
 *  signal, not a per-row decoration on five identical chips. */
function CoachTag({ children, active = false }) {
  return (
    <span
      className={`text-micro font-extrabold rounded-sm px-2 py-1 whitespace-nowrap shrink-0 transition-colors duration-200 [transition-timing-function:var(--ease)] ${
        active ? "text-teal bg-teal/10" : "text-secondary"
      }`}
    >
      {children}
    </span>
  );
}

function CoachSection({ coach, content, defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen);
  const Icon = coach.icon;

  return (
    <div className="border-b hairline last:border-0">
      <button
        onClick={() => setOpen(v => !v)}
        aria-expanded={open}
        className="w-full flex items-center gap-2.5 min-h-[44px] px-4 py-3 hover:bg-charcoal-surface2 transition-colors duration-base text-left"
      >
        {Icon && (
          <span className="shrink-0 grid place-items-center w-7 h-7 rounded-lg bg-charcoal-surface2 rounded-control">
            <Icon className="w-4 h-4 text-secondary" aria-hidden="true" />
          </span>
        )}
        <div className="flex-1 min-w-0">
          <CoachTag active={open}>{coach.label}</CoachTag>
          {/* Collapsed row shows the truncated coach sentence — uniform across all
              three rows. The earlier bare-datum lead-in mixed a percent, a ratio,
              and a rate with no shared anchor, so each row read as a different kind
              of metric; the full sentence carries the number with its own context. */}
          {!open && content && (
            // text-secondary (0.72) not text-muted-2 (0.50): this preview line
            // carries numbers (kcal, lb/wk) at 12px, which sat under AA 4.5:1 on
            // the #181C22 card. Only this row changes, not the shared token.
            <p className="text-caption font-semibold text-secondary truncate mt-1">{content}</p>
          )}
        </div>
        <ChevronDown
          className={`w-3.5 h-3.5 text-faint shrink-0 transition-transform duration-200 [transition-timing-function:var(--ease)] ${open ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>
      {content && (
        <div
          className="grid overflow-hidden"
          style={{
            gridTemplateRows: open ? "1fr" : "0fr",
            opacity: open ? 1 : 0,
            transition: "grid-template-rows 220ms var(--ease), opacity 220ms var(--ease)",
          }}
        >
          <div className="min-h-0">
            <p className="px-4 pb-3 pt-0 text-sm text-ink leading-[1.55] whitespace-pre-wrap">{content}</p>
          </div>
        </div>
      )}
    </div>
  );
}

export default function DailyBriefCard({ today, hideWhenEmpty = false, defaultCollapsed = false }) {
  const { user } = useAuth();
  const { activePhase } = useDietPhase();
  const phaseType = (activePhase?.phase_type || "").toLowerCase();
  const isCut = phaseType.includes("cut") || phaseType.includes("deficit");
  // Nutrition doctrine habits (Nolan 2026-12-13): reminders only, the optimizer ignores them.
  const reminders = BRIEF_REMINDERS.filter((r) => !r.cutOnly || isCut);
  const todayStr = today || getTodayString();
  // Honor a saved preference; otherwise fall back to the caller's default
  // (the home keeps the brief collapsed so it never dominates the page height,
  //  while Analyze leaves it open since the brief is that page's main content).
  const [isCollapsed, setIsCollapsed] = useState(() => {
    try {
      const saved = localStorage.getItem("ai_brief_collapsed");
      return saved === null ? defaultCollapsed : saved === "true";
    } catch { return defaultCollapsed; }
  });

  const toggleCollapse = () => {
    const nextVal = !isCollapsed;
    setIsCollapsed(nextVal);
    try { localStorage.setItem("ai_brief_collapsed", String(nextVal)); } catch { /* storage unavailable */ }
  };

  const { data: brief, isLoading } = useQuery({
    queryKey: ["daily-brief", todayStr, user?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("daily_briefs")
        .select("*")
        .eq("created_by", user.id)
        .eq("date", todayStr)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    enabled: !!user,
    staleTime: 10 * 60 * 1000,
  });

  if (isLoading) return null;

  if (!brief) {
    if (hideWhenEmpty) return null;
    return (
      <Card>
        <CardContent className="pt-5 pb-5 px-4 flex flex-col items-center text-center gap-3">
          <div className="p-3 rounded-full bg-teal/10">
            <Bot className="w-5 h-5 text-teal" />
          </div>
          <div>
            <p className="text-sm font-bold text-ink">No brief for today yet</p>
            <p className="text-xs font-semibold text-muted-2 mt-1 max-w-xs">
              Your coaching brief lands here once today's data is in. Check back, or review your recent briefs.
            </p>
          </div>
          <Button asChild variant="dim" className="min-h-[44px] text-muted-2 text-xs gap-1.5">
            <Link to="/brief-history">
              <History className="w-3.5 h-3.5" /> View past briefs
            </Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  const json = brief.brief_json || {};
  const generatedAt = brief.generated_at ? format(parseISO(brief.generated_at), "h:mm a") : null;

  return (
    <Card>
      <CardHeader className={`pt-4 px-4 ${isCollapsed ? 'pb-4' : 'pb-0'}`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-col min-w-0">
            <CardTitle className="text-micro text-ink flex items-center gap-2 min-w-0">
              <Bot className="w-4 h-4 text-teal shrink-0" />
              <span className="truncate">AI Daily Brief</span>
            </CardTitle>
            {generatedAt && (
              <span className="sm:hidden font-technical tabular-nums text-caption font-medium text-ink whitespace-nowrap mt-0.5 pl-6">Generated {generatedAt}</span>
            )}
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {generatedAt && (
              <span className="hidden sm:inline font-technical tabular-nums text-caption font-medium text-ink whitespace-nowrap">Generated {generatedAt}</span>
            )}
            {/* In-card 'History' pill removed: the BRIEF HISTORY sub-tab in the
                Layout header is the single canonical path to past briefs, so this
                pill was a redundant third affordance on the same screen. */}
            <button
              onClick={toggleCollapse}
              aria-label={isCollapsed ? "Expand brief" : "Collapse brief"}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center -mr-1 transition-colors duration-200 [transition-timing-function:var(--ease)] rounded group"
            >
              <span className="grid place-items-center w-7 h-7 rounded-full bg-charcoal-surface2 rounded-control text-muted-2 group-hover:text-ink transition-colors duration-200 [transition-timing-function:var(--ease)]">
                {isCollapsed ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
              </span>
            </button>
          </div>
        </div>
      </CardHeader>

      {!isCollapsed && (
        <>
          {json.insight && (
            <div className="mx-4 mt-3 mb-1 flex items-start gap-2.5 p-3 bg-charcoal-surface2 rounded-control">
              <Lightbulb className="w-3.5 h-3.5 text-teal shrink-0 mt-0.5" />
              <p className="text-body font-semibold text-ink leading-[1.55]">{json.insight}</p>
            </div>
          )}

          <div className="mt-2 mb-1">
            {(() => {
              // Every coach starts COLLAPSED. Auto-opening the first one painted
              // its teal active-chip on load, making teal read as decoration
              // rather than a user-chosen active state — and teal is reserved as
              // the single primary-action / active signal. With nothing
              // auto-open, the collapsed rows now lead with their datum (see
              // CoachSection), so the brief is still scannable without spending
              // teal. Only render coaches that have content — a section with no
              // body is a dead toggle (chevron flips, nothing expands).
              const withContent = COACHES.filter(c => json[c.key]);
              return withContent.map((coach) => (
                <CoachSection
                  key={coach.key}
                  coach={coach}
                  content={json[coach.key]}
                  defaultOpen={false}
                />
              ));
            })()}
          </div>

          <ul className="mx-4 mb-4 mt-2 space-y-1" aria-label="Daily habits">
            {reminders.map((r) => (
              <li key={r.id} className="text-caption text-ink-secondary">{r.text}</li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}
