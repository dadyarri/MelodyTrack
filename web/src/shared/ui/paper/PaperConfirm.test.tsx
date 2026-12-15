import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PaperButton } from "./PaperButton";
import { PaperConfirm } from "./PaperConfirm";

describe("PaperConfirm", () => {
  it("opens outside the trigger container and cancels without performing the action", async () => {
    const confirm = vi.fn();
    const { container } = render(
      <PaperConfirm
        trigger={<PaperButton>Удалить запись</PaperButton>}
        title="Удалить запись?"
        confirmLabel="Удалить"
        onConfirm={confirm}
      >
        Удаление необратимо.
      </PaperConfirm>,
    );

    const trigger = screen.getByRole("button", { name: "Удалить запись" });
    fireEvent.click(trigger);
    const popup = await screen.findByRole("dialog", { name: "Удалить запись?" });

    expect(container.contains(popup)).toBe(false);
    await waitFor(() =>
      expect(document.activeElement).toBe(within(popup).getByRole("button", { name: "Отмена" })),
    );
    fireEvent.click(within(popup).getByRole("button", { name: "Отмена" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(confirm).not.toHaveBeenCalled();
  });

  it("performs the action only after explicit confirmation and closes on success", async () => {
    const confirm = vi.fn((close: () => void) => close());
    render(
      <PaperConfirm
        trigger={<button type="button">Начать удаление</button>}
        title="Удалить запись?"
        confirmLabel="Удалить"
        onConfirm={confirm}
      >
        Удаление необратимо.
      </PaperConfirm>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Начать удаление" }));
    const popup = await screen.findByRole("dialog");
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.click(within(popup).getByRole("button", { name: "Удалить" }));

    expect(confirm).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps a pending confirmation open and prevents repeated submission", async () => {
    const confirm = vi.fn();
    const view = (loading: boolean) => (
      <PaperConfirm
        trigger={<button type="button">Начать удаление</button>}
        title="Удалить запись?"
        confirmLabel="Удалить"
        onConfirm={confirm}
        loading={loading}
      >
        Удаление необратимо.
      </PaperConfirm>
    );
    const { rerender } = render(view(false));
    fireEvent.click(screen.getByRole("button", { name: "Начать удаление" }));
    const popup = await screen.findByRole("dialog");
    fireEvent.click(within(popup).getByRole("button", { name: "Удалить" }));

    rerender(view(true));
    expect(within(popup).getByRole("button", { name: "Отмена" })).toHaveProperty("disabled", true);
    fireEvent.click(within(popup).getByRole("button", { name: "Удалить" }));
    fireEvent.keyDown(popup, { key: "Escape" });

    expect(confirm).toHaveBeenCalledOnce();
    expect(screen.getByRole("dialog")).toBe(popup);

    rerender(view(false));
    fireEvent.keyDown(popup, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("does not open a disabled action", () => {
    render(
      <PaperConfirm
        trigger={<PaperButton>Начать удаление</PaperButton>}
        title="Удалить запись?"
        confirmLabel="Удалить"
        disabled
        onConfirm={vi.fn()}
      >
        Удаление необратимо.
      </PaperConfirm>,
    );

    const trigger = screen.getByRole("button", { name: "Начать удаление" });
    expect(trigger).toHaveProperty("disabled", true);
    fireEvent.click(trigger);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
