import {
  ColumnOptions as UiColumnOptions,
  useColumnReorder as useUiColumnReorder,
  useUiStrings,
  type ColumnLayout,
  type ColumnOptionsProps,
  type LayoutColumn,
} from "@siiway/ui-react";
import { makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent } from "react";

export const MIN_COLUMN_WIDTH = 44;

/** Width of an actions column: the icon buttons (24px each) plus their gaps,
 *  the cell's end gutter and a small breathing margin. Pages pass the number
 *  of buttons their row can render so the column never reserves dead space. */
export function actionColumnWidth(buttons: number): number {
  const count = Math.max(1, Math.floor(buttons));
  return Math.max(64, 16 + count * 24 + (count - 1) * 2 + 8);
}

function ordered(columns: LayoutColumn[], layout: ColumnLayout) {
  const byId = new Map(columns.map((column) => [column.id, column]));
  const ids = new Set([...(Array.isArray(layout.order) ? layout.order : []), ...byId.keys()]);
  return Array.from(ids).flatMap((id) => {
    const column = byId.get(id);
    return column ? [column] : [];
  });
}

function withActionsLast<T extends { id: string }>(columns: T[]): T[] {
  const actions = columns.filter((column) => column.id === "actions");
  if (actions.length === 0) return columns;
  return [...columns.filter((column) => column.id !== "actions"), ...actions];
}

export function visibleColumns(columns: LayoutColumn[], layout: ColumnLayout) {
  const visible = ordered(columns, layout)
    .filter((column) => column.required || !Array.isArray(layout.hidden) || !layout.hidden.includes(column.id))
    .map((column) => {
      const width = layout.widths?.[column.id];
      return {
        ...column,
        width: Math.max(
          MIN_COLUMN_WIDTH,
          typeof width === "number" && Number.isFinite(width) ? width : column.width,
        ),
      };
    });
  return withActionsLast(visible);
}

export function columnTableStyle(columns: readonly LayoutColumn[], fixedWidth = 0) {
  const width = columns.reduce((sum, column) => sum + column.width, fixedWidth);
  return { tableLayout: "fixed", width, minWidth: width, maxWidth: width } as const;
}

export { useUiColumnReorder as useColumnReorder };

function normalizeOrder(columns: LayoutColumn[], layout: ColumnLayout): ColumnLayout {
  if (!Array.isArray(layout.order) || !columns.some((column) => column.id === "actions")) {
    return layout;
  }
  const known = new Set(columns.map((column) => column.id));
  const listed = layout.order.filter((id) => known.has(id));
  const missing = columns.map((column) => column.id).filter((id) => !listed.includes(id));
  const order = [...listed, ...missing];
  const actions = order.filter((id) => id === "actions");
  const rest = order.filter((id) => id !== "actions");
  return { ...layout, order: [...rest, ...actions] };
}

export function ColumnOptions(props: ColumnOptionsProps) {
  const columns = useMemo(() => withActionsLast(props.columns), [props.columns]);
  const value = useMemo(
    () => normalizeOrder(props.columns, props.value),
    [props.columns, props.value],
  );
  return (
    <UiColumnOptions
      {...props}
      columns={columns}
      value={value}
      onChange={(next) => props.onChange(normalizeOrder(props.columns, next))}
    />
  );
}

const useStyles = makeStyles({
  grip: {
    position: "absolute",
    top: 0,
    bottom: 0,
    insetInlineEnd: 0,
    zIndex: 1,
    width: "16px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "col-resize",
    touchAction: "none",
    outlineStyle: "none",
    ":hover > span, :focus-visible > span": { backgroundColor: tokens.colorBrandStroke1 },
  },
  gripLine: {
    width: "1px",
    height: "50%",
    borderRadius: "1px",
    backgroundColor: tokens.colorNeutralStroke2,
    transitionProperty: "background-color, transform",
    transitionDuration: "150ms",
    "@media (prefers-reduced-motion: reduce)": { transitionDuration: "0s" },
  },
  gripActive: { backgroundColor: tokens.colorBrandBackground2Hover },
  gripActiveLine: { backgroundColor: tokens.colorBrandStroke1, transform: "scaleX(3)" },
});

export interface ColumnResizeHandleProps {
  label: string;
  width: number;
  onChange: (width: number | undefined) => void;
}

export function ColumnResizeHandle({ label, width, onChange }: ColumnResizeHandleProps) {
  const styles = useStyles();
  const t = useUiStrings();
  const held = useRef<{ x: number; width: number; moved: boolean; dir: number } | null>(null);
  const [active, setActive] = useState(false);
  function begin(event: PointerEvent<HTMLSpanElement>) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    held.current = {
      x: event.clientX,
      width,
      moved: false,
      dir: event.currentTarget.ownerDocument.defaultView?.getComputedStyle(event.currentTarget).direction === "rtl" ? -1 : 1,
    };
    setActive(true);
  }
  function release(event: PointerEvent<HTMLSpanElement>) {
    held.current = null;
    setActive(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }
  function travel(event: PointerEvent<HTMLSpanElement>) {
    const drag = held.current;
    if (!drag) return;
    const delta = (event.clientX - drag.x) * drag.dir;
    if (Math.abs(delta) > 3) drag.moved = true;
    if (!drag.moved) return;
    const next = Math.max(MIN_COLUMN_WIDTH, Math.round(drag.width + delta));
    if (next !== width) onChange(next);
  }
  function keys(event: ReactKeyboardEvent<HTMLSpanElement>) {
    event.stopPropagation();
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const dir = event.currentTarget.ownerDocument.defaultView?.getComputedStyle(event.currentTarget).direction === "rtl" ? -1 : 1;
      onChange(
        Math.max(
          MIN_COLUMN_WIDTH,
          width + (event.key === "ArrowLeft" ? -8 : 8) * dir,
        ),
      );
    } else if (event.key === "Home") {
      event.preventDefault();
      onChange(undefined);
    }
  }
  return (
    <span
      className={mergeClasses(styles.grip, active && styles.gripActive)}
      role="separator"
      aria-orientation="vertical"
      tabIndex={0}
      aria-label={`${t.columns.resize}: ${label}`}
      aria-valuenow={width}
      aria-valuemin={MIN_COLUMN_WIDTH}
      aria-valuetext={`${width}px`}
      data-row-action=""
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => {
        event.stopPropagation();
        onChange(undefined);
      }}
      onPointerDown={begin}
      onPointerMove={travel}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={() => {
        held.current = null;
        setActive(false);
      }}
      onKeyDown={keys}
    >
      <span className={mergeClasses(styles.gripLine, active && styles.gripActiveLine)} />
    </span>
  );
}
