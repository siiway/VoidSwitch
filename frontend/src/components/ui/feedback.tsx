// Feedback for actions: a stack of toasts that pause on hover and count
// down, and a yes-or-no dialog that a destructive action awaits.
//
//   const notify = useNotify();
//   notify(t("saved"), undefined, "success");
//   notify(t("failed"), err.message, "error");
//
//   const confirm = useConfirm();
//   if (!(await confirm({ title, message, confirmLabel, tone: "danger" }))) return;
//   return <>{page}{confirmDialog}</>;   // the dialog is rendered once per page

import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Portal,
  Text,
  Tooltip,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import {
  CheckmarkCircleRegular,
  DismissCircleRegular,
  DismissRegular,
  InfoRegular,
  WarningRegular,
} from "@fluentui/react-icons";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";

// ── toasts ──────────────────────────────────────────────────────────────────

export type Intent = "success" | "error" | "warning" | "info";

/** `notify(title, body?, intent?)`: a toast at the top right. A new one goes on top. */
export type Notify = (title: string, body?: string, intent?: Intent) => void;

interface ToastItem {
  id: number;
  title: string;
  body?: string;
  intent: Intent;
  leaving: boolean;
}

// Errors stay longer: they often carry a message worth reading again.
const TTL_MS: Record<Intent, number> = { success: 3000, info: 3500, warning: 6000, error: 8000 };
const LEAVE_MS = 160;
const MAX_TOASTS = 5;

const INTENT_META: Record<Intent, { icon: ReactElement; color: string }> = {
  success: {
    icon: <CheckmarkCircleRegular />,
    color: tokens.colorStatusSuccessForeground1,
  },
  error: { icon: <DismissCircleRegular />, color: tokens.colorStatusDangerForeground1 },
  warning: { icon: <WarningRegular />, color: tokens.colorStatusWarningForeground1 },
  info: { icon: <InfoRegular />, color: tokens.colorBrandForegroundLink },
};

const useToastStyles = makeStyles({
  portal: { zIndex: 2000001 },
  stack: {
    position: "fixed",
    top: "12px",
    right: "12px",
    zIndex: 200000,
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    // The stack covers nothing: only the cards themselves take the pointer.
    pointerEvents: "none",
  },
  card: {
    position: "relative",
    overflow: "hidden",
    width: "340px",
    maxWidth: "calc(100vw - 24px)",
    boxSizing: "border-box",
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: tokens.borderRadiusLarge,
    boxShadow: tokens.shadow16,
    pointerEvents: "auto",
    animationName: {
      from: { opacity: "0", transform: "translateX(16px)" },
      to: { opacity: "1", transform: "translateX(0)" },
    },
    animationDuration: "180ms",
    animationTimingFunction: "ease-out",
    "@media (prefers-reduced-motion: reduce)": { animationName: "none" },
  },
  leaving: {
    opacity: "0",
    transform: "translateX(14px)",
    transitionProperty: "opacity, transform",
    transitionDuration: "150ms",
  },
  body: {
    display: "flex",
    alignItems: "flex-start",
    gap: "8px",
    padding: "10px 8px 10px 12px",
  },
  icon: { display: "inline-flex", flexShrink: 0, marginTop: "1px", fontSize: "16px" },
  text: { flex: 1, minWidth: 0 },
  countdown: {
    position: "absolute",
    left: 0,
    bottom: 0,
    height: "2px",
    backgroundColor: "currentColor",
  },
});

function ToastCard({ toast, onDismiss }: { toast: ToastItem; onDismiss: (id: number) => void }) {
  const styles = useToastStyles();
  const { t } = useTranslation();
  const [remaining, setRemaining] = useState(1);
  const [paused, setPaused] = useState(false);
  const elapsed = useRef(0);
  const meta = INTENT_META[toast.intent];
  const ttl = TTL_MS[toast.intent];

  // The countdown is the time left: it only runs while the pointer is away,
  // and resumes from where pausing stopped it.
  useEffect(() => {
    if (paused || toast.leaving) return;
    const base = elapsed.current;
    const started = performance.now();
    const interval = window.setInterval(() => {
      const now = base + (performance.now() - started);
      elapsed.current = now;
      if (now >= ttl) onDismiss(toast.id);
      else setRemaining(1 - now / ttl);
    }, 50);
    return () => window.clearInterval(interval);
  }, [paused, toast.id, toast.leaving, ttl, onDismiss]);

  return (
    <div
      role={toast.intent === "error" ? "alert" : "status"}
      className={toast.leaving ? `${styles.card} ${styles.leaving}` : styles.card}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div className={styles.body}>
        <span aria-hidden className={styles.icon} style={{ color: meta.color }}>
          {meta.icon}
        </span>
        <div className={styles.text}>
          <Text size={300} weight="semibold" block>
            {toast.title}
          </Text>
          {toast.body ? (
            <Text
              size={200}
              block
              style={{
                color: tokens.colorNeutralForeground2,
                overflowWrap: "anywhere",
                userSelect: "text",
              }}
            >
              {toast.body}
            </Text>
          ) : null}
        </div>
        <Tooltip content={t("common.close")} relationship="label">
          <Button
            size="small"
            appearance="transparent"
            icon={<DismissRegular />}
            onClick={() => onDismiss(toast.id)}
            aria-label={t("common.close")}
          />
        </Tooltip>
      </div>
      <div
        aria-hidden
        className={styles.countdown}
        style={{ width: `${Math.max(0, remaining) * 100}%`, color: meta.color }}
      />
    </div>
  );
}

const ToastContext = createContext<Notify>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const styles = useToastStyles();
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((all) => all.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    window.setTimeout(() => setToasts((all) => all.filter((t) => t.id !== id)), LEAVE_MS);
  }, []);

  const notify: Notify = useCallback((title, body, intent = "info") => {
    const id = nextId.current++;
    setToasts((all) => [{ id, title, body, intent, leaving: false }, ...all].slice(0, MAX_TOASTS));
  }, []);

  return (
    <ToastContext.Provider value={notify}>
      {children}
      {/* Above every dialog and popover portal. */}
      <Portal mountNode={{ className: styles.portal }}>
      <div className={styles.stack}>
        {toasts.map((toast) => (
          <ToastCard key={toast.id} toast={toast} onDismiss={dismiss} />
        ))}
      </div>
      </Portal>
    </ToastContext.Provider>
  );
}

export function useNotify(): Notify {
  return useContext(ToastContext);
}

// ── confirm dialog ──────────────────────────────────────────────────────────

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** `danger` draws the confirming button in red, for an action that destroys. */
  tone?: "primary" | "danger";
}

/** Asks a yes-or-no question and resolves to the answer. */
export type Confirm = (opts: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<Confirm>(async () => false);

const useConfirmStyles = makeStyles({
  danger: {
    backgroundColor: tokens.colorPaletteRedBackground3,
    border: `1px solid ${tokens.colorPaletteRedBackground3}`,
    ":hover": {
      backgroundColor: tokens.colorPaletteRedForeground1,
      border: `1px solid ${tokens.colorPaletteRedForeground1}`,
    },
    ":active": {
      backgroundColor: tokens.colorPaletteRedForeground2,
      border: `1px solid ${tokens.colorPaletteRedForeground2}`,
    },
  },
});

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const styles = useConfirmStyles();
  const { t } = useTranslation();
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const titleId = useId();

  const confirm: Confirm = useCallback((options: ConfirmOptions) => {
    // A second question while one is open answers the first with "no".
    resolver.current?.(false);
    setOpts(options);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const settle = useCallback(
    (ok: boolean) => {
      resolver.current?.(ok);
      resolver.current = null;
      setOpts(null);
    },
    [],
  );

  // A dialog that asks about a destructive action is alert-modal: Tab stays
  // inside it until it is answered.
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <Dialog
        open={opts !== null}
        modalType="alert"
        onOpenChange={(_, d) => !d.open && settle(false)}
      >
        <DialogSurface aria-labelledby={opts ? titleId : undefined}>
          <DialogBody>
            <DialogTitle id={titleId}>{opts?.title ?? t("common.areYouSure")}</DialogTitle>
            {opts && (
              <DialogContent style={{ whiteSpace: "pre-line", userSelect: "text" }}>
                {opts.message}
              </DialogContent>
            )}
            <DialogActions>
              <Button appearance="secondary" onClick={() => settle(false)}>
                {opts?.cancelLabel ?? t("common.cancel")}
              </Button>
              <Button
                appearance="primary"
                className={opts?.tone === "danger" ? styles.danger : undefined}
                onClick={() => settle(true)}
              >
                {opts?.confirmLabel ?? t("common.confirm")}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): Confirm {
  return useContext(ConfirmContext);
}
