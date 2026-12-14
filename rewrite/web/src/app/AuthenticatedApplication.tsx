import { lazy, Suspense, useEffect, useState } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router";
import { useStaffSession } from "@/entities/session";
import { getWorkingSchedulesOverview } from "@/entities/working-schedules";
import { CalendarOfflineProvider } from "@/features/calendar-offline";
import { CatalogueOfflineProvider } from "@/features/catalogue-offline/model/CatalogueOfflineProvider";
import { useClientBalanceTransfers } from "@/features/client-balance-transfers/model/useClientBalanceTransfers";
import { EmployeeTrainingProvider } from "@/features/employee-training";
import { PaymentOfflineProvider } from "@/features/payment-offline/model/PaymentOfflineProvider";
import { emitDataChange, openDataChanges, startDataChanges } from "@/shared/api/live-data";
import type { Appearance } from "@/shared/lib/appearance";
import { LoadingState } from "@/shared/ui/loading";
import { AppShell } from "@/widgets/app-shell";
import { SyncStatusMenu } from "@/widgets/sync-status/ui/SyncStatusMenu";
import styles from "./App.module.css";

const ClientsPage = lazy(() =>
  import("@/pages/clients").then((module) => ({ default: module.ClientsPage })),
);
const WorkspacePage = lazy(() =>
  import("@/pages/workspace").then((module) => ({ default: module.WorkspacePage })),
);
const CataloguesPage = lazy(() =>
  import("@/pages/catalogues").then((module) => ({ default: module.CataloguesPage })),
);
const ServicesPage = lazy(() =>
  import("@/pages/catalogues").then((module) => ({ default: module.ServicesPage })),
);
const UsersPage = lazy(() =>
  import("@/pages/users").then((module) => ({ default: module.UsersPage })),
);
const PaymentsPage = lazy(() =>
  import("@/pages/payments").then((module) => ({ default: module.PaymentsPage })),
);
const VacationsPage = lazy(() =>
  import("@/pages/vacations").then((module) => ({ default: module.VacationsPage })),
);
const CalendarPage = lazy(() =>
  import("@/pages/calendar").then((module) => ({ default: module.CalendarPage })),
);
const SettingsPage = lazy(() =>
  import("@/pages/settings").then((module) => ({ default: module.SettingsPage })),
);
const AuditPage = lazy(() =>
  import("@/pages/audit/AuditPage").then((module) => ({ default: module.AuditPage })),
);

export default function AuthenticatedApplication(props: {
  staffId: string;
  appearance: Appearance;
  onToggleAppearance: () => void;
}) {
  const { staff, status, request, synchronizeIdentity } = useStaffSession();
  const balanceTransfers = useClientBalanceTransfers();
  const location = useLocation();
  const navigate = useNavigate();
  const [initialSetupPromptedFor, setInitialSetupPromptedFor] = useState<string | null>(null);
  useEffect(() => {
    if (status !== "authenticated") return;
    const controller = new AbortController();
    const synchronize = async () => {
      await synchronizeIdentity(controller.signal);
      if (!controller.signal.aborted) emitDataChange();
    };
    const stop = startDataChanges((signal) => request(openDataChanges, signal), synchronize);
    return () => {
      controller.abort();
      stop();
    };
  }, [status, request, synchronizeIdentity]);
  useEffect(() => {
    if (status !== "authenticated" || !staff || initialSetupPromptedFor === staff.staffId) return;
    const controller = new AbortController();
    request((api, signal) => getWorkingSchedulesOverview(api, signal), controller.signal)
      .then((overview) => {
        if (controller.signal.aborted) return;
        setInitialSetupPromptedFor(staff.staffId);
        if ((!overview.canPrepare && !overview.canManage) || !overview.ownNeedsInitialSetup) return;
        if (
          location.pathname !== "/settings" ||
          new URLSearchParams(location.search).get("tab") !== "schedule"
        )
          navigate("/settings?tab=schedule", { replace: true });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [
    status,
    staff,
    request,
    initialSetupPromptedFor,
    location.pathname,
    location.search,
    navigate,
  ]);
  return (
    <PaymentOfflineProvider key={`${props.staffId}:payments`}>
      <CatalogueOfflineProvider key={props.staffId}>
        <CalendarOfflineProvider key={`${props.staffId}:calendar`}>
          <EmployeeTrainingProvider
            key={props.staffId}
            staffId={props.staffId}
            canUseClientDirectory={
              staff?.permissions.some(
                (permission) => permission.permission === "clientsRead" && permission.allowed,
              ) === true
            }
            canUsePayments={
              staff?.permissions.some(
                (permission) =>
                  permission.allowed &&
                  permission.dataScope === "available" &&
                  (permission.permission === "paymentRecord" ||
                    (permission.permission === "financeRead" && permission.timeScope === "any")),
              ) === true
            }
            canManageCatalogues={
              staff?.role === "superuser" ||
              staff?.permissions.some(
                (grant) => grant.permission === "cataloguesManage" && grant.allowed,
              ) === true
            }
            canUseVacations={
              staff?.role === "superuser" ||
              staff?.permissions.some(
                (grant) =>
                  grant.allowed &&
                  (grant.permission === "ownAbsenceRequests" ||
                    grant.permission === "clientAbsences"),
              ) === true
            }
            canUseVacationRequests={
              staff?.role === "superuser" ||
              staff?.permissions.some(
                (grant) => grant.permission === "ownAbsenceRequests" && grant.allowed,
              ) === true
            }
            canUseWorkingSchedules
            canUseCalendar={
              staff?.permissions.some(
                (permission) => permission.permission === "scheduleRead" && permission.allowed,
              ) === true
            }
            canPlanCalendar={
              staff?.permissions.some(
                (permission) => permission.permission === "schedulePlan" && permission.allowed,
              ) === true
            }
          >
            <Suspense
              fallback={
                <div className={styles.loading}>
                  <LoadingState />
                </div>
              }
            >
              <Routes>
                <Route
                  element={
                    <AppShell
                      renderSyncStatus={(notifications) => (
                        <SyncStatusMenu
                          balanceTransfers={balanceTransfers}
                          notifications={notifications}
                        />
                      )}
                      appearance={props.appearance}
                      onToggleAppearance={props.onToggleAppearance}
                    />
                  }
                >
                  <Route path="/workspace" element={<WorkspacePage />} />
                  <Route path="/calendar" element={<CalendarPage />} />
                  <Route
                    path="/clients"
                    element={<ClientsPage balanceTransfers={balanceTransfers} />}
                  />
                  <Route path="/payments" element={<PaymentsPage />} />
                  <Route path="/vacations" element={<VacationsPage />} />
                  <Route path="/audit" element={<AuditPage />} />
                  <Route
                    path="/settings"
                    element={
                      <SettingsPage
                        appearance={props.appearance}
                        onToggleAppearance={props.onToggleAppearance}
                      />
                    }
                  />
                  <Route path="/catalogues/client-sources" element={<CataloguesPage />} />
                  <Route path="/catalogues/contact-kinds" element={<CataloguesPage />} />
                  <Route path="/catalogues/expense-categories" element={<CataloguesPage />} />
                  <Route path="/catalogues/rooms" element={<CataloguesPage />} />
                  <Route path="/catalogues/services" element={<ServicesPage />} />
                  <Route path="/catalogues/users" element={<UsersPage />} />
                  <Route path="/learning" element={<Navigate to="/workspace" replace />} />
                  <Route path="*" element={<Navigate to="/workspace" replace />} />
                </Route>
              </Routes>
            </Suspense>
          </EmployeeTrainingProvider>
        </CalendarOfflineProvider>
      </CatalogueOfflineProvider>
    </PaymentOfflineProvider>
  );
}
