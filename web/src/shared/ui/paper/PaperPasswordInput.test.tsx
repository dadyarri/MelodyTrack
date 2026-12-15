import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PaperPasswordInput } from "./PaperPasswordInput";

function PasswordForm({
  onSubmit,
  disabled = false,
}: {
  onSubmit: (values: { confirmation: string }) => void;
  disabled?: boolean;
}) {
  const { handleSubmit, register, watch } = useForm<{ confirmation: string }>({
    defaultValues: { confirmation: "" },
  });

  return (
    <form onSubmit={handleSubmit((values) => onSubmit(values))}>
      <label htmlFor="confirmation">Подтверждение</label>
      <PaperPasswordInput
        id="confirmation"
        toggleLabel="подтверждение пароля"
        disabled={disabled}
        {...register("confirmation")}
      />
      <output aria-label="Сохранённое значение">{watch("confirmation")}</output>
      <button type="submit">Отправить</button>
    </form>
  );
}

function SharedPreview() {
  const [visible, setVisible] = useState(false);
  return (
    <>
      <label htmlFor="new-password">Новый пароль</label>
      <PaperPasswordInput
        id="new-password"
        toggleLabel="новый пароль"
        visible={visible}
        onVisibilityChange={setVisible}
      />
      <label htmlFor="confirm-password">Повтор пароля</label>
      <PaperPasswordInput
        id="confirm-password"
        toggleLabel="повтор пароля"
        visible={visible}
        onVisibilityChange={setVisible}
      />
    </>
  );
}

afterEach(cleanup);

describe("PaperPasswordInput", () => {
  it("shares visibility between password and confirmation through either toggle", () => {
    render(<SharedPreview />);
    const password = screen.getByLabelText("Новый пароль") as HTMLInputElement;
    const confirmation = screen.getByLabelText("Повтор пароля") as HTMLInputElement;
    expect(password.type).toBe("password");
    expect(confirmation.type).toBe("password");

    fireEvent.click(screen.getByRole("button", { name: "Показать новый пароль" }));
    expect(password.type).toBe("text");
    expect(confirmation.type).toBe("text");

    fireEvent.click(screen.getByRole("button", { name: "Скрыть повтор пароля" }));
    expect(password.type).toBe("password");
    expect(confirmation.type).toBe("password");
  });

  it("toggles visibility without submitting and preserves the registered value", async () => {
    const onSubmit = vi.fn();
    const view = render(<PasswordForm onSubmit={onSubmit} />);
    const input = screen.getByLabelText("Подтверждение") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "private-value" } });

    expect(input.type).toBe("password");
    expect(screen.getByLabelText("Сохранённое значение").textContent).toBe("private-value");
    fireEvent.click(screen.getByRole("button", { name: "Показать подтверждение пароля" }));

    expect(input.type).toBe("text");
    expect(
      screen
        .getByRole("button", { name: "Скрыть подтверждение пароля" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByLabelText("Сохранённое значение").textContent).toBe("private-value");
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ confirmation: "private-value" }));

    view.rerender(<PasswordForm onSubmit={onSubmit} disabled />);
    expect(
      (screen.getByRole("button", { name: "Скрыть подтверждение пароля" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });
});
