import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { PaperDrawer } from "./PaperDrawer";
import { PaperDrawerStackProvider } from "./PaperDrawerStack";

function Navigation({
  nested = false,
  rootWidth,
}: {
  nested?: boolean;
  rootWidth?: string | undefined;
}) {
  const [cardOpen, setCardOpen] = useState(true);
  const [editorOpen, setEditorOpen] = useState(false);
  const [thirdOpen, setThirdOpen] = useState(false);
  const editor = (
    <PaperDrawer
      open={editorOpen}
      onClose={() => setEditorOpen(false)}
      title="Редактор"
      width="640px"
    >
      <input aria-label="Комментарий" />
      <button type="button" onClick={() => setThirdOpen(true)}>
        Подробности
      </button>
    </PaperDrawer>
  );
  return (
    <PaperDrawerStackProvider>
      <PaperDrawer
        open={cardOpen}
        onClose={() => setCardOpen(false)}
        title="Карточка"
        width={rootWidth}
      >
        <input aria-label="Заметка" />
        <button type="button" onClick={() => setEditorOpen(true)}>
          Изменить
        </button>
        {nested ? editor : null}
      </PaperDrawer>
      {nested ? null : editor}
      <PaperDrawer open={thirdOpen} onClose={() => setThirdOpen(false)} title="Детали">
        Дополнительные сведения
      </PaperDrawer>
    </PaperDrawerStackProvider>
  );
}

describe("drawer navigation", () => {
  afterEach(cleanup);

  it.each([false, true])(
    "inherits root width through all levels and restores standalone width (nested: %s)",
    async (nested) => {
      const view = render(<Navigation nested={nested} rootWidth="480px" />);
      const card = await screen.findByRole("dialog", { name: "Карточка" });
      expect(card.style.getPropertyValue("--drawer-width")).toBe("480px");
      fireEvent.click(screen.getByRole("button", { name: "Изменить" }));
      const editor = await screen.findByRole("dialog", { name: "Редактор" });
      expect(editor.style.getPropertyValue("--drawer-width")).toBe("480px");
      fireEvent.click(screen.getByRole("button", { name: "Подробности" }));
      const details = await screen.findByRole("dialog", { name: "Детали" });
      expect(details.style.getPropertyValue("--drawer-width")).toBe("480px");

      // Changing root configuration must not reorder sibling drawers in the stack.
      view.rerender(<Navigation nested={nested} rootWidth="520px" />);
      await waitFor(() => expect(details.style.getPropertyValue("--drawer-width")).toBe("520px"));
      expect(screen.getByRole("dialog", { name: "Детали" })).toBe(details);
      fireEvent.click(screen.getByRole("button", { name: "Назад" }));
      const returningEditor = await screen.findByRole("dialog", { name: "Редактор" });
      expect(returningEditor.style.getPropertyValue("--drawer-width")).toBe("520px");
      fireEvent.click(screen.getByRole("button", { name: "Назад" }));
      const returningCard = await screen.findByRole("dialog", { name: "Карточка" });
      expect(returningCard.style.getPropertyValue("--drawer-width")).toBe("520px");

      view.unmount();
      render(
        <PaperDrawerStackProvider>
          <PaperDrawer open title="Редактор" onClose={() => {}} width="640px">
            Самостоятельная форма
          </PaperDrawer>
        </PaperDrawerStackProvider>,
      );
      const standalone = await screen.findByRole("dialog", { name: "Редактор" });
      expect(standalone.style.getPropertyValue("--drawer-width")).toBe("640px");
    },
  );

  it("inherits responsive default width rather than the child's preferred width", async () => {
    render(<Navigation />);
    fireEvent.click(await screen.findByRole("button", { name: "Изменить" }));
    const editor = await screen.findByRole("dialog", { name: "Редактор" });
    expect(editor.style.getPropertyValue("--drawer-width")).toBe("");
  });

  it.each([false, true])(
    "returns from an editor without losing the card draft (nested: %s)",
    async (nested) => {
      render(
        <StrictMode>
          <Navigation nested={nested} />
        </StrictMode>,
      );
      const note = await screen.findByRole("textbox", { name: "Заметка" });
      fireEvent.change(note, { target: { value: "Не потерять" } });
      const edit = screen.getByRole("button", { name: "Изменить" });
      edit.focus();
      fireEvent.click(edit);
      await screen.findByRole("dialog", { name: "Редактор" });
      expect(screen.queryByRole("dialog", { name: "Карточка" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Назад" }));
      await screen.findByRole("dialog", { name: "Карточка" });
      expect((screen.getByRole("textbox", { name: "Заметка" }) as HTMLInputElement).value).toBe(
        "Не потерять",
      );
      expect(screen.queryByRole("button", { name: "Назад" })).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(edit));
    },
  );

  it("pops only one level with Escape and the close button", async () => {
    render(<Navigation />);
    fireEvent.click(await screen.findByRole("button", { name: "Изменить" }));
    const comment = await screen.findByRole("textbox", { name: "Комментарий" });
    fireEvent.change(comment, { target: { value: "Черновик" } });
    fireEvent.click(screen.getByRole("button", { name: "Подробности" }));
    const details = await screen.findByRole("dialog", { name: "Детали" });
    fireEvent.keyDown(details, { key: "Escape" });
    await screen.findByRole("dialog", { name: "Редактор" });
    expect((screen.getByRole("textbox", { name: "Комментарий" }) as HTMLInputElement).value).toBe(
      "Черновик",
    );
    fireEvent.click(screen.getByRole("button", { name: "Закрыть" }));
    await screen.findByRole("dialog", { name: "Карточка" });
    fireEvent.click(screen.getByRole("button", { name: "Закрыть" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("returns to the card when the editor backdrop is clicked", async () => {
    render(<Navigation />);
    fireEvent.click(await screen.findByRole("button", { name: "Изменить" }));
    const editor = await screen.findByRole("dialog", { name: "Редактор" });
    const backdrop = editor.parentElement?.querySelector('[role="presentation"]');
    if (!backdrop) throw new Error("Drawer backdrop is missing");
    fireEvent.mouseDown(backdrop, { button: 0 });
    fireEvent.mouseUp(backdrop, { button: 0 });
    fireEvent.click(backdrop, { button: 0 });
    await screen.findByRole("dialog", { name: "Карточка" });
    expect(screen.queryByRole("dialog", { name: "Редактор" })).toBeNull();
  });
});
