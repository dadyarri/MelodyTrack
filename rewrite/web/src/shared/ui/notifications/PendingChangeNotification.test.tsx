import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Notifications } from "./Notifications";
import { PendingChangeNotification } from "./PendingChangeNotification";

afterEach(() => {
  toast.dismiss();
  cleanup();
});

function change() {
  return {
    commandId: "change-a",
    title: "Гитара — изменение",
    description: "Ожидает отправки.",
    status: "pending" as "pending" | "conflict" | "rejected",
    hasError: false,
    online: true,
    canRetry: false,
    discardTitle: "Отказаться от изменения?",
    retry: vi.fn(async () => {}),
    discard: vi.fn(async () => {}),
  };
}

describe("pending change notifications", () => {
  it("shows a pending change without offering to discard an unsent command", async () => {
    const props = change();
    const { rerender } = render(
      <>
        <main aria-label="Рабочая страница">
          <PendingChangeNotification {...props} />
        </main>
        <Notifications appearance="light" />
      </>,
    );

    await screen.findByText("Ожидает отправки.");
    expect(screen.getByRole("article", { name: props.title }).textContent).toContain(
      "Ожидает отправки.",
    );
    expect(screen.queryByRole("button", { name: "Отказаться от изменения" })).toBeNull();

    rerender(<Notifications appearance="light" />);

    await waitFor(() => expect(screen.queryByText("Ожидает отправки.")).toBeNull());
  });

  it("keeps retry unavailable offline and reports a failed retry in a notification", async () => {
    const props = {
      ...change(),
      status: "rejected" as const,
      hasError: true,
      canRetry: true,
      online: false,
    };
    props.retry.mockRejectedValue(new Error("Повторная отправка не удалась."));
    const { rerender } = render(
      <>
        <PendingChangeNotification {...props} />
        <Notifications appearance="light" />
      </>,
    );
    expect(await screen.findByRole("button", { name: "Повторить" })).toHaveProperty(
      "disabled",
      true,
    );

    rerender(
      <>
        <PendingChangeNotification {...props} online />
        <Notifications appearance="light" />
      </>,
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Повторить" })).toHaveProperty("disabled", false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));

    await screen.findByText("Повторная отправка не удалась.");
    expect(props.retry).toHaveBeenCalledExactlyOnceWith("change-a");
  });

  it("requires confirmation before discarding a conflicting change", async () => {
    const props = { ...change(), status: "conflict" as const, hasError: true };
    render(
      <>
        <PendingChangeNotification {...props} />
        <Notifications appearance="light" />
      </>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Отказаться от изменения" }));
    expect(props.discard).not.toHaveBeenCalled();
    const confirmation = await screen.findByRole("dialog");
    fireEvent.click(within(confirmation).getByRole("button", { name: "Отказаться" }));

    await waitFor(() => expect(props.discard).toHaveBeenCalledExactlyOnceWith("change-a"));
    expect(props.retry).not.toHaveBeenCalled();
  });
});
