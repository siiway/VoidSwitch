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
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { useToast } from "@siiway/ui-react";
import {
  createContext,
  useCallback,
  useContext,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";

// ── toasts ──────────────────────────────────────────────────────────────────

export type Intent = "success" | "error" | "warning" | "info";

/** `notify(title, body?, intent?)`: a toast at the top right. A new one goes on top. */
export type Notify = (title: string, body?: string, intent?: Intent) => void;

const TTL_MS: Record<Intent, number> = { success: 3000, info: 3500, warning: 6000, error: 8000 };

export { ToastProvider } from "@siiway/ui-react";

export function useNotify(): Notify {
  const send = useToast();
  return useCallback((title, body, intent = "info") => {
    send({ title, body, intent, timeout: TTL_MS[intent] });
  }, [send]);
}

const NOTIFY_TTL: Record<string, number> = { success: 3000, info: 3500, warning: 6000, error: 10000 };

/** Send a toast built from a `ToastNotice`-shaped object (an `action` button,
 *  a longer lifetime). An unknown intent keeps the library default. */
export function useNotifyToast() {
  const send = useToast();
  return useCallback(
    (notice: {
      title: string;
      body?: string;
      intent?: Intent;
      action?: ReactNode;
      timeout?: number;
    }) => {
      const intent = notice.intent ?? "info";
      send({
        title: notice.title,
        body: notice.body,
        intent,
        action: notice.action,
        timeout: notice.timeout ?? NOTIFY_TTL[intent] ?? 5000,
      });
    },
    [send],
  );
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
