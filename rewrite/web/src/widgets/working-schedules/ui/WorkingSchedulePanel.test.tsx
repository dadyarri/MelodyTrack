import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getOverview: vi.fn(),
  direct: vi.fn(),
  send: (action: (api: unknown, signal: AbortSignal) => unknown, signal: AbortSignal) =>
    action({}, signal),
}));

vi.mock("@/entities/session", () => ({
  useStaffSession: () => ({
    staff: { staffId: "super-1", role: "superuser", permissions: [] },
    status: "authenticated",
    request: mocks.send,
    mutate: mocks.send,
  }),
}));
vi.mock("@/entities/working-schedules", () => ({
  getWorkingSchedulesOverview: mocks.getOverview,
  createWorkingScheduleRequest: vi.fn(),
  editWorkingScheduleRequest: vi.fn(),
  approveWorkingScheduleRequest: vi.fn(),
  rejectWorkingScheduleRequest: vi.fn(),
  setWorkingScheduleDirectly: mocks.direct,
  withdrawWorkingScheduleRequest: vi.fn(),
}));
vi.mock("@/features/employee-training", () => ({
  useEmployeeTraining: () => ({ openWorkingScheduleGuide: vi.fn() }),
}));
vi.mock("@/shared/api", () => ({
  isAbortError: () => false,
  subscribeDataChanges: () => () => undefined,
  toApiError: () => ({ message: "Ошибка" }),
}));

import { WorkingSchedulePanel } from "./WorkingSchedulePanel";

const schedule = {
  days: Array.from({ length: 7 }, (_, weekday) => ({
    weekday,
    dayOff: weekday === 6,
    windows: weekday === 6 ? [] : [{ startsAt: "09:00", endsAt: "17:00" }],
  })),
  exceptions: [],
  breaks: [],
};

describe("working schedule panel", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("keeps approval and direct application blocked while the checker is unavailable", async () => {
    mocks.getOverview.mockResolvedValue({
      ownStaffId: "super-1",
      ownNeedsInitialSetup: false,
      canPrepare: true,
      canManage: true,
      availabilityCheckAvailable: false,
      employees: [
        { staffId: "staff-1", name: "Сотрудник", revision: 2, needsInitialSetup: false, schedule },
      ],
      requests: [
        {
          id: "request-1",
          authorId: "staff-1",
          authorName: "Сотрудник",
          state: "pending",
          comment: "Прошу согласовать",
          decisionComment: null,
          revision: 1,
          schedule,
        },
      ],
    });

    render(
      <MemoryRouter>
        <WorkingSchedulePanel staffId="staff-1" />
      </MemoryRouter>,
    );

    expect((await screen.findByRole("button", { name: "Одобрить" })).hasAttribute("disabled")).toBe(
      true,
    );
    const directButton = screen.getByRole("button", { name: "Изменить график" });
    expect(directButton.hasAttribute("disabled")).toBe(false);
    fireEvent.click(directButton);
    expect(await screen.findByRole("heading", { name: "График: Сотрудник" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Сохранить график" }).hasAttribute("disabled")).toBe(
      true,
    );
    expect(mocks.direct).not.toHaveBeenCalled();
  });

  it("opens one initial setup for a superuser with no saved schedule", async () => {
    mocks.getOverview.mockResolvedValue({
      ownStaffId: "super-setup",
      ownNeedsInitialSetup: true,
      canPrepare: false,
      canManage: true,
      availabilityCheckAvailable: false,
      employees: [
        {
          staffId: "super-setup",
          name: "Суперпользователь",
          revision: 0,
          needsInitialSetup: true,
          schedule: null,
        },
      ],
      requests: [],
    });

    render(
      <MemoryRouter>
        <WorkingSchedulePanel />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("heading", { name: "График: Суперпользователь" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Сохранить график" }).hasAttribute("disabled")).toBe(
      true,
    );
    expect(mocks.direct).not.toHaveBeenCalled();
  });

  it("offers the initial setup to regular staff as a commented request", async () => {
    mocks.getOverview.mockResolvedValue({
      ownStaffId: "staff-initial",
      ownNeedsInitialSetup: true,
      canPrepare: true,
      canManage: false,
      availabilityCheckAvailable: false,
      employees: [
        {
          staffId: "staff-initial",
          name: "Сотрудник",
          revision: 0,
          needsInitialSetup: true,
          schedule: null,
        },
      ],
      requests: [],
    });

    render(
      <MemoryRouter>
        <WorkingSchedulePanel />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("heading", { name: "Настроить график" })).toBeTruthy();
    expect(screen.getByText("Комментарий *")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Отправить заявку" })).toBeTruthy();
  });

  it("does not reopen first setup when an initial request is pending", async () => {
    mocks.getOverview.mockResolvedValue({
      ownStaffId: "staff-pending",
      ownNeedsInitialSetup: false,
      canPrepare: true,
      canManage: false,
      availabilityCheckAvailable: false,
      employees: [
        {
          staffId: "staff-pending",
          name: "Сотрудник",
          revision: 0,
          needsInitialSetup: false,
          schedule: null,
        },
      ],
      requests: [
        {
          id: "request-pending",
          authorId: "staff-pending",
          authorName: "Сотрудник",
          state: "pending",
          comment: "Первичная настройка",
          decisionComment: null,
          revision: 1,
          schedule,
        },
      ],
    });

    render(
      <MemoryRouter>
        <WorkingSchedulePanel />
      </MemoryRouter>,
    );

    expect(
      await screen.findByText("Ваша заявка ожидает решения. Её можно изменить или отозвать ниже."),
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Настроить график" })).toBeNull();
  });

  it("shows only the selected employee schedule and requests", async () => {
    mocks.getOverview.mockResolvedValue({
      ownStaffId: "super-1",
      ownNeedsInitialSetup: false,
      canPrepare: true,
      canManage: true,
      availabilityCheckAvailable: false,
      employees: [
        { staffId: "staff-other", name: "Анна", revision: 2, needsInitialSetup: false, schedule },
        { staffId: "staff-target", name: "Ирина", revision: 3, needsInitialSetup: false, schedule },
      ],
      requests: [
        {
          id: "other",
          authorId: "staff-other",
          authorName: "Анна",
          state: "pending",
          comment: "Чужая заявка",
          decisionComment: null,
          revision: 1,
          schedule,
        },
        {
          id: "target",
          authorId: "staff-target",
          authorName: "Ирина",
          state: "pending",
          comment: "Выбранная заявка",
          decisionComment: null,
          revision: 1,
          schedule,
        },
      ],
    });

    render(
      <MemoryRouter>
        <WorkingSchedulePanel staffId="staff-target" />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Выбранная заявка")).toBeTruthy();
    expect(screen.queryByText("Чужая заявка")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Сотрудники" })).toBeNull();
  });
});
