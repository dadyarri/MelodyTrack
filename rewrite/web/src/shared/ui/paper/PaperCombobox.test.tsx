import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PaperCombobox } from "./PaperCombobox";

afterEach(cleanup);

describe("PaperCombobox", () => {
  it("preserves cleared and typed search text when server options are refreshed", () => {
    const onSearchChange = vi.fn();
    const onValueChange = vi.fn();
    const field = () => (
      <PaperCombobox
        aria-label="Клиент"
        value="client-1"
        options={[{ value: "client-1", label: "Анна Клиентова" }]}
        onSearchChange={onSearchChange}
        onValueChange={onValueChange}
      />
    );
    const view = render(field());
    const input = screen.getByRole("combobox", { name: "Клиент" }) as HTMLInputElement;
    expect(input.value).toBe("Анна Клиентова");

    fireEvent.click(screen.getByRole("button", { name: "Очистить поиск клиента" }));
    view.rerender(field());
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole("button", { name: "Очистить поиск клиента" })).toBeNull();
    expect(onSearchChange).toHaveBeenLastCalledWith("");

    fireEvent.change(input, { target: { value: "Борис" } });
    view.rerender(field());
    expect(input.value).toBe("Борис");
    expect(onSearchChange).toHaveBeenLastCalledWith("Борис");
    expect(onValueChange).not.toHaveBeenCalled();
  });
});
