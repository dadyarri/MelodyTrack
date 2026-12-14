import { Collapsible } from "@base-ui/react/collapsible";
import { Menu } from "@base-ui/react/menu";
import { type ReactNode, useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useStaffSession } from "@/entities/session";
import { useEmployeeTraining } from "@/features/employee-training";
import { StaffNotificationInbox, useStaffNotifications } from "@/features/staff-notifications";
import { ReleaseNotesProvider, ReleaseVersion } from "@/features/view-release-notes";
import type { Appearance } from "@/shared/lib/appearance";
import { Brand } from "@/shared/ui/Brand";
import { Icon } from "@/shared/ui/Icon";
import { LoadingIndicator } from "@/shared/ui/loading";
import { useErrorNotification } from "@/shared/ui/notifications";
import { PaperButton, PaperDrawer, PaperTooltip } from "@/shared/ui/paper";
import styles from "./AppShell.module.css";

export function AppShell({
  appearance,
  onToggleAppearance,
  renderSyncStatus,
}: {
  appearance: Appearance;
  onToggleAppearance: () => void;
  renderSyncStatus?:
    | ((notifications: ReturnType<typeof useStaffNotifications>) => ReactNode)
    | undefined;
}) {
  const { staff } = useStaffSession();
  const training = useEmployeeTraining();
  if (!staff) return null;
  return (
    <ReleaseNotesProvider
      key={staff.staffId}
      staffId={staff.staffId}
      canViewHistory={staff.role === "superuser" || staff.role === "administrator"}
      enabled={training.ready && !training.active}
    >
      <ShellContent
        appearance={appearance}
        onToggleAppearance={onToggleAppearance}
        renderSyncStatus={renderSyncStatus}
      />
    </ReleaseNotesProvider>
  );
}

function ShellContent({
  appearance,
  onToggleAppearance,
  renderSyncStatus,
}: {
  appearance: Appearance;
  onToggleAppearance: () => void;
  renderSyncStatus?:
    | ((notifications: ReturnType<typeof useStaffNotifications>) => ReactNode)
    | undefined;
}) {
  const { staff, signOut, error } = useStaffSession();
  const notifications = useStaffNotifications();
  const training = useEmployeeTraining();
  const [signingOut, setSigningOut] = useState(false);
  const [logoutFailed, setLogoutFailed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  useErrorNotification(notifications.receivedAt !== null ? notifications.error : null, {
    title: "Не удалось обновить уведомления",
    retry: notifications.refresh,
  });
  const [cataloguesOpen, setCataloguesOpen] = useState(
    location.pathname.startsWith("/catalogues/"),
  );
  useEffect(() => {
    if (location.pathname.startsWith("/catalogues/")) setCataloguesOpen(true);
  }, [location.pathname]);
  const navigation = (collapsed: boolean) => (
    <>
      <PaperTooltip title={collapsed && "Главная"} side="right">
        <NavLink to="/workspace" aria-label="Главная" onClick={() => setMenuOpen(false)}>
          <Icon name="home" /> <span className={styles.navigationLabel}>Главная</span>
        </NavLink>
      </PaperTooltip>
      {staff?.permissions.some((grant) => grant.permission === "clientsRead" && grant.allowed) && (
        <PaperTooltip title={collapsed && "Клиенты"} side="right">
          <NavLink to="/clients" aria-label="Клиенты" onClick={() => setMenuOpen(false)}>
            <Icon name="users" /> <span className={styles.navigationLabel}>Клиенты</span>
          </NavLink>
        </PaperTooltip>
      )}
      {staff?.permissions.some((grant) => grant.permission === "scheduleRead" && grant.allowed) && (
        <PaperTooltip title={collapsed && "Расписание"} side="right">
          <NavLink to="/calendar" aria-label="Расписание" onClick={() => setMenuOpen(false)}>
            <Icon name="calendar" /> <span className={styles.navigationLabel}>Расписание</span>
          </NavLink>
        </PaperTooltip>
      )}
      {staff?.permissions.some(
        (grant) =>
          grant.allowed &&
          grant.dataScope === "available" &&
          (grant.permission === "paymentRecord" ||
            (grant.permission === "financeRead" && grant.timeScope === "any")),
      ) && (
        <PaperTooltip title={collapsed && "Платежи"} side="right">
          <NavLink to="/payments" aria-label="Платежи" onClick={() => setMenuOpen(false)}>
            <Icon name="payments" /> <span className={styles.navigationLabel}>Платежи</span>
          </NavLink>
        </PaperTooltip>
      )}
      {(staff?.role === "superuser" ||
        staff?.permissions.some(
          (grant) =>
            grant.allowed &&
            (grant.permission === "ownAbsenceRequests" || grant.permission === "clientAbsences"),
        )) && (
        <PaperTooltip title={collapsed && "Отпуска"} side="right">
          <NavLink to="/vacations" aria-label="Отпуска" onClick={() => setMenuOpen(false)}>
            <Icon name="calendar" /> <span className={styles.navigationLabel}>Отпуска</span>
          </NavLink>
        </PaperTooltip>
      )}
      {staff?.role === "superuser" && (
        <PaperTooltip title={collapsed && "Аудит"} side="right">
          <NavLink to="/audit" aria-label="Аудит" onClick={() => setMenuOpen(false)}>
            <Icon name="audit" /> <span className={styles.navigationLabel}>Аудит</span>
          </NavLink>
        </PaperTooltip>
      )}
      {staff?.role === "superuser" && (
        <Collapsible.Root open={cataloguesOpen} onOpenChange={setCataloguesOpen}>
          <PaperTooltip
            title={collapsed && (cataloguesOpen ? "Скрыть справочники" : "Раскрыть справочники")}
            side="right"
          >
            <Collapsible.Trigger className={styles.catalogueTrigger} aria-label="Справочники">
              <Icon name="database" />
              <span className={styles.navigationLabel}>Справочники</span>
              <span className={styles.catalogueChevron}>
                <Icon name="chevronDown" size={16} />
              </span>
            </Collapsible.Trigger>
          </PaperTooltip>
          <Collapsible.Panel className={styles.catalogueLinks}>
            <PaperTooltip title={collapsed && "Источники клиентов"} side="right">
              <NavLink
                to="/catalogues/client-sources"
                aria-label="Источники клиентов"
                onClick={() => setMenuOpen(false)}
              >
                <Icon name="clientSources" />{" "}
                <span className={styles.navigationLabel}>Источники</span>
              </NavLink>
            </PaperTooltip>
            <PaperTooltip title={collapsed && "Виды контактов"} side="right">
              <NavLink
                to="/catalogues/contact-kinds"
                aria-label="Виды контактов"
                onClick={() => setMenuOpen(false)}
              >
                <Icon name="contactKinds" />{" "}
                <span className={styles.navigationLabel}>Виды контактов</span>
              </NavLink>
            </PaperTooltip>
            <PaperTooltip title={collapsed && "Категории расходов"} side="right">
              <NavLink
                to="/catalogues/expense-categories"
                aria-label="Категории расходов"
                onClick={() => setMenuOpen(false)}
              >
                <Icon name="expenseCategories" />{" "}
                <span className={styles.navigationLabel}>Категории расходов</span>
              </NavLink>
            </PaperTooltip>
            {staff?.permissions.some(
              (grant) => grant.permission === "cataloguesManage" && grant.allowed,
            ) ? (
              <PaperTooltip title={collapsed && "Помещения"} side="right">
                <NavLink
                  to="/catalogues/rooms"
                  aria-label="Помещения"
                  onClick={() => setMenuOpen(false)}
                >
                  <Icon name="rooms" /> <span className={styles.navigationLabel}>Помещения</span>
                </NavLink>
              </PaperTooltip>
            ) : null}
            <PaperTooltip title={collapsed && "Услуги"} side="right">
              <NavLink
                to="/catalogues/services"
                aria-label="Услуги"
                onClick={() => setMenuOpen(false)}
              >
                <Icon name="services" /> <span className={styles.navigationLabel}>Услуги</span>
              </NavLink>
            </PaperTooltip>
            <PaperTooltip title={collapsed && "Пользователи"} side="right">
              <NavLink
                to="/catalogues/users"
                aria-label="Пользователи"
                onClick={() => setMenuOpen(false)}
              >
                <Icon name="staff" /> <span className={styles.navigationLabel}>Пользователи</span>
              </NavLink>
            </PaperTooltip>
          </Collapsible.Panel>
        </Collapsible.Root>
      )}
      {staff?.role !== "superuser" &&
      staff?.permissions.some(
        (grant) => grant.permission === "cataloguesManage" && grant.allowed,
      ) ? (
        <PaperTooltip title={collapsed && "Помещения"} side="right">
          <NavLink to="/catalogues/rooms" aria-label="Помещения" onClick={() => setMenuOpen(false)}>
            <Icon name="rooms" /> <span className={styles.navigationLabel}>Помещения</span>
          </NavLink>
        </PaperTooltip>
      ) : null}
    </>
  );
  const sessionError = error
    ? `${error.message}${error.traceId ? ` · Код обращения: ${error.traceId}` : ""}`
    : logoutFailed
      ? "Не удалось завершить сессию."
      : null;
  useErrorNotification(sessionError, {
    title: "Ошибка сессии",
  });

  async function leave() {
    setSigningOut(true);
    setLogoutFailed(false);
    try {
      await signOut();
    } catch {
      setLogoutFailed(true);
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <div
      className={`${styles.workspaceLayout} ${sidebarCollapsed ? styles.workspaceLayoutCollapsed : ""}`}
    >
      <aside className={styles.workspaceSidebar}>
        <PaperTooltip title={sidebarCollapsed && "Главная"} side="right">
          <NavLink to="/workspace" className={styles.brandLink ?? ""}>
            <Brand compact={sidebarCollapsed} />
          </NavLink>
        </PaperTooltip>
        <nav
          id="desktop-app-navigation"
          className={styles.workspaceNavigation}
          aria-label="Разделы приложения"
        >
          {navigation(sidebarCollapsed)}
        </nav>
        <div className={styles.workspaceVersionFooter}>
          <ReleaseVersion compact={sidebarCollapsed} />
        </div>
      </aside>

      <div className={styles.workspaceMain}>
        <header className={styles.workspaceHeader}>
          <PaperTooltip title={sidebarCollapsed ? "Развернуть меню" : "Свернуть меню"} side="right">
            <PaperButton
              iconOnly
              className={styles.desktopMenuToggle}
              aria-label={sidebarCollapsed ? "Развернуть меню" : "Свернуть меню"}
              aria-expanded={!sidebarCollapsed}
              aria-controls="desktop-app-navigation"
              icon={<Icon name={sidebarCollapsed ? "next" : "previous"} />}
              onClick={() => setSidebarCollapsed((collapsed) => !collapsed)}
            />
          </PaperTooltip>
          <div className={styles.mobileBrand}>
            <PaperTooltip title="Открыть меню">
              <PaperButton
                iconOnly
                aria-label="Открыть меню"
                aria-expanded={menuOpen}
                aria-controls="mobile-app-navigation"
                icon={<Icon name="menu" />}
                onClick={() => setMenuOpen(true)}
              />
            </PaperTooltip>
            <Brand />
          </div>
          <div className={styles.headerActions}>
            {renderSyncStatus?.(notifications)}
            <PaperTooltip title="Уведомления">
              <button
                data-paper-icon-button=""
                type="button"
                className={styles.notificationsTrigger}
                aria-label={
                  notifications.unreadCount > 0
                    ? `Уведомления, непрочитанных: ${notifications.unreadCount}`
                    : "Уведомления"
                }
                aria-expanded={notificationsOpen}
                data-icon-button-open={notificationsOpen || undefined}
                data-guide-target="staff-notifications"
                onClick={() => setNotificationsOpen(true)}
              >
                <Icon name="bell" />
                {notifications.unreadCount > 0 ? (
                  <span className={styles.notificationCount} aria-hidden="true">
                    {notifications.unreadCount > 99 ? "99+" : notifications.unreadCount}
                  </span>
                ) : null}
              </button>
            </PaperTooltip>
            <Menu.Root>
              <PaperTooltip title="Меню пользователя">
                <Menu.Trigger
                  data-paper-icon-button=""
                  type="button"
                  disabled={signingOut}
                  aria-busy={signingOut || undefined}
                  aria-label={`Меню пользователя ${staff?.firstName?.trim() || staff?.login || ""}`}
                  className={styles.accountMenuTrigger}
                >
                  {signingOut ? (
                    <LoadingIndicator size="small" />
                  ) : (
                    <span className={styles.accountIcon}>
                      <Icon name="profile" />
                    </span>
                  )}
                  <span className={styles.accountGreeting}>
                    Привет, {staff?.firstName?.trim() || staff?.login}
                  </span>
                  <Icon name="chevronDown" size={16} />
                </Menu.Trigger>
              </PaperTooltip>
              <Menu.Portal>
                <Menu.Positioner
                  className={styles.menuPositioner}
                  side="bottom"
                  align="end"
                  sideOffset={6}
                  collisionAvoidance={{ side: "none", align: "shift", fallbackAxisSide: "none" }}
                >
                  <Menu.Popup className={styles.accountMenu} data-popup-scroll-boundary>
                    <Menu.Item
                      className={styles.menuItem}
                      disabled={signingOut}
                      onClick={() => navigate("/settings")}
                    >
                      <Icon name="settings" />
                      Настройки
                    </Menu.Item>
                    <Menu.Item
                      className={styles.menuItem}
                      disabled={signingOut}
                      onClick={onToggleAppearance}
                    >
                      <Icon name={appearance === "light" ? "moon" : "sun"} />
                      {appearance === "light" ? "Тёмная тема" : "Светлая тема"}
                    </Menu.Item>
                    <Menu.Item
                      className={styles.menuItem}
                      disabled={signingOut}
                      onClick={training.openGuide}
                    >
                      <Icon name="book" />
                      Гайд по приложению
                    </Menu.Item>
                    <Menu.Separator className={styles.menuSeparator} />
                    <Menu.Item
                      className={`${styles.menuItem} ${styles.dangerItem}`}
                      disabled={signingOut}
                      onClick={() => void leave()}
                    >
                      <Icon name="logout" />
                      Выйти
                    </Menu.Item>
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.Root>
          </div>
        </header>

        <PaperDrawer
          title="Меню"
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          className={styles.mobileMenu}
          width="360px"
          footer={<ReleaseVersion onOpen={() => setMenuOpen(false)} />}
        >
          <nav
            id="mobile-app-navigation"
            className={`${styles.workspaceNavigation} ${styles.mobileNavigation}`}
            aria-label="Разделы приложения на телефоне"
          >
            {navigation(false)}
          </nav>
        </PaperDrawer>

        <StaffNotificationInbox
          open={notificationsOpen}
          onClose={() => setNotificationsOpen(false)}
          notifications={notifications.notifications}
          pendingReadIds={notifications.pendingReadIds}
          loading={notifications.loading}
          error={
            notifications.actionError ??
            (notifications.receivedAt === null ? notifications.error : null)
          }
          offline={notifications.offline}
          canQueueReads={notifications.canQueueReads}
          receivedAt={notifications.receivedAt}
          markingId={notifications.markingId}
          onRefresh={notifications.refresh}
          onMarkRead={(id) => void notifications.markRead(id)}
          onMarkAllRead={() => void notifications.markAllRead()}
          onOpenAppointment={(item) => {
            setNotificationsOpen(false);
            navigate(`/calendar?appointment=${encodeURIComponent(item.subjectId)}`);
          }}
          onOpenVacation={(item) => {
            setNotificationsOpen(false);
            const query =
              item.eventKind === "vacationChanged"
                ? `vacation=${encodeURIComponent(item.subjectId)}`
                : `request=${encodeURIComponent(item.subjectId)}`;
            navigate(`/vacations?${query}`);
          }}
          onOpenWorkingSchedule={(item) => {
            setNotificationsOpen(false);
            navigate(
              item.subjectId === staff?.staffId
                ? "/settings?tab=schedule"
                : `/catalogues/users?schedule=${encodeURIComponent(item.subjectId)}`,
            );
          }}
        />

        <main id="main-content" className={styles.workspaceContent}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}
