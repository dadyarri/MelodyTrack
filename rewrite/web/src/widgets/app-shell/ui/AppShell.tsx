import { Collapsible } from "@base-ui/react/collapsible";
import { Menu } from "@base-ui/react/menu";
import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router";
import { useStaffSession } from "@/entities/session";
import { useEmployeeTraining } from "@/features/employee-training";
import { ReleaseNotesProvider, ReleaseVersion } from "@/features/view-release-notes";
import type { Appearance } from "@/shared/lib/appearance";
import { Brand } from "@/shared/ui/Brand";
import { Icon } from "@/shared/ui/Icon";
import { LoadingIndicator } from "@/shared/ui/loading";
import { useErrorNotification, useOfflineNotifications } from "@/shared/ui/notifications";
import { PaperButton, PaperDrawer } from "@/shared/ui/paper";
import styles from "./AppShell.module.css";

export function AppShell({
  appearance,
  onToggleAppearance,
}: {
  appearance: Appearance;
  onToggleAppearance: () => void;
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
      <ShellContent appearance={appearance} onToggleAppearance={onToggleAppearance} />
    </ReleaseNotesProvider>
  );
}

function ShellContent({
  appearance,
  onToggleAppearance,
}: {
  appearance: Appearance;
  onToggleAppearance: () => void;
}) {
  const { staff, status, signOut, error } = useStaffSession();
  useOfflineNotifications({ offline: status === "offline" });
  const training = useEmployeeTraining();
  const [signingOut, setSigningOut] = useState(false);
  const [logoutFailed, setLogoutFailed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const location = useLocation();
  const [cataloguesOpen, setCataloguesOpen] = useState(
    location.pathname.startsWith("/catalogues/"),
  );
  useEffect(() => {
    if (location.pathname.startsWith("/catalogues/")) setCataloguesOpen(true);
  }, [location.pathname]);
  const navigation = (collapsed: boolean) => (
    <>
      <NavLink
        to="/workspace"
        title={collapsed ? "Главная" : undefined}
        aria-label="Главная"
        onClick={() => setMenuOpen(false)}
      >
        <Icon name="home" /> <span className={styles.navigationLabel}>Главная</span>
      </NavLink>
      {staff?.permissions.some((grant) => grant.permission === "clientsRead" && grant.allowed) && (
        <NavLink
          to="/clients"
          title={collapsed ? "Клиенты" : undefined}
          aria-label="Клиенты"
          onClick={() => setMenuOpen(false)}
        >
          <Icon name="users" /> <span className={styles.navigationLabel}>Клиенты</span>
        </NavLink>
      )}
      {staff?.permissions.some(
        (grant) =>
          grant.permission === "financeRead" &&
          grant.allowed &&
          grant.dataScope === "available" &&
          grant.timeScope === "any",
      ) && (
        <NavLink
          to="/payments"
          title={collapsed ? "Платежи" : undefined}
          aria-label="Платежи"
          onClick={() => setMenuOpen(false)}
        >
          <Icon name="history" /> <span className={styles.navigationLabel}>Платежи</span>
        </NavLink>
      )}
      {staff?.role === "superuser" && (
        <Collapsible.Root
          open={cataloguesOpen}
          onOpenChange={(open) => setCataloguesOpen(collapsed || open)}
        >
          <Collapsible.Trigger
            className={styles.catalogueTrigger}
            aria-label="Справочники"
            title={collapsed ? "Справочники" : undefined}
            onClick={() => {
              if (collapsed) setSidebarCollapsed(false);
            }}
          >
            <Icon name="database" />
            <span className={styles.navigationLabel}>Справочники</span>
            <span className={styles.catalogueChevron}>
              <Icon name="chevronDown" size={16} />
            </span>
          </Collapsible.Trigger>
          <Collapsible.Panel className={styles.catalogueLinks}>
            <NavLink
              to="/catalogues/client-sources"
              title={collapsed ? "Источники клиентов" : undefined}
              aria-label="Источники клиентов"
              onClick={() => setMenuOpen(false)}
            >
              <Icon name="clientSources" />{" "}
              <span className={styles.navigationLabel}>Источники</span>
            </NavLink>
            <NavLink
              to="/catalogues/contact-kinds"
              title={collapsed ? "Виды контактов" : undefined}
              aria-label="Виды контактов"
              onClick={() => setMenuOpen(false)}
            >
              <Icon name="contactKinds" />{" "}
              <span className={styles.navigationLabel}>Виды контактов</span>
            </NavLink>
            <NavLink
              to="/catalogues/expense-categories"
              title={collapsed ? "Категории расходов" : undefined}
              aria-label="Категории расходов"
              onClick={() => setMenuOpen(false)}
            >
              <Icon name="expenseCategories" />{" "}
              <span className={styles.navigationLabel}>Категории расходов</span>
            </NavLink>
            <NavLink
              to="/catalogues/services"
              title={collapsed ? "Услуги" : undefined}
              aria-label="Услуги"
              onClick={() => setMenuOpen(false)}
            >
              <Icon name="services" /> <span className={styles.navigationLabel}>Услуги</span>
            </NavLink>
            <NavLink
              to="/catalogues/users"
              title={collapsed ? "Пользователи" : undefined}
              aria-label="Пользователи"
              onClick={() => setMenuOpen(false)}
            >
              <Icon name="staff" /> <span className={styles.navigationLabel}>Пользователи</span>
            </NavLink>
          </Collapsible.Panel>
        </Collapsible.Root>
      )}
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
        <NavLink to="/workspace" className={styles.brandLink ?? ""}>
          <Brand compact={sidebarCollapsed} />
        </NavLink>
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
          <PaperButton
            className={styles.desktopMenuToggle}
            title={sidebarCollapsed ? "Развернуть меню" : undefined}
            aria-label={sidebarCollapsed ? "Развернуть меню" : "Свернуть меню"}
            aria-expanded={!sidebarCollapsed}
            aria-controls="desktop-app-navigation"
            icon={<Icon name={sidebarCollapsed ? "next" : "previous"} />}
            onClick={() => setSidebarCollapsed((collapsed) => !collapsed)}
          />
          <div className={styles.mobileBrand}>
            <PaperButton
              className={styles.mobileMenuTrigger}
              aria-label="Открыть меню"
              aria-expanded={menuOpen}
              aria-controls="mobile-app-navigation"
              icon={<Icon name="menu" />}
              onClick={() => setMenuOpen(true)}
            />
            <Brand />
          </div>
          <div className={styles.headerActions}>
            <Menu.Root>
              <Menu.Trigger
                type="button"
                disabled={signingOut}
                aria-busy={signingOut || undefined}
                aria-label={`Меню пользователя ${staff?.firstName?.trim() || staff?.login || ""}`}
                className={styles.accountMenuTrigger}
              >
                <span className={styles.accountGreeting}>
                  Привет, {staff?.firstName?.trim() || staff?.login}
                </span>
                {signingOut ? <LoadingIndicator size="small" /> : null}
                <Icon name="chevronDown" size={16} />
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Positioner
                  className={styles.menuPositioner}
                  side="bottom"
                  align="end"
                  sideOffset={6}
                >
                  <Menu.Popup className={styles.accountMenu} data-popup-scroll-boundary>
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

        <main id="main-content" className={styles.workspaceContent}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}
