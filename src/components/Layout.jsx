import { Fragment, useState, useRef, useEffect } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useProfile, useSyncProfileTimezone } from "@/hooks/useUserQueries";
import { useGlobalAutoFinish } from "@/hooks/useGlobalAutoFinish";
import { useQueryClient } from "@tanstack/react-query";
import { useActiveWorkoutSession } from "@/hooks/useActiveWorkoutSession";
import { Activity, Dumbbell, BarChart3, UtensilsCrossed, HeartPulse, Brain, Plus, ChevronLeft, ChevronRight } from "lucide-react";
import { format } from "date-fns";
import { nowInTz } from "@/utils/dateUtils";
import CalculatorsModal from "@/components/CalculatorsModal";
import WeighInModal from "@/components/WeighInModal";
import QuickAddMenu from "@/components/ui/QuickAddMenu";
import { UserAvatar } from "@/components/ui/UserAvatar";
import Logo from "@/components/Logo";
import { cn } from "@/components/ui";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import QuickCapture from "@/components/QuickCapture";

// Decision-first IA: Today (the home) → Train → Fuel → Body → Analyze.
// Each top-level section owns a set of sub-routes; `matches` drives active state.
// `children` are the section's sub-tabs, surfaced in the desktop sidebar as an
// indented column under the active section (deep-linked via path or ?tab=).
//
// `mobileStrip` opts a section into the Layout-level mobile sub-tab strip (a
// horizontal pill row under the mobile header that mirrors the desktop sidebar
// children). Only set it on sections whose children are *separate routes* with
// no in-page tab strip of their own (Body, Analyze). Train and Fuel render
// their own in-page <SubTabs>, so a Layout strip there would duplicate.
const qp = (loc, key, dflt = "") => new URLSearchParams(loc.search).get(key) || dflt;

const navigationItems = [
  { title: "Today", url: "/today", icon: Activity,
    matches: ["/today"] },
  { title: "Train", url: "/train", icon: Dumbbell,
    matches: ["/train", "/workouts", "/program-builder", "/create-workout",
              "/quick-workout", "/schedule", "/workout-detail", "/program/"],
    children: [
      { label: "Schedule", url: "/train?tab=schedule",
        active: (l) => l.pathname.startsWith("/train") && qp(l, "tab", "schedule") === "schedule" },
      { label: "Library", url: "/train?tab=library",
        active: (l) => l.pathname.startsWith("/train") && qp(l, "tab") === "library" },
      { label: "Programs", url: "/train?tab=programs",
        active: (l) => l.pathname.startsWith("/train") && qp(l, "tab") === "programs" },
      { label: "Activity", url: "/train?tab=activity-log",
        active: (l) => l.pathname.startsWith("/train") && qp(l, "tab") === "activity-log" },
    ] },
  { title: "Fuel", url: "/fuel", icon: UtensilsCrossed,
    matches: ["/fuel", "/supplements", "/log"],
    // Mirror Fuel's in-page SubTabs exactly: Nutrition / Body / Hydration.
    // (The page reads ?tab=body and ?tab=hydration; the old "wellness" alias
    // silently resolved to Body and there was no Hydration entry at all.)
    children: [
      { label: "Nutrition", url: "/fuel",
        active: (l) => l.pathname.startsWith("/fuel") && !["body", "hydration"].includes(qp(l, "tab")) },
      { label: "Body", url: "/fuel?tab=body",
        active: (l) => l.pathname.startsWith("/fuel") && qp(l, "tab") === "body" },
      { label: "Hydration", url: "/fuel?tab=hydration",
        active: (l) => l.pathname.startsWith("/fuel") && qp(l, "tab") === "hydration" },
    ] },
  { title: "Recovery", url: "/athlete-state", icon: HeartPulse,
    matches: ["/athlete-state", "/recovery", "/physique", "/coach", "/lifts"],
    mobileStrip: true,
    children: [
      { label: "Overview", url: "/athlete-state",
        active: (l) => l.pathname.startsWith("/athlete-state") },
      { label: "HRV & sleep", url: "/recovery",
        active: (l) => l.pathname.startsWith("/recovery") },
      { label: "Physique", url: "/physique",
        active: (l) => l.pathname.startsWith("/physique") },
      { label: "Coach", url: "/coach",
        active: (l) => l.pathname.startsWith("/coach") },
      // Lifts (phase 2b): the e1RM progress chart used to have no route at
      // all (ExerciseProgressChart only rendered inside the unimported
      // ProgressContent.jsx). Real sub-tab now, same as its siblings.
      { label: "Lifts", url: "/lifts",
        active: (l) => l.pathname.startsWith("/lifts") },
    ] },
  // Mind owns its OWN nav home so /mind lights a Mind dock entry, not Analyze.
  // Mind renders an in-page <SubTabs> (Capture / Reading / Study / Skills) plus a
  // "Mind" section title, so it must NOT opt into the Layout mobileStrip — a strip
  // here would duplicate Mind's in-page tabs. dock:false demotes it like Analyze:
  // it has no permanent dock slot, but the "append active demoted section" rule
  // below paints a transient Mind dock slot (and lights it) while /mind is the
  // current surface, so the dock reads "Mind", not a muted Analyze.
  // Dock is a fixed five: Today, Train, +, Fuel, Recovery. Demoted sections
  // (Mind, Analyze) never add a 6th slot; they live in the avatar menu and
  // light Recovery, their dock home, as the "you are here" signal.
  { title: "Mind", url: "/mind", icon: Brain, dock: false, dockHome: "Recovery",
    matches: ["/mind"] },
  // Analyze reads as Brief + History. /career is matched here so Career rides the
  // Analyze section: its dock highlight lights the demoted Analyze parent and its
  // mobile strip is Analyze's. Career is NOT a sub-tab child (no Career pill) — it
  // is a sibling review surface that lives under the Analyze parent for "you are
  // here" signal only, until it earns a dedicated home. Mind moved to its own
  // section above, so /mind is no longer matched here.
  // Analyze is demoted out of the dock (dock:false): per the IA audit both Body
  // and Analyze are over-promoted review surfaces, and a tighter dock reads
  // cleaner with less per-slot crowding. Analyze still owns its sidebar entry,
  // route matching, and the mobile sub-tab strip — only the permanent dock icon
  // is dropped. Reach it via the sidebar (desktop) or its strip pills (mobile);
  // the transient-demoted-slot rule lights the dock when it is the live surface.
  { title: "Analyze", url: "/insights", icon: BarChart3, dock: false, dockHome: "Recovery",
    matches: ["/insights", "/brief-history", "/career"],
    mobileStrip: true,
    children: [
      { label: "Daily Brief", url: "/insights",
        active: (l) => l.pathname.startsWith("/insights") },
      { label: "Brief history", url: "/brief-history",
        active: (l) => l.pathname.startsWith("/brief-history") },
    ] },
];

function isNavActive(item, pathname) {
  return (item.matches || [item.url]).some(
    (p) => pathname === p || pathname.startsWith(p)
  );
}

// Avatar menu: the mobile route to the demoted sections plus Profile.
const ACCOUNT_MENU = [
  { label: "Profile", url: "/profile" },
  { label: "Mind", url: "/mind" },
  { label: "Analyze", url: "/insights" },
  { label: "Career", url: "/career" },
];

function AccountMenu({ profile }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const location = useLocation();
  useEffect(() => {
    if (!open) return;
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative shrink-0 -mr-1.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Account menu"
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex items-center justify-center min-h-tap min-w-tap rounded-pill active:scale-[0.94] transition-transform duration-fast"
      >
        <UserAvatar
          url={profile?.avatar_url}
          name={profile?.display_name || profile?.username}
          size="sm"
          className="w-8 h-8 border border-charcoal-border"
        />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Account"
          className="absolute right-0 top-full mt-1 w-56 py-1 rounded-control bg-charcoal-surface border border-charcoal-border shadow-elev-2 z-[10000]"
        >
          {ACCOUNT_MENU.map((m) => {
            const on = location.pathname.startsWith(m.url);
            return (
              <Fragment key={m.url}>
                {m.label === "Mind" && (
                  <div role="separator" className="mt-1 px-4 pt-2 pb-1 text-micro text-ink-faint border-t border-charcoal-border">
                    More
                  </div>
                )}
              <Link
                to={m.url}
                role="menuitem"
                onClick={() => setOpen(false)}
                aria-current={on ? "page" : undefined}
                className={cn(
                  "flex items-center min-h-tap px-4 text-body transition-colors duration-fast hover:bg-charcoal-surface2 focus-visible:outline-none focus-visible:bg-charcoal-surface2",
                  on ? "text-ink font-semibold" : "text-ink-secondary"
                )}
              >
                {m.label}
              </Link>
              </Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Wordmark() {
  // The name is typed "OptiGains", one neutral ink voice, no hue.
  return (
    <span className="text-title select-none whitespace-nowrap tracking-[-0.02em]">
      OptiGains
    </span>
  );
}

// Tab-root pages get the large, bold, left-aligned MacroFactor-style title
// (30-34px) + a one-line muted subtitle + the avatar on the same row.
// Everything else keeps the smaller default title treatment unless it's a
// drill-down page (below).

// Drill-down pages that already have their own in-page back navigation get a
// compact, centered title + a back chevron in the Layout header instead —
// this does NOT add new navigation, it just gives the existing "go back"
// affordance a consistent chrome position. navigate(-1) mirrors what each of
// these pages' own in-page back links already do (return to the prior route).
const DRILL_DOWN_PAGES = new Set(["WorkoutDetail", "ProgramDetail", "ProgramBuilder", "QuickWorkout", "BriefHistory"]);

// Where the back chevron sends him when there's no in-app history to pop
// (see the isDrillDown back button below) -- each drill-down's logical
// parent tab, not a bare page reload of the drill-down itself.
const DRILL_DOWN_ROOTS = {
  WorkoutDetail: "/train",
  ProgramDetail: "/train",
  ProgramBuilder: "/train",
  QuickWorkout: "/train",
  BriefHistory: "/today",
};

export default function Layout({ children, currentPageName }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { profile, settled: profileSettled } = useProfile();
  useSyncProfileTimezone();
  // App-wide backstop for the 3h auto-finish rule (see useGlobalAutoFinish):
  // runs on every route Layout wraps, not just the workout page itself, so a
  // forgotten Finish gets caught whichever page he opens next. `ready` holds
  // the sweep off until the profile query has actually settled for this user
  // (r6 review, major: `!isLoading` alone reads false for one render while a
  // disabled->enabled query is still spinning up, before it's fetched
  // anything -- `settled` from useProfile requires isFetched/isSuccess or an
  // error, so the sweep never runs against an unconfirmed timezone). Once
  // settled, a profile with no timezone set falls back to the device's own
  // timezone explicitly, rather than relying on localDateOf's implicit
  // fallback deep inside the write path.
  useGlobalAutoFinish(
    profile?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
    profileSettled
  );
  // The ONE resume surface for an in-progress workout (Today and Train no
  // longer carry their own). Hidden on /workout-detail, where he already is
  // the session. Every route change refetches the read-only session query so
  // finishing or cancelling never leaves a stale banner behind on the next
  // page. UI only: never writes the session or the active flag.
  const queryClient = useQueryClient();
  const { activeSession, path: activeSessionPath } = useActiveWorkoutSession();
  useEffect(() => {
    queryClient.invalidateQueries({ queryKey: ["activeWorkoutSession"] });
  }, [location.pathname, queryClient]);
  const showResumeBanner = !!(activeSession?.isFresh && activeSessionPath) && !location.pathname.startsWith("/workout-detail")
    // Today's session hero carries Continue itself; one resume surface per screen.
    && location.pathname !== "/today";
  const [showCalculators, setShowCalculators] = useState(false);
  // Bridge for pages whose own FAB is suppressed (e.g. the active workout
  // logger, whose kebab now carries "Calculators" per Phase A) to reach this
  // Layout-owned modal without threading new props/context down. Layout is
  // the single owner of showCalculators either way.
  useEffect(() => {
    const openCalculators = () => setShowCalculators(true);
    window.addEventListener("open-calculators", openCalculators);
    return () => window.removeEventListener("open-calculators", openCalculators);
  }, []);
  const [showNoteModal, setShowNoteModal] = useState(false);
  const [showWeighIn, setShowWeighIn] = useState(false);
  // Weigh-in bridge: any page can open the Layout-owned weigh-in sheet with
  //   window.dispatchEvent(new CustomEvent("optigains:open-weighin"))
  useEffect(() => {
    const openWeighIn = () => setShowWeighIn(true);
    window.addEventListener("optigains:open-weighin", openWeighIn);
    return () => window.removeEventListener("optigains:open-weighin", openWeighIn);
  }, []);
  // Quick-add: the raised '+' in the mobile dock's center slot (and a small
  // sidebar trigger on desktop) opens the existing tiered quick-add menu
  // (QuickAddMenu.jsx) as a controlled bottom sheet / fan-out. This replaces
  // the old floating FAB, which owned its own open state and its own fixed
  // trigger button.
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const mobileHeaderRef = useRef(null);
  const stripScrollRef = useRef(null);
  const [stripOverflows, setStripOverflows] = useState(false);

  // iOS resolves `position: fixed` against the LAYOUT viewport, and the software
  // keyboard does not shrink it — it SCROLLS it. So bottom-anchored chrome (the
  // dock, the workout logging action bar, the Profile save bar) stays glued to a
  // viewport bottom that is now behind the keyboard, and drifts up into the middle
  // of the visible area. Publish the keyboard's inset so those bars can subtract it
  // and stay pinned to the VISUAL viewport bottom, where the user actually is.
  // Resolves to 0px with no keyboard, so it's a no-op on desktop and on Android
  // (which resizes the layout viewport instead of scrolling it).
  // iOS fires visualViewport `resize` DURING the keyboard's open/close animation,
  // so a reading can land on a half-retracted keyboard and then never be corrected
  // — no further event arrives once the animation settles. That latched inset is
  // what strands the logging action bar in the middle of the screen. Every event
  // therefore schedules a settle re-measure (next frame + after the ~250ms
  // animation), and a blur schedules one too, since dismissing the keyboard by
  // scrolling does not reliably emit a final resize.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;   // --keyboard-inset stays at its 0px :root default
    let rafId = null;
    let timerId = null;
    const measure = () => {
      const inset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.documentElement.style.setProperty("--keyboard-inset", `${inset}px`);
    };
    const updateKeyboardInset = () => {
      measure();
      if (rafId) cancelAnimationFrame(rafId);
      if (timerId) clearTimeout(timerId);
      rafId = requestAnimationFrame(measure);
      timerId = setTimeout(measure, 300);
    };
    updateKeyboardInset();
    vv.addEventListener("resize", updateKeyboardInset);
    vv.addEventListener("scroll", updateKeyboardInset);
    window.addEventListener("focusout", updateKeyboardInset);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      if (timerId) clearTimeout(timerId);
      vv.removeEventListener("resize", updateKeyboardInset);
      vv.removeEventListener("scroll", updateKeyboardInset);
      window.removeEventListener("focusout", updateKeyboardInset);
    };
  }, []);

  useEffect(() => {
    const updateHeaderHeight = () => {
      const mobileHeader = mobileHeaderRef.current;
      let height = 0;
      if (mobileHeader && getComputedStyle(mobileHeader).display !== "none") {
        height = mobileHeader.getBoundingClientRect().height;
      }
      document.documentElement.style.setProperty("--layout-header-height", `${height}px`);
    };

    updateHeaderHeight();
    window.addEventListener("resize", updateHeaderHeight);
    return () => window.removeEventListener("resize", updateHeaderHeight);
    // Tab-root vs. drill-down headers render at different heights (30-34px
    // title vs. compact centered title), so a route change alone can change
    // --layout-header-height without a window resize firing. Re-measure on
    // every navigation too, or the sticky sub-tab strip below can latch onto
    // a stale top offset from the previous page's header.
  }, [location.pathname]);

  // Gate the right-edge scroll-fade behind a real overflow check so it never
  // renders a false "scrollable" affordance when the strip's pills already fit
  // (e.g. on /today, which has no sub-tab pills — only the two utilities).
  useEffect(() => {
    const el = stripScrollRef.current;
    if (!el) {
      setStripOverflows(false);
      return;
    }
    const measure = () => setStripOverflows(el.scrollWidth > el.clientWidth + 1);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [location.pathname, location.search]);

  const pageDisplayName = {
    Today: "Today",
    Fuel: "Fuel",
    Train: "Train",
    Insights: "Analyze",
    Physique: "Physique",
    Workouts: "Train",
    FoodTracker: "Fuel",
    Schedule: "Schedule",
    WeeklySchedule: "Schedule",
    Mind: "Mind",
    Career: "Career",
    Profile: "Profile",
    WorkoutDetail: "Workout",
    QuickWorkout: "Quick workout",
    CreateWorkout: "Create workout",
    ProgramDetail: "Program",
    ProgramBuilder: "Program builder",
    AthleteState: "Recovery",
    Recovery: "HRV & sleep",
    BriefHistory: "Brief history",
  }[currentPageName] || currentPageName || "Home";

  // Per-page contextual subtitle for the mobile header. Defaults to today's
  // date; a page can override (or `null` to suppress) when the date is
  // misleading — e.g. a history list isn't "today".
  // One header pattern on every tab root: Gauge + title + today's date.
  // Drill-downs use the compact centered back-title instead (no subtitle).
  const mobileSubtitle = format(nowInTz(), "EEEE, MMMM d");

  const isDrillDown = DRILL_DOWN_PAGES.has(currentPageName);

  // The active top-level section. Its cross-route children populate the mobile
  // sub-tab strip when the section opts in (mobileStrip:true); sections with an
  // in-page <SubTabs> (Train/Fuel) or none (Today) show no pills.
  const activeSection = navigationItems.find((item) => isNavActive(item, location.pathname));
  // Render the sub-tab strip only when there's a genuine active section that opts
  // into the strip AND the current route is a real child of it (one of the
  // children's `active` predicates fires). This stops an IA orphan that merely
  // shares a `matches` prefix — or a section route with no matching child tab —
  // from painting an empty/half-active pill row.
  const hasSubTabs = !!(
    activeSection?.mobileStrip &&
    activeSection.children?.some((c) => c.active(location))
  );

  // The mobile dock carries only the primary sections (dock !== false). Demoted
  // sections (Analyze) stay in the sidebar + mobile sub-tab strip but drop the
  // dock slot, so the dock reads cleaner with fewer, larger thumb targets.
  // BUT the dock must always answer "you are here": when the active section is a
  // demoted one (e.g. /insights → Analyze), it lights no primary slot, leaving
  // the whole dock muted under an "Analyze" title. To restore the signal without
  // re-promoting the section everywhere, append the active demoted section as a
  // transient extra dock slot only while it's the current surface.
  // Fixed five-slot dock on every route: four primary sections + the '+'.
  // A demoted section never adds a slot; it lights its dockHome instead.
  const dockItems = navigationItems.filter((item) => item.dock !== false);
  const dockActiveTitle = activeSection
    ? (activeSection.dock === false ? activeSection.dockHome : activeSection.title)
    : null;
  // The raised '+' always sits in the dock's center slot (like MacroFactor),
  // between Train and Fuel — i.e. after the first two primary items. Any
  // transient demoted section appended above lands after Body, to the right
  // of the '+', never disturbing its fixed position.
  const dockLeftItems = dockItems.slice(0, 2);
  const dockRightItems = dockItems.slice(2);

  // The mobile dock is suppressed on /program-builder and /create-workout:
  // those screens own a full-width sticky footer (save/next CTA), so the
  // floating dock would stack under it and together they cover ~20% of the
  // viewport. Suppress HERE only.
  const showDock = !["/program-builder", "/create-workout"].some((p) => location.pathname.startsWith(p));

  const renderDockLink = (item) => {
    const isActive = item.title === dockActiveTitle;
    return (
      <Link
        key={item.title}
        to={item.url}
        aria-current={isActive ? "page" : undefined}
        className={cn(
          "relative flex flex-col items-center justify-center gap-0.5 min-h-tap min-w-0 transition-colors duration-base ease-out active:scale-[0.94]",
          isActive ? "text-ink" : "text-ink-faint hover:text-ink-muted"
        )}
      >
        {/* One 2px reading tick on the dock's top rule marks the current section. */}
        <span
          aria-hidden="true"
          className={cn(
            "absolute top-0 h-0.5 w-6 bg-brand transition-opacity duration-base",
            isActive ? "opacity-100" : "opacity-0"
          )}
        />
        <item.icon className="w-5 h-5" strokeWidth={isActive ? 2 : 1.7} />
        <span className="text-micro normal-case tracking-normal truncate max-w-full">{item.title}</span>
      </Link>
    );
  };

  return (
    <>
      <div
        data-layout-root
        className="min-h-screen flex w-full"
        style={{ "--dock-offset": showDock ? "var(--dock-total-height)" : "0px" }}
      >
        {/* Desktop — floating glass sidebar (the dk-side) */}
        <aside
          className="hidden lg:flex flex-col w-[216px] shrink-0 sticky top-4 ml-4 my-4 rounded-module bg-charcoal-surface border border-charcoal-border px-3 pt-6 pb-4"
          style={{ height: "calc(100vh - 2rem)" }}
        >
          <Link to="/today" className="flex items-center gap-2 px-3 pb-6">
            <Logo className="w-7 h-7" />
            <Wordmark />
          </Link>

          <nav className="flex flex-col gap-1">
            {navigationItems.map((item) => {
              const isActive = isNavActive(item, location.pathname);
              return (
                <div key={item.title}>
                  {/* Quiet divider: core four above, Mind and Analyze below. */}
                  {item.title === "Mind" && (
                    <div role="separator" className="my-2 mx-3 border-t border-charcoal-border" />
                  )}
                  <Link
                    to={item.url}
                    className={cn(
                      "flex items-center gap-3 px-3 min-h-tap rounded-control text-body font-semibold transition-colors duration-base ease-out",
                      isActive ? "text-ink bg-charcoal-surface2" : "text-ink-faint hover:text-ink"
                    )}
                  >
                    <item.icon className="w-5 h-5" strokeWidth={isActive ? 2 : 1.7} />
                    {item.title}
                  </Link>
                  {/* Sub-tabs of the active section, indented off the parent */}
                  {isActive && item.children && (
                    <div className="ml-[27px] pl-3 my-1 border-l border-charcoal-border flex flex-col gap-px">
                      {item.children.map((c) => {
                        const on = c.active(location);
                        return (
                          <Link
                            key={c.label}
                            to={c.url}
                            className={`px-2 py-1.5 rounded-control text-caption font-semibold transition-colors duration-base ease-out ${
                              on
                                ? "text-ink bg-charcoal-surface2"
                                : "text-ink-faint hover:text-ink-muted"
                            }`}
                          >
                            {c.label}
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </nav>

          <div className="mt-auto px-2.5">
            <div className="flex items-center justify-between px-0.5">
              <span className="text-micro text-ink-faint">
                {format(nowInTz(), "EEE MMM d")}
              </span>
              <div className="flex items-center gap-2">
                {/* Desktop quick-add trigger — the sidebar's equivalent of the
                    mobile dock's raised '+'. Opens the same controlled
                    QuickAddMenu, which still renders its own desktop fan-out. */}
                <button
                  type="button"
                  onClick={() => setQuickAddOpen(true)}
                  aria-label="Quick add"
                  aria-haspopup="menu"
                  aria-expanded={quickAddOpen}
                  data-testid="quick-add-button-desktop"
                  className="flex items-center justify-center w-8 h-8 rounded-control bg-brand text-charcoal transition-transform duration-fast ease-out active:scale-[0.94]"
                >
                  <Plus className="w-4 h-4" strokeWidth={2.5} />
                </button>
                <ThemeToggle />
                <Link to="/profile">
                  <UserAvatar
                    url={profile?.avatar_url}
                    name={profile?.display_name || profile?.username}
                    size="sm"
                    className="w-8 h-8 border border-charcoal-border"
                  />
                </Link>
              </div>
            </div>
          </div>
        </aside>

        <div className="flex-1 flex flex-col min-w-0 min-h-screen">
          {/* Mobile top header — title voice + the gold deadline chip. Pad the
              top by the safe-area inset so it sits below the status bar.
              Tab-root pages (Today/Train/Fuel/Body) get a large bold
              left-aligned title with the avatar on the same row; drill-down
              pages that already have their own back navigation get a
              compact centered title + back chevron instead. */}
          <header
            ref={mobileHeaderRef}
            data-mobile-header
            className="px-gutter py-2.5 sticky top-0 z-[9998] flex items-center gap-3 lg:hidden border-b border-charcoal-borderSoft"
            style={{
              // max() gives a 0.75rem (12px) minimum so the title clears the
              // status bar even when env(safe-area-inset-top) resolves to 0
              // (non-notch viewports + the audit harness), and adds the real
              // inset on notch devices so 'Quick Workout' is never clipped at
              // its top edge. items-center shares this inset with the avatar
              // pill on the right, so it isn't pressed to the very top edge.
              paddingTop: "max(0.75rem, calc(0.5rem + env(safe-area-inset-top, 0px)))",
              background: "var(--color-bg)",
            }}
          >
            {isDrillDown ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    // A deep link straight into a drill-down (push
                    // notification, shared link, or a PWA cold-launch that
                    // resumed on this exact route) has no prior history
                    // entry in this session. navigate(-1) there either
                    // no-ops or, worse, pops a standalone iOS PWA out of its
                    // own installed app shell. history.state?.idx is 0 (or
                    // missing) only when there's nowhere real to go back to;
                    // fall back to the drill-down's own logical tab root.
                    if (!window.history.state?.idx) {
                      navigate(DRILL_DOWN_ROOTS[currentPageName] || "/today", { replace: true });
                    } else {
                      navigate(-1);
                    }
                  }}
                  aria-label="Back"
                  className="shrink-0 flex items-center justify-center min-h-tap min-w-tap -ml-2 text-ink active:scale-[0.94] transition-transform duration-fast"
                >
                  <ChevronLeft className="w-6 h-6" strokeWidth={2} />
                </button>
                <div className="flex-1 min-w-0 text-center">
                  <h1 className="text-title truncate">{pageDisplayName}</h1>
                </div>
                {/* Spacer mirrors the back button's width so the title stays
                    visually centered in the row instead of drifting right. */}
                <div className="shrink-0 min-h-tap min-w-tap" aria-hidden="true" />
              </>
            ) : (
              <>
                <Link to="/today" aria-label="OptiGains, Today" className="shrink-0 flex items-center justify-center min-h-tap min-w-tap -ml-2.5">
                  <Logo className="w-7 h-7" aria-hidden="true" />
                </Link>
                <div className="flex-1 min-w-0">
                  <h1 className="text-display truncate">
                    {pageDisplayName}
                  </h1>
                  {mobileSubtitle && (
                    // text-ink-secondary (72%) not text-muted-2 (50%): the date
                    // subtitle read too dim on charcoal; secondary is the AA-safe
                    // secondary-contrast tier.
                    <div className="text-caption text-ink-secondary truncate">
                      {mobileSubtitle}
                    </div>
                  )}
                </div>
                <AccountMenu profile={profile} />
              </>
            )}
          </header>

          {/* Mobile sub-tab strip — mirrors the desktop sidebar children for the
              active section (Body / Analyze sub-routes only). It renders ONLY when
              the section opts in AND a child tab is active, so it never paints an
              empty band on sections that own their in-page tabs (Train/Fuel) or
              have none (Today). The Calculators / Stream-Note utilities are not
              duplicated here, they live in the global quick-add menu, so the
              row stays a clean tab strip instead of an orphaned 'Tools' toolbar. */}
          {hasSubTabs && (
            <div
              className="lg:hidden sticky z-[9997] bg-charcoal border-b border-charcoal-borderSoft"
              style={{ top: "var(--layout-header-height, 0px)" }}
            >
              <div className="relative">
                {/* h-12 band + min-h-[44px] pills so every tab meets the 44px touch
                    minimum. pr-[18px] keeps the last pill off the viewport edge so a
                    trailing tab is never flush-clipped, and lets the scroll-fade sit
                    over padding. */}
                <div ref={stripScrollRef} className="flex items-center gap-1.5 px-gutter h-12 overflow-x-auto no-scrollbar">
                  {activeSection.children.map((c) => {
                    const on = c.active(location);
                    return (
                      <Link
                        key={c.label}
                        to={c.url}
                        // Active sub-tab is a NEUTRAL selected pill, never the teal
                        // action color (--color-brand). Teal is the single
                        // primary-action color and the dock's sole 'you are here';
                        // a teal sub-tab fill would both out-shout real CTAs and
                        // paint a second teal active state for the same section. A
                        // solid surface fill (--color-surface) + full-ink label
                        // reads as a lifted, clearly-selected pill against the
                        // translucent glass-elevated track without borrowing teal.
                        className={`shrink-0 px-3 min-h-[44px] inline-flex items-center rounded-pill text-micro whitespace-nowrap transition-colors duration-base ease-out ${
                          on
                            ? "text-ink bg-charcoal-surface2"
                            // Inactive: text-ink-secondary (0.72) not text-ink-muted
                            // (0.50). Muted fell below AA 4.5:1 on the glass-elevated
                            // track for labels like 'DAILY BRIEF'; secondary clears
                            // it while still reading dimmer than the active pill.
                            : "text-ink-secondary hover:text-ink"
                        }`}
                      >
                        {c.label}
                      </Link>
                    );
                  })}
                </div>
                {/* Right-edge scroll-fade — only when the row truly overflows, so
                    it never paints a false "scrollable" hint. Non-interactive so
                    taps pass through. */}
                {stripOverflows && (
                  <div
                    className="pointer-events-none absolute inset-y-0 right-0 w-8"
                    style={{ background: "linear-gradient(to right, transparent, var(--color-bg))" }}
                    aria-hidden="true"
                  />
                )}
              </div>
            </div>
          )}

          {/* Main content. Bottom padding is the shared --dock-clearance token
              (+ a small gap + safe-area) rather than a magic 7rem, so the dock
              offset is single-sourced with the sticky save-bar / footer
              consumers (Profile save bar, ProgramBuilder footer). */}
          <main className="flex-1 flex flex-col min-h-0">
            {/* Dock bottom clearance lives on the CONTENT div, not <main>.
                <main> is flex-1 + min-h-0, so on a short page it collapses to the
                remaining viewport height and any paddingBottom set on it gets
                clipped; on a tall scrolling page (Recovery/AthleteState) the
                content overflows past main's box and main's padding never reaches
                below the last card, so the HRV sparkline / BODY ANALYTICS card
                slid under the floating dock. Pinning the clearance to the actual
                content wrapper makes the reserved space travel WITH the content
                so the last in-flow element always clears the dock (lg: no dock,
                so drop it). The quick-add '+' now lives inside the dock itself
                (no more separately-floated FAB), so a single dock-clearance
                reservation covers both. */}
            <div
              className="flex-1 min-h-0 content-bottom-clearance"
              style={{ "--content-pb": "calc(var(--dock-clearance) + 16px)" }}
            >
              {/* Content column: centered and capped at the wide page width
                  (1180px). Pages narrow further with <PageContainer>. */}
              <div className="mx-auto w-full max-w-page-wide">
                {showResumeBanner && (
                  <div className="mx-auto w-full max-w-page px-4 pt-3">
                    <Link
                      to={activeSessionPath}
                      data-testid="resume-workout-banner"
                      className="flex items-center justify-between gap-3 min-h-tap px-4 rounded-control border border-charcoal-border bg-charcoal-surface2 text-ink t-body font-semibold transition-transform duration-fast ease-out active:scale-[0.98]"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <Activity className="w-4 h-4 shrink-0 text-brand" aria-hidden="true" />
                        <span className="truncate">Workout in progress. Continue</span>
                      </span>
                      <ChevronRight className="w-4 h-4 shrink-0 text-ink-muted" aria-hidden="true" />
                    </Link>
                  </div>
                )}
                {children}
              </div>
            </div>
          </main>
        </div>
      </div>

      {/* Mobile — the floating liquid-glass dock. 4 primary sections plus a
          raised center '+' (MacroFactor-style quick add) in a fixed middle
          slot between Train and Fuel; Analyze is demoted to the
          sidebar/strip and, when it's the active surface, appends a 5th
          section slot to the RIGHT of the '+' so the '+' position never
          shifts. Suppressed on /program-builder, which owns a full-width
          sticky footer CTA. */}
      {showDock && (
      <nav
        data-mobile-dock
        aria-label="Primary"
        className="lg:hidden fixed inset-x-0 z-[9999] grid items-stretch bg-charcoal-surface border-t border-charcoal-border shadow-elev-2 px-2"
        style={{
          // Full-bleed flat dock: 64px body + the bottom safe area. The body
          // height is covered by --dock-total-height (80px) so content and
          // floated bars always clear it. --keyboard-inset keeps it on the
          // visual viewport bottom while the iOS keyboard is open.
          bottom: "var(--keyboard-inset)",
          height: "calc(64px + env(safe-area-inset-bottom))",
          paddingBottom: "env(safe-area-inset-bottom)",
          gridTemplateColumns: `repeat(${dockItems.length + 1}, minmax(0, 1fr))`,
        }}
      >
        {dockLeftItems.map(renderDockLink)}
        <div className="flex items-center justify-center">
          <button
            type="button"
            onClick={() => setQuickAddOpen(true)}
            aria-label="Quick add"
            aria-haspopup="menu"
            aria-expanded={quickAddOpen}
            data-testid="quick-add-button"
            className="flex items-center justify-center w-12 h-12 rounded-control bg-brand text-charcoal shadow-elev-2 transition-transform duration-fast ease-out active:scale-[0.94]"
          >
            <Plus className="w-6 h-6" strokeWidth={2.5} />
          </button>
        </div>
        {dockRightItems.map(renderDockLink)}
      </nav>
      )}

      {/* Quick-add menu — the tiered quick-add sheet (mobile bottom sheet /
          desktop fan-out), driven by the raised '+' in the dock (mobile) or
          the sidebar (desktop). Fully controlled: QuickAddMenu owns no open
          state or trigger of its own. */}
      <QuickAddMenu
        open={quickAddOpen}
        onClose={() => setQuickAddOpen(false)}
        onWeighIn={() => setShowWeighIn(true)}
        onCalculators={() => setShowCalculators(true)}
        onStreamNote={() => setShowNoteModal(true)}
      />
      <WeighInModal open={showWeighIn} onOpenChange={setShowWeighIn} />
      <CalculatorsModal
        isOpen={showCalculators}
        onClose={() => setShowCalculators(false)}
        weightUnit={profile?.weight_unit || "lbs"}
      />
      {/* sheetMinHeight="" opts this content-sparse capture sheet out of the
          default min-h-[40dvh] floor, otherwise the floor left a dead gap above
          the textarea. QuickCapture (embedded) already carries its own mt-auto so
          the Capture action self-anchors to the sheet bottom (thumb zone); the old
          mt-auto pt-2 wrapper was redundant. focusHue="violet" gives the capture
          field the Second-Brain (sleep/mind) identity hue on focus. */}
      <Dialog open={showNoteModal} onOpenChange={setShowNoteModal}>
        <DialogContent className="max-w-md flex flex-col" sheetMinHeight="">
          <DialogHeader>
            <DialogTitle>Stream to Second Brain</DialogTitle>
            <DialogDescription>
              A quick thought, dropped straight into your inbox.
            </DialogDescription>
          </DialogHeader>
          <QuickCapture
            embedded
            domain="general"
            placeholder="What's on your mind?"
            focusHue="violet"
            onCapture={() => setShowNoteModal(false)}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
