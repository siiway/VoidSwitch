// The data table: dense rows of the platform's records — requests, keys,
// tokens, users — with a sticky header, a sticky first column, and scroll
// shadows at the edges when the table is wider than the page.
//
//   <DataTable ariaLabel={t("logs.title")} minWidth={900} stickyHeader>
//     <TableHeader><TableRow><TableCell>…</TableRow></TableHeader>
//     <TableBody>…</TableBody>
//   </DataTable>
//
// The rows are Fluent's `TableRow`s and cells its `TableCell`s, so a page
// composes the table as it would `<Table>`. Denseness comes from the theme's
// spacing (see ThemeProvider), not from a size prop here.

import {
  Table,
  makeStyles,
  mergeClasses,
  tokens,
  type TableProps,
} from "@fluentui/react-components";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CANVAS, useUiScheme } from "@siiway/ui-react";

const useStyles = makeStyles({
  light: { "--vs-table-canvas": CANVAS.light },
  dark: { "--vs-table-canvas": CANVAS.dark },
  viewport: {
    position: "relative",
    width: "100%",
    maxWidth: "100%",
    overflowX: "auto",
    backgroundColor: "var(--siiway-canvas, var(--vs-table-canvas))",
    // Scroll shadows: the two gradients are the page's background, and scroll
    // with the content away from the edges; the two shadows stay at the
    // edges and are revealed as the gradients move.
    backgroundImage: `linear-gradient(to right, var(--siiway-canvas, var(--vs-table-canvas)) 30%, transparent),
      linear-gradient(to left, var(--siiway-canvas, var(--vs-table-canvas)) 30%, transparent),
      radial-gradient(farthest-side at 0% 50%, rgba(0, 0, 0, 0.18), transparent),
      radial-gradient(farthest-side at 100% 50%, rgba(0, 0, 0, 0.18), transparent)`,
    backgroundPosition: "0 0, 100% 0, 0 0, 100% 0",
    backgroundRepeat: "no-repeat",
    backgroundSize: "40px 100%, 40px 100%, 14px 100%, 14px 100%",
    backgroundAttachment: "local, local, scroll, scroll",
    "&::-webkit-scrollbar": { height: "8px" },
    "&::-webkit-scrollbar-thumb": {
      backgroundColor: tokens.colorNeutralStroke1,
      borderRadius: "4px",
    },
    "&::-webkit-scrollbar-track": { backgroundColor: "transparent" },
  },
  table: {
    width: "100%",
    tableLayout: "auto",
    borderCollapse: "separate",
    borderSpacing: 0,
    // Solid, not transparent: the sticky header and first column must hide
    // the cells that pass under them.
    backgroundColor: "var(--siiway-canvas, var(--vs-table-canvas))",
    "& th": {
      whiteSpace: "nowrap",
      verticalAlign: "bottom",
      textAlign: "start",
      fontWeight: tokens.fontWeightSemibold,
      color: tokens.colorNeutralForeground2,
    },
    "& td": {
      verticalAlign: "top",
      overflow: "hidden",
      // A long ID or a JSON fragment wraps rather than widening its column;
      // a cell that should stay on one line takes the `nowrap` class from
      // `useCellClasses`.
      overflowWrap: "anywhere",
      // On a phone a long id wraps one character at a time and turns a row
      // into a tall column. Let the table scroll sideways instead (each
      // non-columnOptions table gets a minWidth) and clip what is still too
      // long.
      "@media (max-width: 640px)": {
        overflowWrap: "normal",
      },
    },
    "& td > *, & th > *": { minWidth: 0 },
    // The resize handle sits on the cell's inline-end edge, 16px wide; the
    // same gutter on the header and body cells keeps the label above the
    // values under it.
    "& td, & th": { paddingInlineEnd: "16px" },
    // A phone has a third of the width for the same columns: tighten the
    // cell gutters as well so the minWidth has a chance to fit.
    "@media (max-width: 640px)": {
      "& th, & td": { paddingInlineEnd: "8px", paddingInlineStart: "8px" },
    },
    "& td[data-column-id='actions'], & th[data-column-id='actions']": {
      textAlign: "end",
    },
    "& td[data-column-id='actions'] > div": {
      justifyContent: "flex-end",
    },
  },
  // A hairline frame around the whole table, as the other surfaces have.
  framed: {
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
  },
  // The header row stays in view while the page scrolls under a long table.
  // It sticks to the top of the page's scroll container (the app shell's main).
  stickyHeader: {
    "& thead th": {
      position: "sticky",
      top: 0,
      zIndex: 4,
      backgroundColor: "var(--siiway-canvas, var(--vs-table-canvas))",
    },
  },
  // The first column stays put when the table scrolls sideways.
  pinFirst: {
    "& th:first-child, & td:first-child": {
      position: "sticky",
      left: 0,
      zIndex: 3,
      backgroundColor: "var(--siiway-canvas, var(--vs-table-canvas))",
    },
    "& thead th:first-child": { zIndex: 5 },
  },
  // Its shadow, once the table is scrolled in from the left edge.
  pinned: {
    "& th:first-child, & td:first-child": {
      boxShadow: "6px 0 8px -6px rgba(0, 0, 0, 0.22)",
      // The shadow falls on the next column, not under the cell itself.
      clipPath: "inset(0 -8px 0 0)",
    },
  },
  numeric: {
    textAlign: "end",
    fontVariantNumeric: "tabular-nums",
  },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200 },
  muted: { color: tokens.colorNeutralForeground3 },
  disabled: { opacity: 0.55 },
  dimmed: { opacity: 0.55 },
  // A timestamp, a model name, a status: stays on one line so the row does.
  nowrap: { whiteSpace: "nowrap" },
  ellipsis: {
    display: "block",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

export interface DataTableProps extends Omit<TableProps, "size"> {
  children: ReactNode;
  /** The table's accessible name. */
  ariaLabel: string;
  /** The table's minimum width in px; below it, the viewport scrolls sideways. */
  minWidth?: number;
  /** Draws a hairline frame around the table. */
  framed?: boolean;
  /** Keeps the first column in view when the table scrolls sideways. */
  pinFirstColumn?: boolean;
  /** Keeps the header row in view as the page scrolls under a long table. */
  stickyHeader?: boolean;
}

export function DataTable({
  children,
  ariaLabel,
  minWidth,
  framed = true,
  pinFirstColumn,
  stickyHeader,
  className,
  style,
  ...rest
}: DataTableProps) {
  const styles = useStyles();
  const scheme = useUiScheme();
  const viewport = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(false);

  // Whether the table is scrolled in from its left edge: that is when the
  // first column casts its shadow.
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const check = () => setPinned(el.scrollLeft > 0);
    check();
    el.addEventListener("scroll", check, { passive: true });
    return () => el.removeEventListener("scroll", check);
  }, []);

  return (
    <div
      ref={viewport}
      className={mergeClasses(styles.viewport, styles[scheme], framed && styles.framed)}
    >
      <Table
        aria-label={ariaLabel}
        size="small"
        className={mergeClasses(
          "vs-data-table",
          styles.table,
          stickyHeader && styles.stickyHeader,
          pinFirstColumn && styles.pinFirst,
          pinFirstColumn && pinned && styles.pinned,
          className,
        )}
        style={{ minWidth, ...style }}
        {...rest}
      >
        {children}
      </Table>
    </div>
  );
}

/** Classes for cells: `numeric` right-aligns with tabular digits, `mono` is
 *  for IDs and code, `muted` for secondary text, `nowrap` keeps a value on
 *  one line. */
export function useCellClasses() {
  const styles = useStyles();
  return { numeric: styles.numeric, mono: styles.mono, muted: styles.muted, nowrap: styles.nowrap, ellipsis: styles.ellipsis };
}

export function useRowClasses() {
  const styles = useStyles();
  return { disabled: styles.disabled, dimmed: styles.dimmed };
}

/** A row spanning every column with one message, e.g. "No requests match these filters." */
export function TableEmptyRow({ children, colSpan }: { children: ReactNode; colSpan: number }) {
  return (
    <tr>
      <td colSpan={colSpan} style={{ textAlign: "center", color: tokens.colorNeutralForeground3 }}>
        {children}
      </td>
    </tr>
  );
}
