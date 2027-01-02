import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface as Surface,
  DialogTitle,
  OverlayDrawer,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import { DismissRegular } from "@fluentui/react-icons";
import { useUiStrings } from "@siiway/ui-react";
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
  notice: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalM,
    padding: "10px 14px",
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    boxShadow: tokens.shadow16,
    borderRadius: tokens.borderRadiusMedium,
    flexShrink: 0,
    fontSize: tokens.fontSizeBase200,
    animationName: {
      from: { opacity: 0, transform: "translateY(8px)" },
      to: { opacity: 1, transform: "translateY(0)" },
    },
    animationDuration: "160ms",
    animationTimingFunction: "ease-out",
  },
  noticeText: {
    flex: "1 1 auto",
    minWidth: 0,
    color: tokens.colorNeutralForeground1,
  },
  noticeActions: {
    display: "flex",
    gap: tokens.spacingHorizontalS,
    flexShrink: 0,
  },
  stickyTitle: {
    position: "sticky",
    top: 0,
    zIndex: 1,
    backgroundColor: tokens.colorNeutralBackground1,
  },
  popupCard: {
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    maxHeight: "calc(100dvh - 200px)",
    padding: "24px",
    boxSizing: "border-box",
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    boxShadow: tokens.shadow64,
    overflow: "hidden",
    flex: "1 1 auto",
  },
  popupSurface: {
    padding: 0,
    backgroundColor: "transparent",
    border: "none",
    boxShadow: "none",
    overflow: "visible",
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
    maxHeight: "100dvh",
  },
  drawerNotice: {
    width: "100%",
    padding: `10px ${tokens.spacingHorizontalXXL}`,
    borderRadius: 0,
    borderLeft: "none",
    borderRight: "none",
    borderBottom: "none",
    boxSizing: "border-box",
  },
  drawerTitle: {
    padding: `16px ${tokens.spacingHorizontalXXL} 12px`,
  },
  drawerContent: {
    padding: `0 ${tokens.spacingHorizontalXXL} 16px`,
  },
  drawerActions: {
    padding: `0 ${tokens.spacingHorizontalXXL} 16px`,
  },
});

/** A Dialog whose surface follows the overlay preference: in popup mode it
 *  keeps Fluent's centred scale animation; in drawer mode it drops that motion
 *  so the surface (a PreferenceSurface in drawer geometry) appears as a
 *  right-hand panel without the centre-pop animation. */
export function PreferenceDialog({
  open,
  onOpenChange,
  children,
  ...props
}: ComponentProps<typeof Dialog>) {
  const mode = useOverlayMode();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      surfaceMotion={mode === "drawer" ? null : undefined}
      {...props}
    >
      {children}
    </Dialog>
  );
}

export function PreferenceSurface({
  style,
  children,
  className,
  ...props
}: ComponentProps<typeof Surface>) {
  const mode = useOverlayMode();
  const styles = useStyles();
  const [storedWidth, setStoredWidth] = usePreference<number>("ui.drawerWidth", DEFAULT_DRAWER_WIDTH);
  const [liveWidth, setLiveWidth] = useState<number | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  useRightOverlayStack(mode === "drawer", surfaceRef);
  const styleMax = typeof style?.maxWidth === "number" ? style.maxWidth : undefined;
  const base =
    liveWidth ??
    (storedWidth >= MIN_DRAWER_WIDTH && storedWidth !== DEFAULT_DRAWER_WIDTH
      ? storedWidth
      : (styleMax ?? DEFAULT_DRAWER_WIDTH));
  // Both modes render a plain Surface with the same children: the Dialog
  // animation (scale/fade centred) belongs to the Dialog wrapper, not here, so
  // the caller (Dialog + <PreferenceSurface>) can pass mode="drawer" and get a
  // full-height right-hand panel. Drawer visuals come from the same styles.
  if (mode !== "drawer") {
    return (
      <Surface {...props} className={className} style={style}>
        {children}
      </Surface>
    );
  }
  // Drawer mode is meant to be used with <Dialog surfaceMotion={...}> — a
  // caller that uses PreferenceSurface inside <Dialog> in drawer mode also
  // needs the Dialog to drop its centred Scale motion. PreferenceSurface keeps
  // the surface's drawer geometry; the popup branch keeps the default Dialog
  // animation.
  return (
    <Surface
      {...props}
      ref={surfaceRef}
      className={mergeClasses(className, styles.drawer)}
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

interface DrawerFormOverlayProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  actions?: (cancel: () => void) => ReactNode;
  mode?: "popup" | "drawer";
  dirty?: boolean;
  width?: number;
  showClose?: boolean;
}

/**
 * The shared form overlay. Both the centred popup and the resizable right-hand
 * drawer render the same stable tree so FocusTrapZone never re-focuses; the
 * drawer edge can be dragged to change the width (kept in account preferences).
 *
 * Unsaved-change interaction (Discord style): while the form is pristine no
 * cancel/save buttons are shown — only the header close button. As soon as the
 * draft differs from the saved values (or a create form has any content) a
 * floating bar pops up from the bottom with "Keep editing" / "Discard", and an
 * attempted dismiss shakes the surface and flashes the bar red for 0.5s.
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
  showClose = true,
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
  // Discord-style unsaved handling only applies to dialogs that pass a `dirty`
  // boolean (edit/create forms). Panels with a plain Close/Done action leave it
  // undefined and keep their footer buttons always visible.
  const managed = dirty !== undefined;
  const unsaved = !!dirty;
  if (warn && (!open || !dirty)) setWarn(0);
  // Flash-red window: a rejected dismiss turns the bar red for 0.5s, then it
  // settles back to the neutral unsaved colour while staying visible.
  const [flash, setFlash] = useState(0);
  useEffect(() => {
    if (!warn) return;
    setFlash(warn);
    const timer = window.setTimeout(() => setFlash(0), 500);
    return () => window.clearTimeout(timer);
  }, [warn]);

  // Shake the surface and flash the unsaved bar red for 0.5s whenever a
  // dismiss is attempted while the draft is dirty.
  useEffect(() => {
    if (!warn) return;
    const node = surface.current;
    if (
      node?.animate &&
      !node.ownerDocument.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      const shake = node.animate(
        [0, -8, 7, -5, 3, 0].map((x) => ({ translate: `${x}px 0` })),
        { duration: 500, easing: "ease-out" },
      );
      return () => shake.cancel();
    }
  }, [warn]);

  const keepEditing = useCallback(() => {
    setWarn(0);
    if (lastField.current?.isConnected) {
      lastField.current.focus();
    } else {
      const fallback = surface.current?.querySelector<HTMLElement>(
        'input,select,textarea,button:not([disabled]),[tabindex]:not([tabindex="-1"])',
      );
      (fallback ?? surface.current)?.focus();
    }
  }, []);

  const requestDismiss = useCallback(() => {
    if (!managed || !dirty) return onClose();
    setWarn((n) => n + 1);
  }, [dirty, managed, onClose]);

  // Discord-style: pristine forms show no cancel/save buttons (the header
  // close is the only affordance); the actions row is rendered in the unsaved
  // bar instead once the draft is dirty. Callers keep their `actions` prop for
  // compatibility; the bar itself supplies Keep editing / Discard.

  // The Discord-style unsaved bar: a separate card below the popup surface, or
  // a full-width strip docked at the drawer's bottom edge. `floating` selects
  // between the two geometries.
  const bar = (floating: boolean) => (
    <div
      className={floating ? styles.notice : mergeClasses(styles.notice, styles.drawerNotice)}
      role="alert"
      style={{
        display: unsaved ? "flex" : "none",
        backgroundColor: flash > 0 ? tokens.colorPaletteRedBackground2 : tokens.colorNeutralBackground1,
        borderColor: flash > 0 ? tokens.colorPaletteRedBorder1 : tokens.colorNeutralStroke2,
        transition: "background-color 200ms ease, border-color 200ms ease",
      }}
    >
      <span className={styles.noticeText}>{unsaved ? strings.unsavedChanges : ""}</span>
      <div className={styles.noticeActions}>
        {actions ? (
          actions(onClose)
        ) : (
          <>
            <Button type="button" appearance="subtle" onClick={keepEditing}>
              {strings.keepEditing}
            </Button>
            <Button type="button" appearance="primary" onClick={onClose}>
              {strings.discardChanges}
            </Button>
          </>
        )}
      </div>
    </div>
  );

  if (mode !== "drawer") {
    const surfaceWidth = `min(${Number.isFinite(width) && width > 0 ? width : 640}px, 100vw)`;
    const card = (
      <div className={styles.popupCard}>
        <DialogBody style={{ minHeight: 0, maxHeight: "100%" }}>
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
          {actions && !managed ? (
            <DialogActions className={styles.actions}>{actions(onClose)}</DialogActions>
          ) : null}
        </DialogBody>
      </div>
    );
    return (
      <Dialog
        open={open}
        onOpenChange={(_: unknown, data: { open: boolean }) => {
          if (!data.open) requestDismiss();
        }}
      >
        <Surface
          ref={surface}
          tabIndex={-1}
          aria-label={title}
          className={mergeClasses(styles.popupSurface)}
          style={{ width: surfaceWidth, maxWidth: "100vw" }}
        >
          {card}
          {managed ? bar(true) : null}
        </Surface>
      </Dialog>
    );
  }

  const content: ReactNode = (
    <>
      <DialogTitle
        className={mergeClasses(styles.stickyTitle, styles.drawerTitle)}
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
        className={styles.drawerContent}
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
      {actions && !managed ? (
        <DialogActions className={mergeClasses(styles.actions, styles.drawerActions)}>{actions(onClose)}</DialogActions>
      ) : null}
      {managed ? bar(false) : null}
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
      style={{ width: widthCss, padding: 0, boxSizing: "border-box" }}
    >
      <DrawerResize
        width={drawerWidth}
        onWidth={setLiveWidth}
        onCommit={(next) => {
          setLiveWidth(null);
          setStoredWidth(next);
        }}
      />
      <DialogBody style={{ display: "grid", gridTemplateRows: "minmax(0, 1fr)", width: "100%", height: "100%", flex: "1 1 auto", minHeight: 0, maxHeight: "100%", gap: 0 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 0, gridColumn: "1 / -1", minHeight: 0, height: "100%", width: "100%" }}>
          {content}
        </div>
      </DialogBody>
    </OverlayDrawer>
  );
}
