import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "./AppShell";

const profile = vi.hoisted(() => ({ firstName: null as string | null }));

vi.mock("@/entities/session", () => ({
  useStaffSession: () => ({
    staff: {
      staffId: "staff-1",
      login: "anna",
      firstName: profile.firstName,
      role: "employee",
      permissions: [],
    },
    signOut: vi.fn(),
    error: null,
  }),
}));
vi.mock("@/features/employee-training", () => ({
  useEmployeeTraining: () => ({ ready: true, active: false, openGuide: vi.fn() }),
}));
vi.mock("@/features/staff-notifications", () => ({
  StaffNotificationInbox: () => null,
  useStaffNotifications: () => ({
    notifications: [],
    pendingReadIds: new Set<string>(),
    unreadCount: 0,
    loading: false,
    markingId: null,
    error: null,
    receivedAt: null,
    offline: false,
    canQueueReads: false,
    refresh: vi.fn(),
    markRead: vi.fn(),
  }),
}));
vi.mock("@/features/view-release-notes", () => ({
  ReleaseNotesProvider: ({ children }: { children: ReactNode }) => children,
  ReleaseVersion: () => <span>Версия приложения</span>,
}));
vi.mock("@/shared/ui/notifications", () => ({
  useErrorNotification: () => undefined,
  useOfflineNotifications: () => undefined,
}));

describe("app shell account menu", () => {
  afterEach(() => {
    cleanup();
    profile.firstName = null;
  });

  it("greets the user by first name and falls back to login when it is blank", () => {
    profile.firstName = "Анна";
    const view = render(
      <MemoryRouter>
        <AppShell appearance="light" onToggleAppearance={vi.fn()} />
      </MemoryRouter>,
    );

    expect(screen.getByText("Привет, Анна")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Меню пользователя Анна" })).toBeTruthy();

    profile.firstName = " ";
    view.rerender(
      <MemoryRouter>
        <AppShell appearance="light" onToggleAppearance={vi.fn()} />
      </MemoryRouter>,
    );

    expect(screen.getByText("Привет, anna")).toBeTruthy();
  });

  it("does not expose a local storage settings action", () => {
    render(
      <MemoryRouter>
        <AppShell appearance="light" onToggleAppearance={vi.fn()} />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Меню пользователя anna" }));

    expect(screen.queryByRole("menuitem", { name: "Локальные данные" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Обучение" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Гайд по приложению" })).toBeDefined();
  });

  it("keeps working schedules out of the main navigation", () => {
    render(
      <MemoryRouter>
        <AppShell appearance="light" onToggleAppearance={vi.fn()} />
      </MemoryRouter>,
    );

    expect(screen.queryByRole("link", { name: "Графики сотрудников" })).toBeNull();
  });
});
