// Where the identity provider returns to. The session token is in the URL
// fragment (never the query, so it stays out of server logs and referrers),
// beside `redirect` — the page the login started from, carried through the
// round trip in the signed state. Both are stripped from the address bar at
// once: the token is a live credential and must not linger in history.

import { Spinner, MessageBar, MessageBarBody, Title3, makeStyles, tokens } from "@fluentui/react-components";import { AuthShell } from "@siiway/ui-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { setToken } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { armAnnouncementsPopup } from "../components/Announcements";
import { isSafeRedirect, rememberRedirect, takeRedirect } from "../lib/redirect";
import type { Translations } from "../i18n/locales/en";

type TK = keyof Translations;

const useStyles = makeStyles({
  center: { textAlign: "center" },
  title: { margin: 0, marginBottom: "8px" },
  link: { color: tokens.colorBrandForegroundLink, cursor: "pointer", marginTop: "12px", display: "inline-block" },
});

export function LoginCallback() {
  const styles = useStyles();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { reload } = useAuth();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
    const token = hash.get("access_token");
    const err = hash.get("error");
    if (err) {
      setError(err);
      return;
    }
    if (!token) {
      setError("missing_token");
      return;
    }
    setToken(token);
    // The page the login started from came back with the token: make it the
    // place `takeRedirect` leads to, as it is for the other ways of signing in.
    const back = hash.get("redirect");
    if (back && isSafeRedirect(back)) rememberRedirect(back);
    history.replaceState(null, "", location.pathname);
    // Show the announcements popup once after this fresh sign-in.
    armAnnouncementsPopup();
    void reload().then(() => navigate(takeRedirect() ?? "/", { replace: true }));
    // Runs once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const denied = error === "access_denied";

  return (
    <AuthShell maxWidth={380}>
      {error ? (
        <div className={styles.center}>
          <Title3 className={styles.title}>
            {t(denied ? "login.accessDeniedTitle" : "login.signInFailed" as TK)}
          </Title3>
          <MessageBar intent="error">
            <MessageBarBody>{denied ? t("login.accessDenied" as TK) : error}</MessageBarBody>
          </MessageBar>
          <span
            className={styles.link}
            onClick={() => navigate("/login", { replace: true })}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === "Enter" && navigate("/login", { replace: true })}
          >
            {t("login.tryAgain" as TK)}
          </span>
        </div>
      ) : (
        <div style={{ display: "grid", placeItems: "center", padding: 24 }}>
          <Spinner size="small" label={t("login.completing" as TK)} />
        </div>
      )}
    </AuthShell>
  );
}
