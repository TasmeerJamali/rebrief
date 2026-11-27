import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';

export interface DropdownMenuItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  readonly testId?: string;
  readonly onSelect: () => void;
}

interface DropdownMenuProps {
  readonly triggerLabel: React.ReactNode;
  readonly ariaLabel?: string;
  readonly items: readonly DropdownMenuItem[];
  readonly align?: 'left' | 'right';
  readonly variant?: 'secondary' | 'ghost' | 'sidebar';
  readonly showChevron?: boolean;
  readonly testId?: string;
}

export const DropdownMenu: React.FC<DropdownMenuProps> = ({
  triggerLabel,
  ariaLabel,
  items,
  align = 'right',
  variant = 'secondary',
  showChevron = true,
  testId,
}) => {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (!open) return;

    const firstEnabledIndex = items.findIndex((i) => !i.disabled);
    const focusTimer = window.setTimeout(() => {
      if (firstEnabledIndex >= 0) {
        itemRefs.current[firstEnabledIndex]?.focus();
      }
    }, 0);

    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [items, open]);

  const moveFocus = (delta: number) => {
    const enabledIndices = items
      .map((item, idx) => (item.disabled ? -1 : idx))
      .filter((idx) => idx >= 0);
    if (enabledIndices.length === 0) return;
    const currentIdx = itemRefs.current.findIndex((el) => el === document.activeElement);
    const pos = enabledIndices.indexOf(currentIdx);
    const nextPos =
      pos === -1
        ? 0
        : (pos + delta + enabledIndices.length) % enabledIndices.length;
    itemRefs.current[enabledIndices[nextPos]!]?.focus();
  };

  return (
    <div ref={wrapRef} className="menu-container">
      <button
        ref={triggerRef}
        type="button"
        className={
          variant === 'sidebar'
            ? 'sidebar-menu-trigger'
            : `btn btn-${variant}`
        }
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setOpen((v) => !v)}
        data-testid={testId}
      >
        <span className="menu-trigger-text">{triggerLabel}</span>
        {showChevron && <ChevronDown size={14} aria-hidden="true" />}
      </button>

      {open && (
        <div
          role="menu"
          className={`menu-popover menu-align-${align}`}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              moveFocus(1);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              moveFocus(-1);
            } else if (e.key === 'Home') {
              e.preventDefault();
              const first = items.findIndex((i) => !i.disabled);
              if (first >= 0) itemRefs.current[first]?.focus();
            } else if (e.key === 'End') {
              e.preventDefault();
              for (let i = items.length - 1; i >= 0; i -= 1) {
                if (!items[i]!.disabled) {
                  itemRefs.current[i]?.focus();
                  break;
                }
              }
            }
          }}
        >
          {items.map((item, idx) => (
            <button
              key={item.id}
              ref={(el) => {
                itemRefs.current[idx] = el;
              }}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              className={`menu-item ${item.danger ? 'menu-item-danger' : ''}`}
              data-testid={item.testId}
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
            >
              <span className="menu-item-label">{item.label}</span>
              {item.description && (
                <span className="menu-item-desc">{item.description}</span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
