import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppErrorBoundary } from "./AppErrorBoundary";

function BrokenScreen(): never {
  throw new Error("synthetic private failure");
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("application error recovery", () => {
  it("renders the working screen", () => {
    render(
      <AppErrorBoundary>
        <p>Рабочий экран</p>
      </AppErrorBoundary>,
    );
    expect(screen.getByText("Рабочий экран")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("replaces a crashed screen with a safe recovery action", () => {
    vi.stubEnv("DEV", false);
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <AppErrorBoundary>
        <BrokenScreen />
      </AppErrorBoundary>,
    );
    expect(screen.getByRole("alert").textContent).toContain("Не удалось открыть экран");
    expect(screen.queryByText("synthetic private failure")).toBeNull();
    expect(screen.getByRole("button", { name: "Обновить страницу" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Скопировать диагностику" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Диагностика ошибки" })).toBeNull();
  });

  it("shows readable error and component stacks in development", async () => {
    vi.stubEnv("DEV", true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <AppErrorBoundary>
        <BrokenScreen />
      </AppErrorBoundary>,
    );

    expect(screen.getByText("Error: synthetic private failure")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Стек JavaScript" }));
    fireEvent.click(screen.getByRole("button", { name: "Стек компонентов React" }));

    await waitFor(() => {
      const stacks = screen
        .getByRole("region", { name: "Диагностика ошибки" })
        .querySelectorAll("pre");
      expect(stacks).toHaveLength(2);
      expect(stacks[0]?.textContent).toContain("synthetic private failure");
      expect(stacks[1]?.textContent).toContain("BrokenScreen");
    });
  });

  it("copies diagnostics in development", async () => {
    vi.stubEnv("DEV", true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(
      <AppErrorBoundary>
        <BrokenScreen />
      </AppErrorBoundary>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Скопировать диагностику" }));

    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("Диагностика скопирована"),
    );
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("synthetic private failure"));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("BrokenScreen"));
  });

  it("keeps diagnostics readable when clipboard access fails", async () => {
    vi.stubEnv("DEV", true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("navigator", {});
    render(
      <AppErrorBoundary>
        <BrokenScreen />
      </AppErrorBoundary>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Скопировать диагностику" }));

    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain("Выделите текст вручную"),
    );
    expect(screen.getByText("Error: synthetic private failure")).toBeTruthy();
  });
});
