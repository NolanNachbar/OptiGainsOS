import { useEffect } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

// Plain portal bottom sheet for the live logger (exercise switcher, Up next /
// Add exercise). Deliberately NOT the Radix Dialog/Sheet: modal Radix
// aria-hides and pointer-blocks the rest of the page, which breaks the set
// checkboxes and the e2e locators that click them (same reason KeypadSheet
// is a plain portal). Escape and backdrop tap close it.
export default function LoggerSheet({ open, onClose, title, children }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-[10100] flex items-end lg:items-center justify-center">
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-black/60" />
      <div
        role="dialog"
        aria-label={title}
        className="relative w-full lg:max-w-lg max-h-[80dvh] overflow-y-auto overscroll-contain bg-charcoal-surface border-t lg:border border-charcoal-border rounded-t-module lg:rounded-module text-ink rise-in"
        style={{ paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 16px)" }}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 px-4 min-h-[52px] bg-charcoal-surface border-b border-charcoal-borderSoft">
          <span className="t-section">{title}</span>
          <button type="button" onClick={onClose} aria-label={`Close ${title}`} className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center text-ink-muted">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="px-4 pt-3">{children}</div>
      </div>
    </div>,
    document.body
  );
}
