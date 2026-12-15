import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import { createBrowserRouter, Navigate, Route, RouterProvider, Routes } from "react-router";
import { OfflineStorageProvider, useOfflineStorage } from "@/entities/offline-storage";
import { StaffSessionProvider, useStaffSession } from "@/entities/session";
import { SignInPage } from "@/pages/sign-in";
import type { StaffIdentity } from "@/shared/api";
import { type Appearance, readAppearance, saveAppearance } from "@/shared/lib/appearance";
import { LoadingState } from "@/shared/ui/loading";
import { Notifications, useErrorNotification } from "@/shared/ui/notifications";
import { PaperButton, PaperDrawerStackProvider } from "@/shared/ui/paper";
import { usePopupScrollBoundary } from "@/shared/ui/scroll-boundary";
import styles from "./App.module.css";
import { AppErrorBoundary } from "./AppErrorBoundary";
import { ApplicationRouteContext, type ApplicationRouteProps } from "./applicationRouteContext";
import { useSignInCompletion } from "./useSignInCompletion";

const AuthenticatedApplication = lazy(() => import("./AuthenticatedApplication"));
const StaffRegistrationPage = lazy(() =>
  import("@/pages/registration").then((module) => ({ default: module.StaffRegistrationPage })),
);

let applicationRouter: ReturnType<typeof createBrowserRouter> | null = null;

function getApplicationRouter() {
  applicationRouter ??= createBrowserRouter([
    {
      path: "*",
      element: (
        <AppErrorBoundary>
          <ApplicationRuntime />
        </AppErrorBoundary>
      ),
    },
  ]);
  return applicationRouter;
}

export function App({
  invitation = null,
  recovery = null,
}: {
  invitation?: string | null;
  recovery?: string | null;
}) {
  usePopupScrollBoundary();
  const [appearance, setAppearance] = useState<Appearance>(readAppearance);
  const [router] = useState(getApplicationRouter);

  useLayoutEffect(() => {
    document.documentElement.dataset.appearance = appearance;
    document.documentElement.style.colorScheme = appearance;
    const background = appearance === "dark" ? "#15120f" : "#f4e8c8";
    document.documentElement.style.backgroundColor = background;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", background);
    saveAppearance(appearance);
  }, [appearance]);

  const toggleAppearance = () =>
    setAppearance((current) => (current === "light" ? "dark" : "light"));

  return (
    <div className={styles.root}>
      <ApplicationRouteContext.Provider
        value={{ invitation, recovery, appearance, onToggleAppearance: toggleAppearance }}
      >
        <PaperDrawerStackProvider>
          <RouterProvider router={router} />
        </PaperDrawerStackProvider>
      </ApplicationRouteContext.Provider>
      <Notifications appearance={appearance} />
    </div>
  );
}

function ApplicationRuntime() {
  const props = useContext(ApplicationRouteContext);
  if (!props) throw new Error("ApplicationRouteContext is required.");
  return (
    <OfflineStorageProvider>
      <SessionWithOfflineStorage>
        <ApplicationRoutes {...props} />
      </SessionWithOfflineStorage>
    </OfflineStorageProvider>
  );
}

function SessionWithOfflineStorage({ children }: { children: ReactNode }) {
  const storage = useOfflineStorage();
  const authenticate = storage?.authenticate;
  const onAuthenticated = useCallback(
    (identity: StaffIdentity, context: { source: "credential" | "restore" }) => {
      authenticate?.(identity.staffId, context);
    },
    [authenticate],
  );
  return (
    <StaffSessionProvider
      onAuthenticated={onAuthenticated}
      onSessionCleared={() => storage?.clear()}
      onLogout={() => storage?.logout()}
    >
      <OfflineClientAccess />
      {children}
    </StaffSessionProvider>
  );
}

function OfflineClientAccess() {
  const { staff, status } = useStaffSession();
  const storage = useOfflineStorage();
  const revoke = storage?.revokeClientAccess;
  const configureWrite = storage?.configureClientWriteAccess;
  const staffId = staff?.staffId;
  const canRead = staff?.permissions.some(
    (grant) =>
      grant.permission === "clientsRead" &&
      grant.allowed &&
      grant.dataScope === "available" &&
      grant.timeScope === "any",
  );
  const canWrite = staff?.permissions.some(
    (grant) =>
      grant.permission === "clientsWrite" &&
      grant.allowed &&
      grant.dataScope === "available" &&
      ["any", "today", "currentMonth"].includes(grant.timeScope),
  );
  useEffect(() => {
    // Revoking the client vault while authenticate is still running invalidates
    // its generation before it can clear the previous logout marker.
    if (
      status !== "authenticated" ||
      !staffId ||
      storage?.staffId !== staffId ||
      storage.status !== "unlocked"
    )
      return;
    if (!canRead) void revoke?.();
    else void configureWrite?.(canWrite === true);
  }, [
    status,
    staffId,
    storage?.staffId,
    storage?.status,
    canRead,
    canWrite,
    revoke,
    configureWrite,
  ]);
  return null;
}

function ApplicationRoutes(props: ApplicationRouteProps) {
  const { staff, status, error, restoreSession } = useStaffSession();
  const finishingSignIn = useSignInCompletion(staff?.staffId ?? null, status);
  useErrorNotification(status === "restoring" ? error?.message : null, {
    title: "Не удалось восстановить сессию",
    retry: () => void restoreSession(),
  });

  return (
    <Routes>
      {(["register", "recovery"] as const).map((mode) => (
        <Route
          key={mode}
          path={`/auth/${mode}`}
          element={
            <Suspense
              fallback={
                <div className={styles.loading}>
                  <LoadingState />
                </div>
              }
            >
              <StaffRegistrationPage
                key={mode}
                invitation={
                  mode === "recovery" ? (props.recovery ?? props.invitation) : props.invitation
                }
                recovery={mode === "recovery"}
                appearance={props.appearance}
                onToggleAppearance={props.onToggleAppearance}
              />
            </Suspense>
          }
        />
      ))}
      <Route
        path="*"
        element={
          status === "restoring" ? (
            <div className={styles.loading}>
              {error ? (
                <PaperButton onClick={() => void restoreSession()}>
                  Повторить восстановление сессии
                </PaperButton>
              ) : (
                <LoadingState label="Восстановление сессии…" />
              )}
            </div>
          ) : staff && !finishingSignIn ? (
            <Suspense
              fallback={
                <div className={styles.loading}>
                  <LoadingState />
                </div>
              }
            >
              <AuthenticatedApplication key={staff.staffId} staffId={staff.staffId} {...props} />
            </Suspense>
          ) : (
            <Routes>
              <Route path="/sign-in" element={<SignInPage {...props} />} />
              <Route path="*" element={<Navigate to="/sign-in" replace />} />
            </Routes>
          )
        }
      />
    </Routes>
  );
}
