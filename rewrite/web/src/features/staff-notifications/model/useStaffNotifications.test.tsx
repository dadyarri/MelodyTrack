import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/shared/api";
import type { StaffNotification } from "../ui/StaffNotificationInbox";
import { useStaffNotifications } from "./useStaffNotifications";

const mocks = vi.hoisted(() => ({
  session: {
    staff: { staffId: "staff-one" },
    status: "authenticated",
    request: vi.fn(),
    mutate: vi.fn(),
  },
  getNotifications: vi.fn(),
  markNotificationRead: vi.fn(),
  useStorage: false,
  storage: {
    staffId: "staff-one",
    status: "unlocked",
    get: vi.fn(),
    put: vi.fn(),
    remove: vi.fn(),
  },
}));

vi.mock("@/entities/session", () => ({ useStaffSession: () => mocks.session }));
vi.mock("@/entities/offline-storage", () => ({
  useOfflineStorage: () => (mocks.useStorage ? mocks.storage : null),
}));
vi.mock("../api/staffNotificationsApi", () => ({
  getStaffNotifications: mocks.getNotifications,
  markStaffNotificationRead: mocks.markNotificationRead,
  readStaffNotifications: (value: unknown) => value,
}));

const oldOwnerItem: StaffNotification = {
  id: "20000000-0000-4000-8000-000000000001",
  eventKind: "courseAssigned",
  subjectId: "30000000-0000-4000-8000-000000000001",
  createdAt: "2026-12-05T10:00:00.000Z",
};
const newOwnerItem: StaffNotification = {
  id: "20000000-0000-4000-8000-000000000002",
  eventKind: "homeworkAssigned",
  subjectId: "30000000-0000-4000-8000-000000000002",
  createdAt: "2026-12-05T10:01:00.000Z",
};

describe("useStaffNotifications account isolation", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.session.staff = { staffId: "staff-one" };
    mocks.session.status = "authenticated";
    mocks.useStorage = false;
    mocks.storage.status = "unlocked";
    const records = new Map<string, unknown>();
    mocks.storage.get.mockImplementation(async (key: string) => records.get(key));
    mocks.storage.put.mockImplementation(async (key: string, value: unknown) => {
      records.set(key, value);
    });
    mocks.storage.remove.mockImplementation(async (key: string) => {
      records.delete(key);
    });
    mocks.session.request.mockImplementation(
      (request: (api: unknown, signal: AbortSignal) => unknown, signal: AbortSignal) =>
        request({}, signal),
    );
    mocks.session.mutate.mockImplementation(
      (request: (api: unknown, signal: AbortSignal) => unknown, signal: AbortSignal) =>
        request({}, signal),
    );
    mocks.markNotificationRead.mockResolvedValue(undefined);
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each(["checking", "blocked"])(
    "reads online notifications without a cache error when storage is %s",
    async (status) => {
      mocks.useStorage = true;
      mocks.storage.status = status;
      mocks.getNotifications.mockResolvedValue([newOwnerItem]);

      const { result } = renderHook(() => useStaffNotifications());

      await waitFor(() => expect(result.current.notifications).toEqual([newOwnerItem]));
      expect(result.current.error).toBeNull();
      expect(mocks.storage.put).not.toHaveBeenCalled();
    },
  );

  it("reports a failed notification cache write when storage is unlocked", async () => {
    mocks.useStorage = true;
    mocks.getNotifications.mockResolvedValue([newOwnerItem]);
    mocks.storage.put.mockRejectedValue(new Error("Quota exceeded"));

    const { result } = renderHook(() => useStaffNotifications());

    await waitFor(() => expect(result.current.notifications).toEqual([newOwnerItem]));
    expect(result.current.error).toBe("Не удалось сохранить снимок уведомлений.");
  });

  it("ignores a late inbox response from the previous staff account", async () => {
    let resolveOldOwner!: (value: StaffNotification[]) => void;
    mocks.getNotifications
      .mockImplementationOnce(
        () =>
          new Promise<StaffNotification[]>((resolve) => {
            resolveOldOwner = resolve;
          }),
      )
      .mockResolvedValueOnce([newOwnerItem]);

    const { result, rerender } = renderHook(() => useStaffNotifications());
    await waitFor(() => expect(mocks.getNotifications).toHaveBeenCalledTimes(1));

    mocks.session.mutate.mockImplementation(
      (_, signal: AbortSignal) =>
        new Promise<void>((_, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            {
              once: true,
            },
          );
        }),
    );
    act(() => {
      void result.current.markRead(oldOwnerItem.id);
    });
    await waitFor(() => expect(result.current.markingId).toBe(oldOwnerItem.id));

    mocks.session.staff = { staffId: "staff-two" };
    rerender();
    await waitFor(() => expect(result.current.notifications).toEqual([newOwnerItem]));
    expect(result.current.markingId).toBeNull();

    await act(async () => {
      resolveOldOwner([oldOwnerItem]);
      await Promise.resolve();
    });
    expect(result.current.notifications).toEqual([newOwnerItem]);
  });

  it("sends a read queued while the previous drain waits for its final refresh", async () => {
    mocks.useStorage = true;
    vi.stubGlobal("navigator", {
      onLine: true,
      locks: { request: (_name: string, operation: () => Promise<unknown>) => operation() },
    });
    const firstRead = { ...oldOwnerItem, readAt: oldOwnerItem.createdAt };
    const secondRead = { ...newOwnerItem, readAt: newOwnerItem.createdAt };
    let finishRefresh!: (value: StaffNotification[]) => void;
    mocks.getNotifications
      .mockResolvedValueOnce([oldOwnerItem, newOwnerItem])
      .mockImplementationOnce(
        () =>
          new Promise<StaffNotification[]>((resolve) => {
            finishRefresh = resolve;
          }),
      )
      .mockResolvedValue([firstRead, secondRead]);
    const { result } = renderHook(() => useStaffNotifications());
    await waitFor(() => expect(result.current.notifications).toHaveLength(2));

    await act(async () => {
      await result.current.markRead(oldOwnerItem.id);
    });
    await waitFor(() => expect(mocks.getNotifications).toHaveBeenCalledTimes(2));
    await act(async () => {
      await result.current.markRead(newOwnerItem.id);
    });
    expect(mocks.markNotificationRead).toHaveBeenCalledTimes(1);
    await act(async () => {
      finishRefresh([firstRead, newOwnerItem]);
    });

    await waitFor(() => expect(mocks.markNotificationRead).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.pendingReadIds.size).toBe(0));
    expect(result.current.notifications).toEqual([firstRead, secondRead]);
  });

  it("keeps the cache available and sends reads directly without Web Locks", async () => {
    mocks.useStorage = true;
    vi.stubGlobal("navigator", { onLine: true });
    mocks.getNotifications.mockResolvedValue([oldOwnerItem]);
    const { result } = renderHook(() => useStaffNotifications());
    await waitFor(() => expect(result.current.notifications).toEqual([oldOwnerItem]));
    expect(result.current.canQueueReads).toBe(false);
    expect(mocks.storage.put).toHaveBeenCalledWith(
      "server-cache:staff-notifications:staff-one",
      expect.objectContaining({ value: [oldOwnerItem] }),
      "cache",
    );

    mocks.getNotifications.mockRejectedValue(new ApiError("offline"));
    await act(async () => {
      await result.current.markRead(oldOwnerItem.id);
    });
    await waitFor(() => expect(result.current.offline).toBe(true));

    expect(mocks.markNotificationRead).toHaveBeenCalledTimes(1);
    expect(result.current.notifications).toEqual([oldOwnerItem]);
    expect(mocks.storage.put.mock.calls.every((call) => call[2] === "cache")).toBe(true);
  });

  it("marks every unread notification and leaves already read notifications alone", async () => {
    const read = new Set<string>();
    const items = [
      oldOwnerItem,
      newOwnerItem,
      {
        ...oldOwnerItem,
        id: "20000000-0000-4000-8000-000000000003",
        readAt: "2026-12-05T11:00:00.000Z",
      },
    ];
    mocks.getNotifications.mockImplementation(async () =>
      items.map((item) =>
        read.has(item.id) ? { ...item, readAt: "2026-12-05T12:00:00.000Z" } : item,
      ),
    );
    mocks.markNotificationRead.mockImplementation(async (_api: unknown, id: string) => {
      read.add(id);
    });
    const { result } = renderHook(() => useStaffNotifications());
    await waitFor(() => expect(result.current.notifications).toHaveLength(3));

    await act(async () => {
      await result.current.markAllRead();
    });

    await waitFor(() => expect(result.current.unreadCount).toBe(0));
    expect(mocks.markNotificationRead.mock.calls.map((call) => call[1])).toEqual([
      oldOwnerItem.id,
      newOwnerItem.id,
    ]);
  });
});
