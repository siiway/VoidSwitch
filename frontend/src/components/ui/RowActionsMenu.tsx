// Right-click row menu: the actions a table's 操作 column carries, also
// reachable by right-clicking anywhere on the row. A page mounts the provider
// once and hands each row's actions to `useRowActionsMenu`, which returns the
// `onContextMenu` handler to attach to the row.

import {
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

export interface RowAction {
  id: string;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  onRun: () => void;
}

interface MenuState {
  x: number;
  y: number;
  actions: RowAction[];
}

const useStyles = makeStyles({
  panel: {
    position: "fixed",
    zIndex: 1000,
    minWidth: "160px",
    padding: "4px",
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: tokens.borderRadiusMedium,
    boxShadow: tokens.shadow16,
    display: "flex",
    flexDirection: "column",
  },
  item: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    width: "100%",
    padding: "6px 10px",
    border: "none",
    background: "none",
    font: "inherit",
    color: tokens.colorNeutralForeground1,
    textAlign: "left",
    cursor: "pointer",
    borderRadius: tokens.borderRadiusSmall,
    justifyContent: "flex-start",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
    ":disabled": {
      color: tokens.colorNeutralForeground4,
      cursor: "default",
      ":hover": { backgroundColor: "transparent" },
    },
  },
  icon: { display: "inline-flex", flexShrink: 0, fontSize: "16px" },
});

export function RowActionsProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<MenuState | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => setState(null), []);
  const open = useCallback((next: MenuState) => setState(next), []);
  // The hook-free opener used by `useRowActionsMenu`/`openRowActions`.
  useEffect(() => {
    setRowActionsOpener(open);
    return () => setRowActionsOpener(() => {});
  }, [open]);

  useEffect(() => {
    if (!state) return;
    const onPointerDown = (e: PointerEvent) => {
      if (panelRef.current && e.target instanceof Node && panelRef.current.contains(e.target)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    const onScroll = () => close();
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [state, close]);

  const styles = useStyles();

  // Keep the panel inside the viewport.
  const clamped = useMemo(() => {
    if (!state) return null;
    const w = 200;
    const h = state.actions.length * 32 + 10;
    const x = Math.min(state.x, window.innerWidth - w - 8);
    const y = Math.min(state.y, window.innerHeight - h - 8);
    return { x: Math.max(8, x), y: Math.max(8, y) };
  }, [state]);

  return (
    <>
      {children}
      {state && clamped ? (
        <div ref={panelRef} className={styles.panel} style={{ left: clamped.x, top: clamped.y }} role="menu">
          {state.actions.map((action) => (
            <button
              key={action.id}
              type="button"
              role="menuitem"
              className={mergeClasses(styles.item)}
              disabled={action.disabled}
              onClick={() => {
                close();
                action.onRun();
              }}
            >
              {action.icon ? <span className={styles.icon}>{action.icon}</span> : null}
              {action.label}
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}

/** Attaches to a table row: right-click opens the given actions at the cursor.
 *  Deliberately hook-free (it only reads context), so callers may use it per
 *  rendered row inside a `.map()`. */
export function useRowActionsMenu(actions: RowAction[]): {
  onContextMenu: (e: React.MouseEvent) => void;
} {
  return { onContextMenu: (e: React.MouseEvent) => openRowActions(e, actions) };
}

/** Opens the row-actions menu at the event's cursor position. Hook-free, for
 *  callers that only need the behaviour without a context variable name. */
export function openRowActions(e: React.MouseEvent, actions: RowAction[]): void {
  const usable = actions.filter((a) => !a.disabled);
  if (usable.length === 0) return;
  e.preventDefault();
  openMenu({ x: e.clientX, y: e.clientY, actions: usable });
}

let openMenu: (state: MenuState) => void = () => {};

export function setRowActionsOpener(open: (state: MenuState) => void): void {
  openMenu = open;
}
