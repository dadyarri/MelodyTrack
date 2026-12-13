import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/shared/api";
import { CalendarOfflineProvider } from "./CalendarOfflineProvider";
import { useCalendarOffline } from "./calendarOfflineContext";

const mocks = vi.hoisted(() => ({
  accountStorage: null as null | { staffId: string; status: "checking" | "blocked" | "unlocked" },
  session: {
    staff: null as null | {
      staffId: string;
      role: string;
      permissions: { permission: string; allowed: boolean; dataScope: string; timeScope: string }[];
    },
    status: "offline" as "offline" | "authenticated" | "anonymous",
    request: vi.fn(),
    mutate: vi.fn(),
  },
  stores: new Map<string, Map<string, unknown>>(),
  createAppointment: vi.fn(),
  saveAppointmentResults: vi.fn(),
  getCalendar: vi.fn(),
  getCalendarOptions: vi.fn(),
  failQueueWrites: false,
  removeVault: vi.fn(),
  holdVaultOpen: false,
  vaultOpenStarted: vi.fn(),
  releaseVaultOpen: null as null | (() => void),
  vaultOpenGate: null as null | Promise<void>,
}));

vi.mock("@/entities/session", () => ({ useStaffSession: () => mocks.session }));
vi.mock("@/entities/offline-storage", () => ({ useOfflineStorage: () => mocks.accountStorage }));
vi.mock("@/entities/calendar", () => ({
  createAppointment: mocks.createAppointment,
  saveAppointmentResults: mocks.saveAppointmentResults,
  getCalendar: mocks.getCalendar,
  getCalendarOptions: mocks.getCalendarOptions,
  readCalendarSnapshot: vi.fn((value: unknown) => value),
  readCalendarOptions: vi.fn((value: unknown) => value),
}));
vi.mock("@/shared/offline", () => {
  const storeFor = (staffId: string) => {
    let records = mocks.stores.get(staffId);
    if (!records) {
      records = new Map();
      mocks.stores.set(staffId, records);
    }
    return {
      get: async (id: string) => {
        const value = records?.get(id);
        return value === undefined ? undefined : { id, value: structuredClone(value) };
      },
      put: async (record: { id: string; value: unknown }) => {
        if (record.id === "queue" && mocks.failQueueWrites)
          throw new Error("IndexedDB write failed");
        records?.set(record.id, structuredClone(record.value));
      },
      delete: async (id: string) => {
        records?.delete(id);
      },
      prune: async () => 0,
      lock: vi.fn(),
    };
  };
  class OfflineVaultAlreadyExistsError extends Error {}
  return {
    createOfflineVault: vi.fn(async ({ staffId }: { staffId: string }) => storeFor(staffId)),
    unlockOfflineVault: vi.fn(async ({ staffId }: { staffId: string }) => storeFor(staffId)),
    hasOfflineVault: vi.fn(async (staffId: string) => {
      if (mocks.holdVaultOpen) {
        mocks.vaultOpenStarted(staffId);
        await mocks.vaultOpenGate;
      }
      return mocks.stores.has(staffId);
    }),
    deleteOfflineVault: vi.fn(async (staffId: string) => {
      mocks.removeVault(staffId);
      mocks.stores.delete(staffId);
    }),
    OfflineVaultAlreadyExistsError,
  };
});

const command = {
  commandId: "019a0000-0000-7000-8000-000000000001",
  clientIds: ["10000000-0000-4000-8000-000000000001", "10000000-0000-4000-8000-000000000002"],
  serviceId: "20000000-0000-4000-8000-000000000001",
  staffId: "30000000-0000-4000-8000-000000000001",
  roomId: null,
  startsAt: "2026-12-15T09:00:00.000Z",
};
const readGrant = { permission: "scheduleRead", allowed: true, dataScope: "own", timeScope: "any" };
const planGrant = { permission: "schedulePlan", allowed: true, dataScope: "own", timeScope: "any" };
const locksDescriptor = Object.getOwnPropertyDescriptor(navigator, "locks");
const onlineDescriptor = Object.getOwnPropertyDescriptor(navigator, "onLine");
const wrapper = ({ children }: { children: ReactNode }) => (
  <CalendarOfflineProvider>{children}</CalendarOfflineProvider>
);

function setOnline(online: boolean) {
  Object.defineProperty(navigator, "onLine", { configurable: true, value: online });
}

function setSession(staffId = "staff-a", permissions = [readGrant, planGrant]) {
  mocks.session.staff = { staffId, role: "teacher", permissions };
}

describe("Calendar offline command queue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.session.request.mockReset();
    mocks.session.mutate.mockReset();
    mocks.createAppointment.mockReset();
    mocks.saveAppointmentResults.mockReset();
    mocks.getCalendar.mockReset();
    mocks.getCalendarOptions.mockReset();
    mocks.accountStorage = null;
    localStorage.removeItem("melodytrack.offline.blocked:staff-a");
    mocks.failQueueWrites = false;
    mocks.holdVaultOpen = false;
    mocks.vaultOpenStarted.mockReset();
    mocks.releaseVaultOpen = null;
    mocks.vaultOpenGate = null;
    mocks.stores.clear();
    mocks.session.status = "offline";
    setSession();
    setOnline(false);
    let lock = Promise.resolve<unknown>(undefined);
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: (_name: string, work: () => Promise<unknown>) => {
          const task = lock.catch(() => undefined).then(work);
          lock = task;
          return task;
        },
      },
    });
    mocks.session.request.mockRejectedValue(new ApiError("offline", 0));
    mocks.session.mutate.mockImplementation(
      (send: (api: unknown, signal: AbortSignal) => Promise<unknown>, signal: AbortSignal) =>
        send({}, signal),
    );
    mocks.createAppointment.mockResolvedValue(undefined);
    mocks.saveAppointmentResults.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    localStorage.removeItem("melodytrack.offline.blocked:staff-a");
    if (locksDescriptor) Object.defineProperty(navigator, "locks", locksDescriptor);
    else Reflect.deleteProperty(navigator, "locks");
    if (onlineDescriptor) Object.defineProperty(navigator, "onLine", onlineDescriptor);
    else Reflect.deleteProperty(navigator, "onLine");
  });

  it("keeps a two-client appointment durable across a provider restart while offline", async () => {
    const first = renderHook(useCalendarOffline, { wrapper });
    await waitFor(() => expect(first.result.current.ready).toBe(true));

    await act(async () => {
      await expect(first.result.current.create(command)).resolves.toEqual({ queued: true });
    });
    expect(mocks.stores.get("staff-a")?.get("queue")).toMatchObject({
      schemaVersion: 1,
      owner: "staff-a",
      commands: [{ command, state: "pending", attempted: false }],
    });
    first.unmount();

    const second = renderHook(useCalendarOffline, { wrapper });
    await waitFor(() => expect(second.result.current.ready).toBe(true));

    expect(second.result.current.pending).toMatchObject([
      { command, state: "pending", attempted: false },
    ]);
    expect(mocks.session.mutate).not.toHaveBeenCalled();
  });

  it("does not expose one staff member's pending command after switching accounts", async () => {
    const hook = renderHook(useCalendarOffline, { wrapper });
    await waitFor(() => expect(hook.result.current.ready).toBe(true));
    await act(async () => {
      await hook.result.current.create(command);
    });

    setSession("staff-b");
    hook.rerender();
    await waitFor(() => expect(hook.result.current.ready).toBe(true));

    expect(hook.result.current.pending).toEqual([]);
    expect(mocks.stores.get("staff-b")?.get("queue")).toMatchObject({
      owner: "staff-b",
      commands: [],
    });
  });

  it("saves results online without adding them to the offline queue", async () => {
    const hook = renderHook(useCalendarOffline, { wrapper });
    await waitFor(() => expect(hook.result.current.ready).toBe(true));
    setSession("staff-a", [
      readGrant,
      planGrant,
      { permission: "appointmentResults", allowed: true, dataScope: "own", timeScope: "any" },
    ]);
    mocks.session.status = "authenticated";
    setOnline(true);
    hook.rerender();

    const resultCommand = {
      commandId: "019a0000-0000-7000-8000-000000000002",
      participants: [
        {
          clientId: "10000000-0000-4000-8000-000000000001",
          expectedStatus: "scheduled" as const,
          status: "completed" as const,
        },
      ],
    };
    const appointmentId = "40000000-0000-4000-8000-000000000001";
    await act(async () => {
      await hook.result.current.saveResults(appointmentId, resultCommand);
    });

    expect(mocks.saveAppointmentResults).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      appointmentId,
      resultCommand,
    );
    expect(hook.result.current.pendingResults).toEqual({});
    expect(mocks.stores.get("staff-a")?.get("queue")).toMatchObject({
      commands: [],
      accepted: [],
    });
  });

  it("keeps the calendar visible when refreshed permissions have the same values", async () => {
    setSession("staff-a", [
      readGrant,
      planGrant,
      { permission: "appointmentResults", allowed: true, dataScope: "own", timeScope: "any" },
    ]);
    mocks.session.request.mockImplementation(
      (load: (api: unknown, signal: AbortSignal) => Promise<unknown>, signal: AbortSignal) =>
        load({}, signal),
    );
    mocks.getCalendar.mockResolvedValue({
      appointments: [],
      clientVacations: [],
      firstHour: 9,
      lastHour: 23,
      hasAggregateRange: true,
    });
    const states: { ready: boolean; hasCalendar: boolean }[] = [];
    const hook = renderHook(
      () => {
        const calendar = useCalendarOffline();
        states.push({ ready: calendar.ready, hasCalendar: calendar.calendar !== null });
        return calendar;
      },
      { wrapper },
    );
    await waitFor(() => expect(hook.result.current.ready).toBe(true));
    await act(async () => {
      await hook.result.current.refresh({
        startsAt: "2026-12-15T00:00:00.000Z",
        endsAt: "2026-12-16T00:00:00.000Z",
      });
    });
    states.length = 0;

    setSession(
      "staff-a",
      (mocks.session.staff?.permissions ?? []).map((permission) => ({ ...permission })),
    );
    await act(async () => {
      hook.rerender();
    });

    expect(states.length).toBeGreaterThan(0);
    expect(states.every((state) => state.ready && state.hasCalendar)).toBe(true);
    expect(hook.result.current.calendarRange).toEqual({ firstHour: 9, lastHour: 23 });
  });

  it("keeps an unknown result request in memory and retries its exact payload", async () => {
    const hook = renderHook(useCalendarOffline, { wrapper });
    await waitFor(() => expect(hook.result.current.ready).toBe(true));
    setSession("staff-a", [
      readGrant,
      planGrant,
      { permission: "appointmentResults", allowed: true, dataScope: "own", timeScope: "any" },
    ]);
    mocks.session.status = "authenticated";
    setOnline(true);
    hook.rerender();

    const appointmentId = "40000000-0000-4000-8000-000000000001";
    const resultCommand = {
      commandId: "019a0000-0000-7000-8000-000000000003",
      participants: [
        {
          clientId: "10000000-0000-4000-8000-000000000001",
          expectedStatus: "scheduled" as const,
          status: "completed" as const,
        },
      ],
    };
    mocks.saveAppointmentResults
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce(undefined);

    await act(async () => {
      await expect(hook.result.current.saveResults(appointmentId, resultCommand)).rejects.toThrow();
    });
    expect(hook.result.current.pendingResults[appointmentId]).toEqual(resultCommand);
    await act(async () => {
      await hook.result.current.saveResults(appointmentId, resultCommand);
    });

    expect(mocks.saveAppointmentResults).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.anything(),
      appointmentId,
      resultCommand,
    );
    expect(hook.result.current.pendingResults).toEqual({});
    expect(mocks.stores.get("staff-a")?.get("queue")).toMatchObject({
      commands: [],
      accepted: [],
    });
  });

  it("preserves saved queue and draft when schedule access is broadened", async () => {
    const hook = renderHook(useCalendarOffline, { wrapper });
    await waitFor(() => expect(hook.result.current.ready).toBe(true));
    const { commandId: _, ...draft } = command;
    await act(async () => {
      await hook.result.current.create(command);
      await hook.result.current.saveDraft(draft);
    });

    setSession("staff-a", [{ ...readGrant, dataScope: "available" }, planGrant]);
    hook.rerender();
    await waitFor(() => expect(hook.result.current.ready).toBe(true));

    expect(mocks.removeVault).toHaveBeenCalledWith("staff-a");
    expect(hook.result.current.pending).toMatchObject([{ command, attempted: false }]);
    await expect(hook.result.current.readDraft()).resolves.toEqual(draft);
    expect(mocks.stores.get("staff-a")?.get("queue")).toMatchObject({ commands: [{ command }] });
  });

  it("does not claim an appointment was queued when durable storage rejects the write", async () => {
    const hook = renderHook(useCalendarOffline, { wrapper });
    await waitFor(() => expect(hook.result.current.ready).toBe(true));
    mocks.failQueueWrites = true;

    await act(async () => {
      await expect(hook.result.current.create(command)).rejects.toThrow("IndexedDB write failed");
    });

    expect(hook.result.current.pending).toEqual([]);
    expect(mocks.stores.get("staff-a")?.get("queue")).toMatchObject({ commands: [] });
  });

  it("opens the teacher's calendar cache after login completes even when the client vault is revoked", async () => {
    setSession("staff-a", [readGrant]);
    mocks.session.status = "authenticated";
    setOnline(true);
    localStorage.setItem("melodytrack.offline.blocked:staff-a", "1");
    mocks.accountStorage = { staffId: "staff-a", status: "checking" };
    const hook = renderHook(useCalendarOffline, { wrapper });

    expect(hook.result.current.ready).toBe(false);
    expect(hook.result.current.cacheWarning).toBeNull();
    expect(mocks.stores.size).toBe(0);

    // Successful credential login clears the logout marker; client access then
    // revokes its own vault without revoking scheduleRead.
    localStorage.removeItem("melodytrack.offline.blocked:staff-a");
    mocks.accountStorage = { staffId: "staff-a", status: "blocked" };
    hook.rerender();
    await waitFor(() => expect(hook.result.current.ready).toBe(true));
    const query = { startsAt: "2026-12-15T00:00:00.000Z", endsAt: "2026-12-16T00:00:00.000Z" };
    mocks.getCalendar.mockResolvedValue({
      appointments: [],
      clientVacations: [],
      firstHour: 9,
      lastHour: 23,
      hasAggregateRange: true,
    });
    mocks.session.request.mockImplementation(
      (load: (api: unknown, signal: AbortSignal) => Promise<unknown>, signal: AbortSignal) =>
        load({}, signal),
    );

    await act(async () => {
      await hook.result.current.refresh(query);
    });
    expect(hook.result.current.cacheWarning).toBeNull();
    expect(hook.result.current.offline).toBe(false);

    mocks.session.request.mockRejectedValue(new ApiError("offline", 0));
    await act(async () => {
      await hook.result.current.refresh(query);
    });
    expect(hook.result.current.calendar).toEqual([]);
    expect(hook.result.current.calendarRange).toEqual({ firstHour: 9, lastHour: 23 });
    expect(hook.result.current.offline).toBe(true);
    expect(hook.result.current.error).toBeNull();
  });

  it("loads a teacher's calendar and options from the server while local data is blocked", async () => {
    setSession("staff-a", [readGrant]);
    mocks.session.status = "authenticated";
    setOnline(true);
    localStorage.setItem("melodytrack.offline.blocked:staff-a", "1");
    const options = { filterStaff: [], clients: [], services: [], staff: [], rooms: [] };
    mocks.getCalendarOptions.mockResolvedValue(options);
    mocks.getCalendar.mockResolvedValue({
      appointments: [],
      clientVacations: [],
      firstHour: 9,
      lastHour: 23,
    });
    mocks.session.request.mockImplementation(
      (load: (api: unknown, signal: AbortSignal) => Promise<unknown>, signal: AbortSignal) =>
        load({}, signal),
    );
    const hook = renderHook(useCalendarOffline, { wrapper });

    await act(async () => {
      await hook.result.current.loadOptions();
      await hook.result.current.refresh({
        startsAt: "2026-12-15T00:00:00.000Z",
        endsAt: "2026-12-16T00:00:00.000Z",
      });
    });

    expect(hook.result.current.options).toEqual(options);
    expect(hook.result.current.calendar).toEqual([]);
    expect(hook.result.current.calendarRange).toEqual({ firstHour: 9, lastHour: 23 });
    expect(hook.result.current.loading).toBe(false);
    expect(hook.result.current.error).toBeNull();
    expect(hook.result.current.ready).toBe(false);
    expect(hook.result.current.cacheWarning).toBeNull();
    expect(mocks.stores.size).toBe(0);
    expect(localStorage.getItem("melodytrack.offline.blocked:staff-a")).toBe("1");

    mocks.session.request.mockRejectedValue(new ApiError("Нет подключения", 0));
    await act(async () => {
      await hook.result.current.refresh({
        startsAt: "2026-12-15T00:00:00.000Z",
        endsAt: "2026-12-16T00:00:00.000Z",
      });
    });
    expect(hook.result.current.calendar).toEqual([]);
    expect(hook.result.current.loading).toBe(false);
    expect(hook.result.current.error).toBe("Нет подключения");
  });

  it("stores the appointments and selected-client vacations from one calendar snapshot", async () => {
    const appointments = [
      {
        id: "40000000-0000-4000-8000-000000000001",
        startsAt: "2026-12-15T09:00:00.000Z",
        endsAt: "2026-12-15T10:00:00.000Z",
        staffId: command.staffId,
        staffName: "Teacher",
        serviceId: command.serviceId,
        serviceName: "Lesson",
        roomId: null,
        roomName: null,
        participants: [],
      },
    ];
    const clientVacations = [
      {
        id: "50000000-0000-4000-8000-000000000001",
        startsAt: "2026-12-14T21:00:00.000Z",
        endsAt: "2026-12-17T21:00:00.000Z",
      },
    ];
    mocks.session.request.mockImplementation(
      (load: (api: unknown, signal: AbortSignal) => Promise<unknown>, signal: AbortSignal) =>
        load({}, signal),
    );
    mocks.getCalendar.mockResolvedValue({
      appointments,
      clientVacations,
      firstHour: 9,
      lastHour: 23,
      hasAggregateRange: true,
    });
    const hook = renderHook(useCalendarOffline, { wrapper });
    await waitFor(() => expect(hook.result.current.ready).toBe(true));

    await act(async () => {
      await hook.result.current.refresh({
        startsAt: "2026-12-15T00:00:00.000Z",
        endsAt: "2026-12-16T00:00:00.000Z",
        clientId: "10000000-0000-4000-8000-000000000001",
      });
    });

    expect(hook.result.current.calendar).toEqual(appointments);
    expect(hook.result.current.clientVacations).toEqual(clientVacations);
    expect(hook.result.current.calendarRange).toEqual({ firstHour: 9, lastHour: 23 });
  });

  it("refuses new commands after schedule planning permission is revoked", async () => {
    const hook = renderHook(useCalendarOffline, { wrapper });
    await waitFor(() => expect(hook.result.current.ready).toBe(true));
    setSession("staff-a", [readGrant, { ...planGrant, allowed: false }]);
    hook.rerender();
    await waitFor(() => expect(hook.result.current.ready).toBe(true));

    await act(async () => {
      await expect(hook.result.current.create(command)).rejects.toThrow();
    });
    expect(mocks.stores.get("staff-a")?.get("queue")).toMatchObject({
      owner: "staff-a",
      commands: [],
    });
  });

  it("purges and hides calendar data after schedule read permission is revoked", async () => {
    const hook = renderHook(useCalendarOffline, { wrapper });
    await waitFor(() => expect(hook.result.current.ready).toBe(true));
    await act(async () => {
      await hook.result.current.create(command);
    });
    setSession("staff-a", [{ ...readGrant, allowed: false }, planGrant]);
    hook.rerender();

    await waitFor(() => expect(mocks.removeVault).toHaveBeenCalledWith("staff-a"));
    expect(hook.result.current.ready).toBe(false);
    expect(hook.result.current.pending).toEqual([]);
  });

  it("keeps an uncertain command immutable and retries it with the same id and payload", async () => {
    setOnline(true);
    mocks.session.status = "authenticated";
    mocks.session.mutate
      .mockImplementationOnce(
        async (
          send: (api: unknown, signal: AbortSignal) => Promise<unknown>,
          signal: AbortSignal,
        ) => {
          await send({}, signal);
          throw new ApiError("connection lost after sending", 0);
        },
      )
      .mockImplementationOnce(
        (send: (api: unknown, signal: AbortSignal) => Promise<unknown>, signal: AbortSignal) =>
          send({}, signal),
      );
    const hook = renderHook(useCalendarOffline, { wrapper });
    await waitFor(() => expect(hook.result.current.ready).toBe(true));

    await act(async () => {
      await expect(hook.result.current.create(command)).rejects.toThrow(
        "connection lost after sending",
      );
    });
    expect(hook.result.current.pending).toEqual([]);
    expect(hook.result.current.unknownCommand).toEqual(command);
    await act(async () => {
      await expect(
        hook.result.current.create({ ...command, startsAt: "2026-12-15T10:00:00.000Z" }),
      ).rejects.toThrow("Сначала повторите исходную команду");
    });

    await act(async () => {
      await expect(hook.result.current.create(command)).resolves.toEqual({ queued: false });
    });
    await waitFor(() => expect(mocks.session.mutate).toHaveBeenCalledTimes(2));
    expect(mocks.createAppointment.mock.calls.map((call) => call[2])).toEqual([command, command]);
    await waitFor(() => expect(hook.result.current.pending).toEqual([]));
    expect(hook.result.current.unknownCommand).toBeNull();
    expect(mocks.stores.get("staff-a")?.get("queue")).toMatchObject({ commands: [] });
  });

  it.each([409, 500])(
    "reports an online HTTP %i failure without enqueuing the appointment",
    async (status) => {
      setOnline(true);
      mocks.session.status = "authenticated";
      const failure = new ApiError("Сохранение отклонено сервером.", status);
      mocks.session.mutate.mockRejectedValue(failure);
      const hook = renderHook(useCalendarOffline, { wrapper });
      await waitFor(() => expect(hook.result.current.ready).toBe(true));

      await act(async () => {
        await expect(hook.result.current.create(command)).rejects.toThrow(failure.message);
      });

      expect(hook.result.current.pending).toEqual([]);
      expect(mocks.stores.get("staff-a")?.get("queue")).toMatchObject({ commands: [] });
      expect(hook.result.current.unknownCommand).toEqual(status === 500 ? command : null);
      expect(hook.result.current.saving).toBe(false);
      expect(mocks.session.mutate).toHaveBeenCalledTimes(1);
    },
  );

  it("shows a retry failure and stops automatically resending the queued command", async () => {
    mocks.session.request.mockImplementation(
      (load: (api: unknown, signal: AbortSignal) => Promise<unknown>, signal: AbortSignal) =>
        load({}, signal),
    );
    mocks.getCalendar.mockResolvedValue({
      appointments: [],
      clientVacations: [],
      firstHour: 9,
      lastHour: 23,
      hasAggregateRange: true,
    });
    const hook = renderHook(useCalendarOffline, { wrapper });
    await waitFor(() => expect(hook.result.current.ready).toBe(true));
    await act(async () => {
      await hook.result.current.create(command);
    });
    mocks.session.mutate.mockRejectedValue(
      new ApiError("Сервис недоступен. Повторите позже.", 500),
    );
    setOnline(true);
    mocks.session.status = "authenticated";
    hook.rerender();

    await waitFor(() => expect(hook.result.current.pending[0]?.state).toBe("conflict"));
    expect(hook.result.current.pending[0]?.error).toContain("Сервис недоступен");
    expect(hook.result.current.error).toBeNull();
    expect(hook.result.current.pending[0]).toMatchObject({
      attempted: true,
      error: expect.stringContaining("вручную"),
    });
    const calls = mocks.session.mutate.mock.calls.length;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(mocks.session.mutate).toHaveBeenCalledTimes(calls);

    mocks.session.mutate.mockResolvedValue(undefined);
    await act(async () => {
      await hook.result.current.retry(command.commandId);
    });
    expect(hook.result.current.pending).toEqual([]);
    expect(hook.result.current.error).toBeNull();
  });

  it("keeps a pre-vault unknown response visible across the Moscow day rollover", async () => {
    vi.setSystemTime(new Date("2026-12-10T20:59:00.000Z"));
    setSession("staff-a", [{ ...readGrant, timeScope: "today" }, planGrant]);
    setOnline(true);
    mocks.session.status = "authenticated";
    mocks.holdVaultOpen = true;
    mocks.vaultOpenGate = new Promise<void>((resolve) => {
      mocks.releaseVaultOpen = resolve;
    });
    mocks.session.mutate.mockRejectedValue(new ApiError("connection lost after sending", 0));
    const hook = renderHook(useCalendarOffline, { wrapper });
    await waitFor(() => expect(mocks.vaultOpenStarted).toHaveBeenCalledWith("staff-a"));

    await act(async () => {
      await expect(hook.result.current.create(command)).rejects.toThrow(
        "connection lost after sending",
      );
    });
    expect(hook.result.current.unknownCommand).toEqual(command);

    vi.setSystemTime(new Date("2026-12-10T21:01:00.000Z"));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    const release = mocks.releaseVaultOpen;
    if (!release) throw new Error("Vault open did not reach its release gate.");
    release();

    await waitFor(() => expect(hook.result.current.ready).toBe(true));
    expect(hook.result.current.unknownCommand).toEqual(command);
  });
});
