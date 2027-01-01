import {
  Button,
  DialogActions,
  DialogContent,
  DialogSurface as Surface,
  DialogTitle,
  OverlayDrawer,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import { DismissRegular } from "@fluentui/react-icons";
import { FormOverlay as Form, useUiStrings } from "@siiway/ui-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useOverlayMode, usePreference } from "../../lib/prefs";
import { useRightOverlayStack } from "./overlayStack";

const MIN_DRAWER_WIDTH = 360;
const DEFAULT_DRAWER_WIDTH = 640;

const useStyles = makeStyles({
  drawer: {
    "& > .fui-DialogBody": {
      width: "100%",
      minWidth: 0,
      height: "100%",
      minHeight: 0,
    },
    "& .fui-DialogContent": {
      minWidth: 0,
      minHeight: 0,
      maxHeight: "none !important",
      overflowY: "auto",
    },
  },
  surface: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
    maxHeight: "100dvh",
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalS,
    justifyContent: "flex-end",
  },
  warning: {
    alignItems: "center",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalS,
    padding: tokens.spacingHorizontalS,
    backgroundColor: tokens.colorStatusWarningBackground1,
    borderRadius: tokens.borderRadiusMedium,
    flexShrink: 0,
  },
  resize: {
    position: "absolute",
    insetBlock: 0,
    insetInlineStart: 0,
    zIndex: 2,
    width: "6px",
    cursor: "col-resize",
    touchAction: "none",
    "&:hover, &:focus-visible": {
      backgroundColor: tokens.colorBrandStroke1,
      outline: "none",
    },
    "@media (max-width: 640px)": { display: "none" },
  },
  backdrop: {
    backgroundColor: tokens.colorBackgroundOverlay,
  },
});

export function PreferenceSurface({
  style,
  children,
  ...props
}: ComponentProps<typeof Surface>) {
  const mode = useOverlayMode();
  const styles = useStyles();
  const [storedWidth, setStoredWidth] = usePreference<number>("ui.drawerWidth", DEFAULT_DRAWER_WIDTH);
  const [liveWidth, setLiveWidth] = useState<number | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  useRightOverlayStack(mode === "drawer", surfaceRef);
  if (mode !== "drawer") return <Surface {...props} style={style}>{children}</Surface>;
  const styleMax = typeof style?.maxWidth === "number" ? style.maxWidth : undefined;
  const base =
    liveWidth ??
    (storedWidth >= MIN_DRAWER_WIDTH && storedWidth !== DEFAULT_DRAWER_WIDTH
      ? storedWidth
      : (styleMax ?? DEFAULT_DRAWER_WIDTH));
  return (
    <Surface
      {...props}
      ref={surfaceRef}
      className={mergeClasses(props.className, styles.drawer)}
      style={{
        ...style,
        margin: "0 0 0 auto",
        height: "100dvh",
        maxHeight: "100dvh",
        maxWidth: base,
        width: "100%",
        borderRadius: 0,
      }}
    >
      <DrawerResize
        width={base}
        onWidth={setLiveWidth}
        onCommit={(next) => {
          setLiveWidth(null);
          setStoredWidth(next);
        }}
      />
      {children}
    </Surface>
  );
}

function DrawerResize({
  width,
  onWidth,
  onCommit,
}: {
  width: number;
  onWidth: (width: number) => void;
  onCommit: (width: number) => void;
}) {
  const styles = useStyles();
  const start = useRef<{ x: number; w: number; next: number } | null>(null);

  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = (e.currentTarget.parentElement as HTMLElement | null);
    if (!el) return;
    e.preventDefault();
    start.current = { x: e.clientX, w: el.getBoundingClientRect().width, next: width };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    const next = Math.max(
      MIN_DRAWER_WIDTH,
      Math.min(start.current.w + (start.current.x - e.clientX), window.innerWidth),
    );
    start.current.next = next;
    onWidth(next);
  };
  const onUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (start.current) onCommit(start.current.next);
    start.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };
  return (
    <div
      className={styles.resize}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize drawer"
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    />
  );
}

interface DrawerFormOverlayProps extends ComponentProps<typeof Form> {
  width?: number;
}

/**
 * The shared form overlay, with a resizable right-hand drawer. Popups keep
 * using the library's FormOverlay unchanged; in drawer mode this renders the
 * same stable tree in an OverlayDrawer whose left edge can be dragged to
 * change the width (kept in account preferences).
 */
export function FormOverlay({
  open,
  onClose,
  title,
  children,
  actions,
  mode: modeProp,
  dirty,
  width = DEFAULT_DRAWER_WIDTH,
  showClose = !actions,
}: DrawerFormOverlayProps) {
  // Callers may pass a mode explicitly; otherwise the account preference decides.
  const preferredMode = useOverlayMode();
  const mode = modeProp ?? preferredMode;
  const styles = useStyles();
  const strings = useUiStrings();
  const [storedWidth, setStoredWidth] = usePreference<number>("ui.drawerWidth", DEFAULT_DRAWER_WIDTH);
  const [liveWidth, setLiveWidth] = useState<number | null>(null);
  const drawerWidth =
    liveWidth ??
    (storedWidth >= MIN_DRAWER_WIDTH && storedWidth !== DEFAULT_DRAWER_WIDTH
      ? storedWidth
      : width);
  const [warn, setWarn] = useState(0);
  const surface = useRef<HTMLDivElement>(null);
  useRightOverlayStack(mode === "drawer" && open, surface);
  const lastField = useRef<HTMLElement | null>(null);
  const warning = !!dirty && warn > 0;
  if (warn && (!open || !dirty)) setWarn(0);

  useEffect(() => {
    if (!warn) return;
    const node = surface.current;
    if (
      node?.animate &&
      !node.ownerDocument.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      const shake = node.animate(
        [0, -6, 5, -4, 2, 0].map((x) => ({ translate: `${x}px 0` })),
        { duration: 300, easing: "ease-out" },
      );
      return () => shake.cancel();
    }
  }, [warn]);

  const requestDismiss = useCallback(() => {
    if (!dirty) return onClose();
    setWarn((n) => n + 1);
  }, [dirty, onClose]);

  if (mode !== "drawer") {
    return (
      <Form
        open={open}
        onClose={onClose}
        title={title}
        actions={actions}
        mode={mode}
        dirty={dirty}
        width={width}
        showClose={showClose}
      >
        {children}
      </Form>
    );
  }

  const content: ReactNode = (
    <>
      <DialogTitle
        action={
          !showClose ? null : (
            <Button
              type="button"
              appearance="subtle"
              aria-label={strings.close}
              icon={<DismissRegular />}
              onClick={requestDismiss}
            />
          )
        }
      >
        {title}
      </DialogTitle>
      <DialogContent
        onFocusCapture={(e) => {
          lastField.current = e.target;
        }}
        style={{
          flex: "1 1 auto",
          alignSelf: "stretch",
          width: "100%",
          boxSizing: "border-box",
          minWidth: 0,
          minHeight: 0,
          overflowY: "auto",
        }}
      >
        {children}
      </DialogContent>
      <div className={styles.warning} style={{ display: warning ? "flex" : "none" }}>
        <span role="alert" style={{ flex: "1 1 150px" }}>
          {warning ? strings.unsavedChanges : ""}
        </span>
        <Button
          type="button"
          appearance="subtle"
          onClick={() => {
            setWarn(0);
            if (lastField.current?.isConnected) {
              lastField.current.focus();
            } else {
              const fallback = surface.current?.querySelector<HTMLElement>(
                'input,select,textarea,button:not([disabled]),[tabindex]:not([tabindex="-1"])',
              );
              (fallback ?? surface.current)?.focus();
            }
          }}
        >
          {strings.keepEditing}
        </Button>
        <Button type="button" onClick={onClose}>
          {strings.discardChanges}
        </Button>
      </div>
      {actions && <DialogActions className={styles.actions}>{actions(onClose)}</DialogActions>}
    </>
  );

  const widthCss = `min(${Math.round(drawerWidth)}px, 100vw)`;

  return (
    <OverlayDrawer
      open={open}
      onOpenChange={(_: unknown, data: { open: boolean }) => {
        if (!data.open) requestDismiss();
      }}
      position="end"
      size="medium"
      className={styles.surface}
      backdrop={{ className: styles.backdrop }}
      ref={surface}
      tabIndex={-1}
      aria-label={title}
      style={{ width: widthCss, padding: tokens.spacingHorizontalXXL, boxSizing: "border-box" }}
    >
      <DrawerResize
        width={drawerWidth}
        onWidth={setLiveWidth}
        onCommit={(next) => {
          setLiveWidth(null);
          setStoredWidth(next);
        }}
      />
      {content}
    </OverlayDrawer>
  );
}
