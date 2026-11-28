import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export type DropdownMenuEntry =
  | {
      readonly kind?: 'item';
      readonly id: string;
      readonly label: string;
      readonly description?: string;
      readonly danger?: boolean;
      readonly disabled?: boolean;
      /** When defined, the item shows a check column (checked or empty). */
      readonly checked?: boolean;
      readonly testId?: string;
      readonly onSelect: () => void;
    }
  | { readonly kind: 'separator'; readonly id: string }
  | { readonly kind: 'heading'; readonly id: string; readonly label: string };

interface DropdownMenuProps {
  readonly trigger: React.ReactNode;
  readonly ariaLabel?: string;
  readonly items: readonly DropdownMenuEntry[];
  readonly align?: 'left' | 'right';
  readonly direction?: 'down' | 'up';
  /** Class for the trigger button. Defaults to a standard button. */
  readonly triggerClassName?: string;
  readonly block?: boolean;
  readonly showChevron?: boolean;
  readonly disabled?: boolean;
  readonly testId?: string;
}

/**
 * Button that opens a menu of real actions.
 * Keyboard: Enter, Space or ArrowDown opens; arrows, Home and End move; Escape closes and
 * returns focus to the button; Tab closes.
 */
export const DropdownMenu: React.FC<DropdownMenuProps> = ({
  trigger,
  ariaLabel,
  items,
  align = 'right',
  direction = 'down',
  triggerClassName = 'btn',
  block = false,
  showChevron = true,
  disabled = false,
  testId,
}) => {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const itemRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());

  const actionable = items.filter(
    (entry): entry is Extract<DropdownMenuEntry, { onSelect: () => void }> =>
      (entry.kind === undefined || entry.kind === 'item') && !entry.disabled,
  );

  useEffect(() => {
    if (!open) return;

    const focusTimer = window.setTimeout(() => {
      const first = actionable[0];
      if (first) {
        itemRefs.current.get(first.id)?.focus();
      }
    }, 0);

    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('mousedown', onPointerDown);
    };
    // The item list is read when the menu opens; reopening picks up any change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const focusByOffset = (delta: number) => {
    if (actionable.length === 0) return;
    const currentIndex = actionable.findIndex(
      (entry) => itemRefs.current.get(entry.id) === document.activeElement,
    );
    const nextIndex =
      currentIndex === -1
        ? 0
        : (currentIndex + delta + actionable.length) % actionable.length;
    itemRefs.current.get(actionable[nextIndex]!.id)?.focus();
  };

  const closeAndRefocus = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <div ref={wrapRef} className={`menu ${block ? 'menu--block' : ''}`}>
      <button
        ref={triggerRef}
        type="button"
        className={triggerClassName}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        data-testid={testId}
      >
        <span className="menu-trigger-text">{trigger}</span>
        {showChevron && <ChevronDown size={14} aria-hidden="true" />}
      </button>

      {open && (
        <div
          role="menu"
          aria-label={ariaLabel}
          className={`menu-popover menu-popover--${align} ${direction === 'up' ? 'menu-popover--up' : ''}`}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              focusByOffset(1);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              focusByOffset(-1);
            } else if (e.key === 'Home') {
              e.preventDefault();
              const first = actionable[0];
              if (first) itemRefs.current.get(first.id)?.focus();
            } else if (e.key === 'End') {
              e.preventDefault();
              const last = actionable[actionable.length - 1];
              if (last) itemRefs.current.get(last.id)?.focus();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              closeAndRefocus();
            } else if (e.key === 'Tab') {
              setOpen(false);
            }
          }}
        >
          {items.map((entry) => {
            if (entry.kind === 'separator') {
              return <div key={entry.id} className="menu-sep" role="separator" />;
            }
            if (entry.kind === 'heading') {
              return (
                <div key={entry.id} className="menu-heading" role="presentation">
                  {entry.label}
                </div>
              );
            }
            const isChoice = entry.checked !== undefined;
            return (
              <button
                key={entry.id}
                ref={(el) => {
                  itemRefs.current.set(entry.id, el);
                }}
                type="button"
                role={isChoice ? 'menuitemradio' : 'menuitem'}
                aria-checked={isChoice ? entry.checked : undefined}
                disabled={entry.disabled}
                className={`menu-item ${entry.danger ? 'menu-item--danger' : ''}`}
                data-testid={entry.testId}
                onClick={() => {
                  closeAndRefocus();
                  entry.onSelect();
                }}
              >
                <span className="menu-item-label">
                  {isChoice && (
                    <span className="menu-item-check" aria-hidden="true">
                      {entry.checked ? <Check size={14} /> : null}
                    </span>
                  )}
                  {entry.label}
                </span>
                {entry.description && (
                  <span className="menu-item-desc">{entry.description}</span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
