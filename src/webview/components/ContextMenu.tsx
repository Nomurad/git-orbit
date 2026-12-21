import React, { useEffect, useRef } from 'react';

export interface ContextMenuItem {
  label?: string;
  title?: string;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({ x, y, items, onClose }) => {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  const clampedLeft = Math.min(x, Math.max(8, window.innerWidth - 280));
  const clampedTop = Math.min(y, Math.max(8, window.innerHeight - items.length * 28 - 16));

  return (
    <div
      ref={menuRef}
      className="orbit-context-menu"
      style={{ left: clampedLeft, top: clampedTop }}
      role="menu"
    >
      {items.map((item, idx) => {
        if (item.separator) {
          return <div key={idx} className="orbit-context-sep" />;
        }
        return (
          <button
            key={idx}
            type="button"
            className={`orbit-context-item ${item.danger ? 'danger' : ''}`}
            disabled={item.disabled}
            title={item.title ?? item.label}
            onClick={() => {
              onClose();
              item.onClick?.();
            }}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
};
