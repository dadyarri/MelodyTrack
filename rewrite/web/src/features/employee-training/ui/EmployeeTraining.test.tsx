import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Notifications } from "@/shared/ui/notifications";
import { PaperButton, PaperDialog } from "@/shared/ui/paper";
import { createProgress } from "../model/progress";
import { useEmployeeTraining } from "../model/trainingContext";
import { EmployeeTrainingProvider } from "./EmployeeTraining";

const storage = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn() }));
vi.mock("../model/storage", () => ({
  loadTrainingProgress: storage.load,
  saveTrainingProgress: storage.save,
}));

function renderGuide(ui: ReactNode) {
  return render(
    <MemoryRouter initialEntries={["/workspace"]}>
      {ui}
      <Notifications appearance="light" />
    </MemoryRouter>,
  );
}

function GuideControls() {
  const guide = useEmployeeTraining();
  return (
    <>
      <button type="button" onClick={guide.openGuide}>
        Запустить гайд
      </button>
      <button type="button" onClick={guide.openClientGuide}>
        Помощь по странице
      </button>
      <output aria-label="Доступность основной работы">
        {guide.active ? "заблокирована" : "доступна"}
      </output>
    </>
  );
}

function ExistingDialogGate() {
  const [open, setOpen] = useState(true);
  return (
    <PaperDialog
      title="Рабочая форма"
      open={open}
      onClose={() => setOpen(false)}
      footer={<PaperButton onClick={() => setOpen(false)}>Закрыть форму</PaperButton>}
    >
      <p>Форма уже открыта.</p>
    </PaperDialog>
  );
}

beforeEach(() => {
  storage.load.mockReset();
  storage.save.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("employee interface guide", () => {
  it("advances from clients through payments without restoring hidden steps on navigation", async () => {
    storage.load.mockResolvedValue({
      ...createProgress("staff-a"),
      guide: { version: 1, completed: false, deferred: false, step: 4 },
    });
    function measureTarget(element: HTMLElement | null) {
      if (!element) return;
      element.getBoundingClientRect = () => new DOMRect(0, 0, 100, 30);
      element.scrollIntoView = vi.fn();
    }
    renderGuide(
      <EmployeeTrainingProvider staffId="staff-a" canUseClientDirectory canUsePayments>
        <Routes>
          <Route path="/workspace" element={<p>Рабочая область</p>} />
          <Route
            path="/clients"
            element={
              <div data-guide-target="client-directory">
                <input aria-label="Поиск" type="search" ref={measureTarget} />
              </div>
            }
          />
          <Route
            path="/payments"
            element={
              <div data-guide-target="payments-list" ref={measureTarget}>
                Платежи
              </div>
            }
          />
          <Route path="/settings" element={<p>Профиль</p>} />
        </Routes>
      </EmployeeTrainingProvider>,
    );

    expect(await screen.findByRole("dialog", { name: "Поиск клиентов" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Далее" }));

    expect(await screen.findByRole("dialog", { name: "История платежей" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Далее" }));

    expect(await screen.findByRole("dialog", { name: "Личные настройки" })).toBeDefined();
  });

  it("starts for a first-time employee and blocks normal interaction until deferred", async () => {
    storage.load.mockResolvedValue(createProgress("staff-a"));
    renderGuide(
      <EmployeeTrainingProvider staffId="staff-a">
        <GuideControls />
      </EmployeeTrainingProvider>,
    );

    expect(await screen.findByRole("dialog", { name: "Рабочие разделы" })).toBeDefined();
    expect(screen.getByLabelText("Доступность основной работы").textContent).toBe("заблокирована");
    fireEvent.click(screen.getByRole("button", { name: "Отложить" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(storage.save).toHaveBeenCalled());
    expect(screen.getByLabelText("Доступность основной работы").textContent).toBe("доступна");
  });

  it("waits for an already open work form before starting the first-login guide", async () => {
    storage.load.mockResolvedValue(createProgress("staff-a"));
    renderGuide(
      <>
        <EmployeeTrainingProvider staffId="staff-a">
          <GuideControls />
        </EmployeeTrainingProvider>
        <ExistingDialogGate />
      </>,
    );

    expect(await screen.findByRole("dialog", { name: "Рабочая форма" })).toBeDefined();
    expect(screen.queryByRole("dialog", { name: "Рабочие разделы" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Закрыть форму" }));

    expect(await screen.findByRole("dialog", { name: "Рабочие разделы" })).toBeDefined();
  });

  it("ignores an earlier account load after the signed-in owner changes", async () => {
    let resolveEarlier: ((value: ReturnType<typeof createProgress>) => void) | undefined;
    storage.load.mockImplementation((staffId: string) => {
      if (staffId === "staff-a") {
        return new Promise((resolve) => {
          resolveEarlier = resolve;
        });
      }
      return Promise.resolve({
        ...createProgress("staff-b"),
        guide: { version: 1, completed: true, deferred: false, step: 0 },
      });
    });
    const { rerender } = renderGuide(
      <EmployeeTrainingProvider staffId="staff-a">
        <GuideControls />
      </EmployeeTrainingProvider>,
    );

    rerender(
      <MemoryRouter initialEntries={["/workspace"]}>
        <EmployeeTrainingProvider staffId="staff-b">
          <GuideControls />
        </EmployeeTrainingProvider>
        <Notifications appearance="light" />
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(storage.load).toHaveBeenCalledWith("staff-b", expect.any(AbortSignal)),
    );
    resolveEarlier?.(createProgress("staff-a"));

    expect(await screen.findByRole("button", { name: "Запустить гайд" })).toBeDefined();
    expect(screen.queryByRole("dialog", { name: "Рабочие разделы" })).toBeNull();
  });

  it("does not let the old demo completion skip the new guide", async () => {
    storage.load.mockResolvedValue({
      ...createProgress("staff-a"),
      demoStep: "completed",
      clientDirectory: { version: 1, completed: true, deferred: false },
    });
    renderGuide(
      <EmployeeTrainingProvider staffId="staff-a">
        <GuideControls />
      </EmployeeTrainingProvider>,
    );

    expect(await screen.findByRole("dialog", { name: "Рабочие разделы" })).toBeDefined();
  });

  it("opens a page article without completing or closing the walkthrough", async () => {
    storage.load.mockResolvedValue({
      ...createProgress("staff-a"),
      guide: { version: 1, completed: true, deferred: false, step: 0 },
    });
    renderGuide(
      <EmployeeTrainingProvider staffId="staff-a">
        <GuideControls />
      </EmployeeTrainingProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Помощь по странице" }));

    expect(
      await screen.findByRole("dialog", { name: "Список клиентов · инструкция" }),
    ).toBeDefined();
    expect(screen.getByRole("heading", { name: "Поиск и фильтры" })).toBeDefined();
    expect(storage.save).not.toHaveBeenCalled();
  });

  it("lets an employee replay the guide from the profile entry point", async () => {
    const completed = {
      ...createProgress("staff-a"),
      guide: { version: 1 as const, completed: true, deferred: false, step: 0 },
    };
    storage.load.mockResolvedValue(completed);
    renderGuide(
      <EmployeeTrainingProvider staffId="staff-a">
        <GuideControls />
      </EmployeeTrainingProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Запустить гайд" }));

    expect(await screen.findByRole("dialog", { name: "Рабочие разделы" })).toBeDefined();
  });

  it("resumes a deferred guide at its saved step", async () => {
    storage.load.mockResolvedValue(createProgress("staff-a"));
    renderGuide(
      <EmployeeTrainingProvider staffId="staff-a">
        <GuideControls />
      </EmployeeTrainingProvider>,
    );

    await screen.findByRole("dialog", { name: "Рабочие разделы" });
    fireEvent.click(screen.getByRole("button", { name: "Далее" }));
    fireEvent.click(screen.getByRole("button", { name: "Отложить" }));
    fireEvent.click(await screen.findByRole("button", { name: "Продолжить гайд" }));

    expect(await screen.findByRole("dialog", { name: "Профиль сотрудника" })).toBeDefined();
  });
});
