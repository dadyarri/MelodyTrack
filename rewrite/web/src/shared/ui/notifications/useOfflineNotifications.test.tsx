import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useOfflineNotifications } from "./useOfflineNotifications";

const notifications = vi.hoisted(() => ({ info: vi.fn(), warning: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", () => ({ toast: notifications }));

describe("offline notifications", () => {
  it("keeps one connection notice across renders and removes it after reconnecting", () => {
    const { rerender } = renderHook(({ offline }) => useOfflineNotifications({ offline }), {
      initialProps: { offline: true },
    });
    const id = notifications.info.mock.calls[0]?.[1].id;

    rerender({ offline: true });
    expect(notifications.info).toHaveBeenCalledTimes(1);
    expect(notifications.info).toHaveBeenCalledWith(
      "Нет связи с сервером",
      expect.objectContaining({ duration: Number.POSITIVE_INFINITY }),
    );

    rerender({ offline: false });
    expect(notifications.dismiss).toHaveBeenCalledWith(id);
  });

  it("groups snapshots with their timestamps and search limitations and clears them on server refresh", () => {
    const receivedAt = Date.UTC(2026, 10, 25, 12);
    const { rerender, unmount } = renderHook(
      ({ source }: { source: "cache" | "server" }) =>
        useOfflineNotifications({
          snapshots: [
            {
              label: "Список",
              state: { source, receivedAt, cacheError: false },
              hint: "Поиск без сети может быть неполным.",
            },
            { label: "Справочники", state: { source, receivedAt, cacheError: false } },
          ],
        }),
      { initialProps: { source: "cache" } },
    );
    const options = notifications.info.mock.calls[0]?.[1];
    expect(notifications.info).toHaveBeenCalledTimes(1);
    expect(options.description).toContain(new Date(receivedAt).toLocaleString("ru-RU"));
    expect(options.description).toContain("Справочники на устройстве");
    expect(options.description).toContain("Поиск без сети может быть неполным.");

    rerender({ source: "server" });
    expect(notifications.dismiss).toHaveBeenCalledWith(options.id);
    unmount();
  });

  it("removes unsaved cache warnings when leaving the screen", () => {
    const { unmount } = renderHook(() =>
      useOfflineNotifications({
        snapshots: [
          { label: "Карточка", state: { source: "server", receivedAt: 1, cacheError: true } },
        ],
      }),
    );
    const id = notifications.warning.mock.calls[0]?.[1].id;
    expect(notifications.info).not.toHaveBeenCalled();
    expect(notifications.warning).toHaveBeenCalledWith(
      "Данные не сохранены на устройстве",
      expect.objectContaining({ description: expect.stringContaining("Карточка") }),
    );

    unmount();
    expect(notifications.dismiss).toHaveBeenCalledWith(id);
  });

  it("removes preparation when local data is ready", () => {
    const { rerender } = renderHook(({ preparing }) => useOfflineNotifications({ preparing }), {
      initialProps: { preparing: true },
    });
    const id = notifications.info.mock.calls[0]?.[1].id;
    expect(notifications.info).toHaveBeenCalledWith(
      "Подготавливаем локальные данные",
      expect.objectContaining({ description: "Изменения пока недоступны." }),
    );

    rerender({ preparing: false });
    expect(notifications.dismiss).toHaveBeenCalledWith(id);
  });
});
