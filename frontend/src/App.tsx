import { Navigate, Route, Routes } from "react-router-dom";
import { Spinner } from "@fluentui/react-components";
import { useAuth } from "./auth/AuthContext";
import { Layout } from "./components/Layout";
import { Login } from "./pages/Login";
import { LoginCallback } from "./pages/LoginCallback";
import { Dashboard } from "./pages/Dashboard";
import { Providers } from "./pages/Providers";
import { Models } from "./pages/Models";
import { ProviderKeys } from "./pages/ProviderKeys";
import { Nodes } from "./pages/Nodes";
import { ModelRoute } from "./pages/ModelRoute";
import { Tokens } from "./pages/Tokens";
import { Users } from "./pages/Users";
import { RoleGroups } from "./pages/RoleGroups";
import { SettingsPage } from "./pages/Settings";
import { Audit, Logs } from "./pages/Logs";
import { Statistics } from "./pages/Statistics";
import { MyToken } from "./pages/MyToken";
import { PlatformAPIKeys } from "./pages/PlatformAPIKeys";
import { Chat } from "./pages/Chat";
import { rememberRedirect } from "./lib/redirect";
import type { ReactNode } from "react";

/**
 * A page only some roles reach. Someone not signed in is sent to the sign-in
 * page, which remembers this page and returns to it after they sign in.
 * Someone signed in without the role is sent to the dashboard.
 */
function Protected({
  children,
  staff,
  owner,
  roleGroupAdmin,
}: {
  children: ReactNode;
  staff?: boolean;
  owner?: boolean;
  roleGroupAdmin?: boolean;
}) {
  const { user, loading, isStaff, isOwner, isRoleGroupAdmin } = useAuth();
  if (loading) {
    return (
      <div style={{ display: "grid", placeItems: "center", height: "100vh" }}>
        <Spinner size="small" label="Loading…" />
      </div>
    );
  }
  if (!user) {
    rememberRedirect();
    return <Navigate to="/login" replace />;
  }
  if (owner && !isOwner) return <Navigate to="/dashboard" replace />;
  if (staff && !isStaff && (!roleGroupAdmin || !isRoleGroupAdmin)) {
    return <Navigate to="/dashboard" replace />;
  }
  return <>{children}</>;
}

function Home() {
  // Everyone lands on the dashboard: staff see platform stats, members see
  // their own usage. Both see announcements there.
  return <Navigate to="/dashboard" replace />;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/login/callback" element={<LoginCallback />} />
      <Route
        element={
          <Protected>
            <Layout />
          </Protected>
        }
      >
        <Route path="/" element={<Home />} />
        <Route
          path="/dashboard"
          element={
            <Protected>
              <Dashboard />
            </Protected>
          }
        />
        <Route
          path="/providers"
          element={
            <Protected staff>
              <Providers />
            </Protected>
          }
        />
        <Route
          path="/models"
          element={
            <Protected>
              <Models />
            </Protected>
          }
        />
        <Route
          path="/providers/:id/keys"
          element={
            <Protected staff>
              <ProviderKeys />
            </Protected>
          }
        />
        <Route
          path="/nodes"
          element={
            <Protected staff>
              <Nodes />
            </Protected>
          }
        />
        <Route
          path="/models/:modelId/route"
          element={
            <Protected staff>
              <ModelRoute />
            </Protected>
          }
        />
        <Route
          path="/api-keys"
          element={
            <Protected staff>
              <PlatformAPIKeys />
            </Protected>
          }
        />
        <Route
          path="/tokens"
          element={
            <Protected owner>
              <Tokens />
            </Protected>
          }
        />
        <Route
          path="/users"
          element={
            <Protected staff roleGroupAdmin>
              <Users />
            </Protected>
          }
        />
        <Route
          path="/role-groups"
          element={
            <Protected staff>
              <RoleGroups />
            </Protected>
          }
        />
        <Route
          path="/settings"
          element={
            <Protected staff>
              <SettingsPage />
            </Protected>
          }
        />
        <Route
          path="/logs"
          element={
            <Protected>
              <Logs />
            </Protected>
          }
        />
        <Route
          path="/audit"
          element={
            <Protected staff roleGroupAdmin>
              <Audit />
            </Protected>
          }
        />
        <Route
          path="/stats"
          element={
            <Protected>
              <Statistics />
            </Protected>
          }
        />
        <Route path="/token" element={<MyToken />} />
        <Route path="/chat" element={<Chat />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
