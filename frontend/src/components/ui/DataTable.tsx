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

const useStyles = makeStyles({
  viewport: {
    position: "relative",
    width: "100%",
    maxWidth: "100%",
    overflowX: "auto",
    // Scroll shadows: the two gradients are the page's background, and scroll
    // with the content away from the edges; the two shadows stay at the
    // edges and are revealed as the gradients move.
    backgroundImage: `linear-gradient(to right, ${tokens.colorNeutralBackground1} 30%, transparent),
      linear-gradient(to left, ${tokens.colorNeutralBackground1} 30%, transparent),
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
    borderCollapse: "separate",
    borderSpacing: 0,
    // Solid, not transparent: the sticky header and first column must hide
    // the cells that pass under them.
    backgroundColor: tokens.colorNeutralBackground1,
    "& th": {
      whiteSpace: "nowrap",
      verticalAlign: "bottom",
      textAlign: "start",
      fontWeight: tokens.fontWeightSemibold,
      color: tokens.colorNeutralForeground2,
    },
    "& td": {
      verticalAlign: "top",
      // A long ID or a JSON fragment wraps rather than widening its column;
      // a cell that should stay on one line takes the `nowrap` class from
      // `useCellClasses`.
      overflowWrap: "anywhere",
    },
    "& td > *, & th > *": { minWidth: 0 },
  },
  // A hairline frame around the whole table, as the other surfaces have.
  framed: {
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    "& th:first-child": { borderTopLeftRadius: tokens.borderRadiusLarge },
    "& th:last-child": { borderTopRightRadius: tokens.borderRadiusLarge },
  },
  // The header row stays in view while the page scrolls under a long table.
  // It sticks to the top of the page's scroll container (the app shell's main).
  stickyHeader: {
    "& thead th": {
      position: "sticky",
      top: 0,
      zIndex: 4,
      backgroundColor: tokens.colorNeutralBackground1,
    },
  },
  // The first column stays put when the table scrolls sideways.
  pinFirst: {
    "& th:first-child, & td:first-child": {
      position: "sticky",
      left: 0,
      zIndex: 3,
      backgroundColor: tokens.colorNeutralBackground1,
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
  // A timestamp, a model name, a status: stays on one line so the row does.
  nowrap: { whiteSpace: "nowrap" },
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
  framed,
  pinFirstColumn,
  stickyHeader,
  className,
  ...rest
}: DataTableProps) {
  const styles = useStyles();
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
    <div ref={viewport} className={styles.viewport}>
      <Table
        aria-label={ariaLabel}
        size="small"
        className={mergeClasses(
          styles.table,
          framed && styles.framed,
          stickyHeader && styles.stickyHeader,
          pinFirstColumn && styles.pinFirst,
          pinFirstColumn && pinned && styles.pinned,
          className,
        )}
        style={minWidth ? { minWidth } : undefined}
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
  return { numeric: styles.numeric, mono: styles.mono, muted: styles.muted, nowrap: styles.nowrap };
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
