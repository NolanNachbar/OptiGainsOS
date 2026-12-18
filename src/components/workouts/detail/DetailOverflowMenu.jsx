import { useEffect, useRef, useState } from "react";
import { MoreHorizontal, Edit, Copy } from "lucide-react";

// Secondary workout actions (Edit / Clone) behind a ⋯ button so Start Logging
// Workout is the only primary on the detail page. Item names unchanged.
export default function DetailOverflowMenu({ onEdit, onClone, cloneDisabled }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const close = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  const item = "flex w-full items-center gap-2 px-3 min-h-tap text-body font-semibold text-ink hover:bg-charcoal-surface2 disabled:opacity-50 text-left";
  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        aria-label="More workout actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="min-h-tap min-w-tap flex items-center justify-center rounded-control text-ink-muted hover:text-ink hover:bg-charcoal-surface2 touch-manipulation"
      >
        <MoreHorizontal className="w-5 h-5" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full mt-1 z-50 w-48 py-1 rounded-control border border-charcoal-border bg-charcoal-surface shadow-lg">
          <button type="button" role="menuitem" className={item} onClick={() => { setOpen(false); onEdit(); }}>
            <Edit className="w-4 h-4" /> Edit Workout
          </button>
          <button type="button" role="menuitem" className={item} disabled={cloneDisabled} onClick={() => { setOpen(false); onClone(); }}>
            <Copy className="w-4 h-4" /> Clone
          </button>
        </div>
      )}
    </div>
  );
}
