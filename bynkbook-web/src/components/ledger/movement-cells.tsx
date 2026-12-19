import { useEffect, useState, type KeyboardEventHandler } from "react";
import { getCurrentUser } from "aws-amplify/auth";
import { amountChange, layouts, readLayout, type Layout } from "@/lib/ledger/columns";
import type { UiType } from "@/lib/ledger/helpers";
import { inputH7 } from "@/components/primitives/tokens";

export function useLedgerLayout() {
  const [layout, setLayout] = useState<Layout>("simple");
  const [key, setKey] = useState("");
  useEffect(() => {
    let cancelled = false;
    getCurrentUser().then(({ userId }) => {
      if (cancelled || !userId) return;
      const name = "bynkbook.ledger.layout." + userId;
      setKey(name);
      setLayout(readLayout(localStorage.getItem(name)));
    }).catch(() => { /* Session-only preference when storage is unavailable. */ });
    return () => { cancelled = true; };
  }, []);
  function choose(value: string) {
    const next = readLayout(value);
    setLayout(next);
    try { if (key) localStorage.setItem(key, next); } catch { /* Session only. */ }
  }
  return { layout, choose };
}

export function MovementInputs({ layout, type, value, onChange, onKeyDown, editing = false }: {
  layout: Layout;
  type: UiType;
  value: string;
  onChange: (next: { type: UiType; amountStr: string }) => void;
  onKeyDown: KeyboardEventHandler<HTMLInputElement>;
  editing?: boolean;
}) {
  const compact = layout === "compact";
  const occupied = value.startsWith("-") ? 1 : 0;
  return <>{layouts[layout].map((label, column) => {
    const locked = !compact && !!value && value !== "-" && occupied !== column;
    const hint = compact ? "Use a minus sign for money out" : locked
      ? "Clear the other amount to change direction" : "Enter a positive amount";
    return <td key={label} className="px-1.5 py-0.5 align-middle text-xs">
      <input aria-label={`${editing ? "Edit" : "Entry"} ${label.toLowerCase()}`}
        title={hint} disabled={locked} inputMode={compact ? "text" : "decimal"}
        className={inputH7 + " text-right tabular-nums disabled:opacity-40"}
        placeholder={locked ? "" : compact ? "+ / −" : "0.00"}
        value={compact ? value : locked ? "" : value.replace(/^-/, "")}
        onChange={event => {
          const next = amountChange(type, layout, column, event.target.value);
          if (next) onChange(next);
        }}
        onKeyDown={onKeyDown} />
    </td>;
  })}</>;
}
