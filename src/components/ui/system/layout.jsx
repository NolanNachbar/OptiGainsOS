import * as React from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "./cva";
import MetricTile from "./MetricTile";

/* ─────────────────────────────────────────────────────────────────────────
   Density layout primitives (goal: optigains-ui-density). Spacing uses the
   4/8/12/16/24/32/48 scale (tailwind `s-1..s-12` aliases + `.card-pad`), type
   uses the five named steps `.t-page` 28 / `.t-section` 18 / `.t-body` 15 /
   `.t-meta` 13 / `.t-metric` 40 (index.css).
   ───────────────────────────────────────────────────────────────────────── */

/* PageContainer
   Usage: <PageContainer>…</PageContainer> centers content at max ~760px.
          <PageContainer wide>…</PageContainer> allows ~1180px for 2-col pages
          (pair with a `lg:grid lg:grid-cols-[minmax(0,1fr)_360px] gap-6` child). */
export function PageContainer({ wide = false, as: Tag = "div", className = "", children, ...rest }) {
  return (
    <Tag
      className={cn("mx-auto w-full px-4 lg:px-6", wide ? "max-w-page-wide" : "max-w-page", className)}
      {...rest}
    >
      {children}
    </Tag>
  );
}

/* Section — collapsible accordion.
   Usage: <Section title="Breakfast" meta="420 kcal · 3 items" defaultOpen>…</Section>
          Controlled: <Section open={o} onOpenChange={setO} …/>.
   Collapsed content stays MOUNTED with the `hidden` attribute, so labels stay in
   the DOM for e2e/role queries. Trigger is a <button aria-expanded>. */
export function Section({
  title,
  meta,
  defaultOpen = false,
  open: openProp,
  onOpenChange,
  right,
  id,
  className = "",
  bodyClassName = "",
  children,
}) {
  const [inner, setInner] = React.useState(defaultOpen);
  const controlled = openProp !== undefined;
  const open = controlled ? openProp : inner;
  const autoId = React.useId();
  const bodyId = `${id || autoId}-body`;
  const toggle = () => {
    const next = !open;
    if (!controlled) setInner(next);
    onOpenChange?.(next);
  };
  return (
    <section id={id} className={cn("border-b border-charcoal-borderSoft", className)}>
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={toggle}
          className="flex flex-1 min-w-0 items-center gap-3 min-h-tap py-s-3 text-left rounded-control focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[rgba(var(--color-brand-rgb)/0.7)]"
        >
          <ChevronDown
            aria-hidden="true"
            className={cn("h-4 w-4 shrink-0 text-ink-faint transition-transform duration-base", open ? "" : "-rotate-90")}
          />
          <span className="t-section text-ink truncate">{title}</span>
          {meta != null && <span className="t-meta text-ink-secondary ml-auto shrink-0 tabular-nums">{meta}</span>}
        </button>
        {right}
      </div>
      <div id={bodyId} hidden={!open} className={cn("pb-s-4", bodyClassName)}>
        {children}
      </div>
    </section>
  );
}

/* MetricBlock — big number + label + optional trend/hint.
   Usage: <MetricBlock label="Remaining" value="1,240" unit="kcal" trend="-120" hint="of 2,512" />
          size="sm" renders the compact MetricTile instead (for grids of 4-6). */
export function MetricBlock({ label, value, unit, trend, trendColor, hint, accent, size = "lg", onClick, className = "" }) {
  if (size === "sm") {
    return <MetricTile label={label} value={value} unit={unit} delta={trend} deltaColor={trendColor} sub={hint} accent={accent} onClick={onClick} className={className} />;
  }
  const tc = trendColor || (trend == null ? undefined : String(trend).trim().startsWith("-") ? "var(--bad)" : accent || "var(--hue-teal)");
  const Comp = onClick ? "button" : "div";
  return (
    <Comp onClick={onClick} className={cn("flex flex-col gap-s-1 text-left", className)}>
      <span className="section-label">{label}</span>
      <div className="flex items-baseline gap-s-2">
        <span className="t-metric hero-metric text-ink">{value ?? "—"}</span>
        {unit && <span className="t-meta font-semibold text-ink-muted">{unit}</span>}
        {trend != null && <span className="t-meta font-technical font-bold" style={{ color: tc }}>{trend}</span>}
      </div>
      {hint && <span className="t-meta text-ink-muted">{hint}</span>}
    </Comp>
  );
}

/* StickyActionBar — one primary action (+ optional secondary).
   Usage: <StickyActionBar primary={<Button>Start Session</Button>} secondary={<Button variant="ghost">Skip</Button>} />
   Mobile: fixed above the dock (var(--dock-offset) set by Layout, + safe-area +
   keyboard inset) and renders an in-flow spacer so content is never hidden.
   Desktop (lg+): `desktop="sticky"` (default) sticks to the bottom of the
   scroll area inline; `desktop="top"` sticks under the page top; `desktop="inline"`
   is a plain row. */
export function StickyActionBar({ primary, secondary, children, desktop = "sticky", className = "" }) {
  const desk = {
    sticky: "lg:sticky lg:bottom-s-4",
    top: "lg:sticky lg:top-s-4 lg:order-first",
    inline: "lg:static",
  }[desktop] || "lg:sticky lg:bottom-s-4";
  return (
    <>
      <div aria-hidden="true" className="sticky-action-spacer lg:hidden" />
      <div
        role="group"
        aria-label="Primary actions"
        className={cn(
          "sticky-action-bar fixed inset-x-0 z-40 px-4 lg:inset-auto lg:z-20 lg:px-0",
          desk,
          className,
        )}
      >
        <div className="mx-auto flex w-full max-w-page items-center gap-s-2 bg-charcoal-surface border border-charcoal-border shadow-elev-2 rounded-control card-pad !py-s-2 lg:max-w-none">
          {children}
          {secondary && <div className="shrink-0">{secondary}</div>}
          {primary && <div className="flex-1 min-w-0 [&>*]:w-full [&>*]:min-h-12">{primary}</div>}
        </div>
      </div>
    </>
  );
}
