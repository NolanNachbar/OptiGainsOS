// Today's Aesthetic Villain protocol checklist: supplements with his doses and
// timing, sunlight, walks, sleep, grouped by when. Per-day checkmarks persist in
// localStorage (useAvProtocol). Groups collapse (only "daily" opens by default)
// and the avoid list is collapsed. His cautions are shown as his, with post IDs.

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { useAvProtocol, progress, WHEN_LABEL } from "@/hooks/useAvProtocol";
import { getTodayString } from "@/utils/dateUtils";

function Item({ item, checked, onToggle }) {
  const { label, dose } = item.checklist;
  return (
    <li className="flex items-start gap-3 px-4 py-3 min-h-11">
      <Checkbox
        checked={!!checked}
        onCheckedChange={() => onToggle(item.id)}
        aria-label={label}
        className="mt-0.5"
      />
      <div className="min-w-0 flex-1">
        <p className={`text-sm ${checked ? "text-ink-muted line-through" : "text-ink"}`}>{label}</p>
        {dose ? <p className="text-xs text-brand mt-0.5">{dose}</p> : null}
        {item.timing ? <p className="text-xs text-ink-muted mt-0.5">{item.timing}</p> : null}
        {item.his_caution ? (
          <p className="text-xs text-ink-muted mt-1">AV&apos;s caution: {item.his_caution}</p>
        ) : null}
        <p className="text-[11px] text-ink-muted/70 mt-1">AV {item.sources.join(", ")}</p>
      </div>
    </li>
  );
}

function Section({ title, open, onToggle, count, children }) {
  return (
    <section className="border-t border-charcoal-border">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="w-full flex items-center justify-between px-4 min-h-11 text-left"
      >
        <span className="text-sm font-medium text-ink">{title}</span>
        <span className="flex items-center gap-2 text-xs text-ink-muted">
          {count}
          <ChevronDown className={`w-4 h-4 transition-transform ${open ? "rotate-180" : ""}`} />
        </span>
      </button>
      {open ? <ul>{children}</ul> : null}
    </section>
  );
}

export default function AvProtocolCard({ date }) {
  const day = date || getTodayString();
  const { checked, toggle, groups, avoid } = useAvProtocol(day);
  const [open, setOpen] = useState({ daily: true });
  const flip = (k) => setOpen((o) => ({ ...o, [k]: !o[k] }));
  const all = progress(groups.flatMap((g) => g.items), checked);

  return (
    <div className="max-w-3xl mx-auto bg-charcoal-surface border-t border-charcoal-border">
      <div className="flex items-baseline justify-between px-4 pt-4 pb-2">
        <h2 className="text-base font-semibold text-ink">AV Protocol</h2>
        <span className="text-xs text-ink-muted">{all.done}/{all.total} today</span>
      </div>
      {groups.map((g) => {
        const p = progress(g.items, checked);
        return (
          <Section
            key={g.when}
            title={WHEN_LABEL[g.when]}
            count={`${p.done}/${p.total}`}
            open={!!open[g.when]}
            onToggle={() => flip(g.when)}
          >
            {g.items.map((i) => <Item key={i.id} item={i} checked={checked[i.id]} onToggle={toggle} />)}
          </Section>
        );
      })}
      <Section
        title="Avoid list"
        count={String(avoid.length)}
        open={!!open.avoid}
        onToggle={() => flip("avoid")}
      >
        {avoid.map((i) => <Item key={i.id} item={i} checked={checked[i.id]} onToggle={toggle} />)}
      </Section>
    </div>
  );
}
