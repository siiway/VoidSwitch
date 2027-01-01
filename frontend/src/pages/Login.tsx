// The sign-in page. Signs in through Prism (the identity provider), with a
// login token, or — in development — as the owner.
//
// When a session runs out, the page the person was on is remembered
// (see lib/redirect.ts). This page says so, and sends them back after signing
// in. With OAuth the browser leaves for the identity provider and back: the
// page's path is signed into the login state and returns in the callback's
// URL fragment. If a valid session already exists (another tab signed in
// meanwhile), the person goes straight back without seeing the form for long.

import {
  Button,
  Card,
  Divider,
  MessageBar,
  MessageBarBody,
  Spinner,
  Text,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { KeyRegular } from "@fluentui/react-icons";
import { AuthShell, ThemeMenu } from "@siiway/ui-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { buildLabel, useSiteConfig } from "../site/SiteConfigContext";
import {
  Field,
PasswordInput,
} from "../components/ui";
import { isSessionExpired, peekRedirect, takeRedirect } from "../lib/redirect";
import type { Translations } from "../i18n/locales/en";

type TK = keyof Translations;

const useStyles = makeStyles({
  title: { margin: 0, letterSpacing: "-0.02em", textAlign: "center" },
  tagline: { color: tokens.colorNeutralForeground3, textAlign: "center" },
  returnBar: { width: "100%" },
  card: {
    width: "100%",
    boxSizing: "border-box",
    padding: "clamp(20px, 6vw, 36px)",
    gap: tokens.spacingVerticalL,
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    boxShadow: tokens.shadow16,
    overflowWrap: "anywhere",
  },
  heading: {
    display: "grid",
    gap: tokens.spacingVerticalXS,
    marginBottom: tokens.spacingVerticalS,
  },
  footer: { color: tokens.colorNeutralForeground4, textAlign: "center" },
});

export function Login() {
  const styles = useStyles();
  const { t } = useTranslation();
  const { user, loading, login, tokenLogin, devLogin } = useAuth();
  const { config } = useSiteConfig();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tokenOpen, setTokenOpen] = useState(false);
  const [loginToken, setLoginToken] = useState("");

  const redirectTo = peekRedirect();
  // The path goes to the backend with the login request, so the OAuth round
  // trip can bring it back. `rememberRedirect` keeps it for the other ways in.
  const startOAuth = () => login(redirectTo);

  // Already signed in on arrival — the session ran out in another tab and
  // that tab's sign-in has since restored it: go back to the page. A sign-in
  // made on this page navigates itself, and must not be navigated again from
  // here (the second hop would find the remembered page already taken).
  const signedInHere = useRef(false);
  useEffect(() => {
    if (loading || !user || signedInHere.current) return;
    const back = takeRedirect();
    navigate(back ?? "/", { replace: true });
  }, [loading, user, navigate]);

  async function run(signIn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      // `devLogin` and `tokenLogin` arm the announcements popup themselves.
      signedInHere.current = true;
      await signIn();
      const back = takeRedirect();
      navigate(back ?? "/", { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const version = buildLabel(config);

  return (
    <AuthShell maxWidth={440} gap={12}>
      <div style={{ position: "absolute", top: 12, right: 12 }}>
        <ThemeMenu label={t("login.toggleTheme" as TK)} />
      </div>

      <Card className={styles.card} appearance="subtle">
        <div className={styles.heading}>
          <Text as="h1" size={600} weight="bold" className={styles.title} block>
            {t("login.brand" as TK)}
          </Text>
          <Text size={300} className={styles.tagline} block>
            {t("login.tagline" as TK)}
          </Text>
        </div>

        {isSessionExpired() ? (
          <MessageBar className={styles.returnBar} intent="info">
            <MessageBarBody>{t("common.signInExpired" as TK)}</MessageBarBody>
          </MessageBar>
        ) : null}

        {loading ? (
          <div style={{ display: "grid", placeItems: "center", padding: 24 }}>
            <Spinner size="small" label={t("login.checking" as TK)} />
          </div>
        ) : (
          <>
            <Button appearance="primary" size="large" onClick={startOAuth} disabled={busy}>
              {t("login.signIn" as TK)}
            </Button>
            {config.dev_mode ? (
              <>
                <Divider>{t("login.devMode" as TK)}</Divider>
                <Button
                  appearance="outline"
                  size="large"
                  onClick={() => void run(devLogin)}
                  disabled={busy}
                >
                  {t("login.devSignIn" as TK)}
                </Button>
                <Text size={200} className={styles.tagline} block>
                  {t("login.devHint" as TK)}
                </Text>
              </>
            ) : null}
            {tokenOpen ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <Divider>{t("login.tokenDivider" as TK)}</Divider>
                <Field label={t("login.tokenLabel" as TK)}>
                  <PasswordInput
                    value={loginToken}
                    disabled={busy}
                    onChange={(_, d) => setLoginToken(d.value)}
                    autoComplete="off"
                  />
                </Field>
                <Button
                  appearance="outline"
                  icon={<KeyRegular />}
                  disabled={busy || !loginToken.trim()}
                  onClick={() => void run(() => tokenLogin(loginToken.trim()))}
                >
                  {t("login.tokenSubmit" as TK)}
                </Button>
              </div>
            ) : null}
            {error ? <MessageBar intent="error">{error}</MessageBar> : null}
          </>
        )}

        {!tokenOpen && !loading ? (
          <Button
            appearance="transparent"
            icon={<KeyRegular />}
            onClick={() => setTokenOpen(true)}
            style={{ color: tokens.colorNeutralForeground3 }}
          >
            {t("login.useToken" as TK)}
          </Button>
        ) : null}
      </Card>
      {version ? (
        <Text size={100} className={styles.footer}>
          {t("nav.brand" as TK)} {version}
        </Text>
      ) : null}
    </AuthShell>
  );
}
