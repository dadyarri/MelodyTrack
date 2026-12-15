import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarAppointment } from "@/entities/calendar";
import { ApiError } from "@/shared/api";
import { AppointmentResultPopover } from "./AppointmentResultPopover";

afterEach(() => cleanup());

const appointment: CalendarAppointment = {
  id: "10000000-0000-4000-8000-000000000001",
  startsAt: "2025-04-10T06:00:00.000Z",
  endsAt: "2025-04-10T07:00:00.000Z",
  staffId: "20000000-0000-4000-8000-000000000001",
  staffName: "Преподаватель",
  serviceId: "30000000-0000-4000-8000-000000000001",
  serviceName: "Урок",
  roomId: null,
  roomName: null,
  participants: [
    {
      clientId: "40000000-0000-4000-8000-000000000001",
      clientName: "Клиент один",
      status: "scheduled",
    },
    {
      clientId: "40000000-0000-4000-8000-000000000002",
      clientName: "Клиент два",
      status: "completed",
    },
  ],
};

function renderForm(onSubmit = vi.fn().mockResolvedValue(undefined), online = true) {
  return {
    onSubmit,
    ...render(
      <AppointmentResultPopover
        appointment={appointment}
        open
        onOpenChange={vi.fn()}
        online={online}
        onSubmit={onSubmit}
      />,
    ),
  };
}

describe("calendar appointment result form", () => {
  it("submits only participants whose result changed", async () => {
    const { onSubmit } = renderForm();
    fireEvent.click(screen.getByLabelText("Сгорело: Клиент один"));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить результат" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        participants: [
          {
            clientId: appointment.participants[0]?.clientId,
            expectedStatus: "scheduled",
            status: "burned",
          },
        ],
      }),
    );
    expect((onSubmit as ReturnType<typeof vi.fn>).mock.calls[0]?.[0].commandId).toMatch(
      /^[0-9a-f-]{36}$/i,
    );
    expect(screen.getByLabelText("Завершено: Клиент два").getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("corrects a saved past result without a reason and leaves the other participant unchanged", async () => {
    const saved = {
      ...appointment,
      participants: appointment.participants.map((person) => ({
        ...person,
        status: "completed" as const,
      })),
    };
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <AppointmentResultPopover
        appointment={saved}
        open
        onOpenChange={vi.fn()}
        online
        onSubmit={onSubmit}
      />,
    );

    expect(
      (screen.getByRole("button", { name: "Сохранить результат" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByLabelText("Отменено: Клиент один"));
    expect(
      (screen.getByRole("button", { name: "Сохранить результат" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Сохранить результат" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        participants: [
          {
            clientId: saved.participants[0]?.clientId,
            expectedStatus: "completed",
            status: "cancelled",
          },
        ],
      }),
    );
    expect(onSubmit.mock.calls[0]?.[0]).not.toHaveProperty("comment");
  });

  it("can remove a past result by restoring scheduled status", async () => {
    const saved = {
      ...appointment,
      participants: appointment.participants.filter((person) => person.status === "completed"),
    };
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <AppointmentResultPopover
        appointment={saved}
        open
        onOpenChange={vi.fn()}
        online
        onSubmit={onSubmit}
      />,
    );
    fireEvent.click(screen.getByLabelText("Запланировано: Клиент два"));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить результат" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]?.[0].participants).toEqual([
      {
        clientId: saved.participants[0]?.clientId,
        expectedStatus: "completed",
        status: "scheduled",
      },
    ]);
  });

  it("does not complete a scheduled participant while correcting the other participant", async () => {
    const { onSubmit } = renderForm();
    fireEvent.click(screen.getByLabelText("Сгорело: Клиент два"));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить результат" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]?.[0].participants).toEqual([
      {
        clientId: appointment.participants[1]?.clientId,
        expectedStatus: "completed",
        status: "burned",
      },
    ]);
  });

  it("allows saving one participant while leaving the other scheduled", async () => {
    const twoScheduled = {
      ...appointment,
      participants: appointment.participants.map((person) => ({
        ...person,
        status: "scheduled" as const,
      })),
    };
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <AppointmentResultPopover
        appointment={twoScheduled}
        open
        onOpenChange={vi.fn()}
        online
        onSubmit={onSubmit}
      />,
    );
    fireEvent.click(screen.getByLabelText("Завершено: Клиент два"));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить результат" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]?.[0].participants).toEqual([
      {
        clientId: appointment.participants[0]?.clientId,
        expectedStatus: "scheduled",
        status: "completed",
      },
    ]);
  });

  it("retries an uncertain request with exactly the same command", async () => {
    const onSubmit = vi
      .fn()
      .mockRejectedValueOnce(new Error("Сеть недоступна."))
      .mockResolvedValueOnce(undefined);
    renderForm(onSubmit);
    fireEvent.click(screen.getByLabelText("Завершено: Клиент один"));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить результат" }));
    await screen.findByRole("alert");
    const firstCommand = onSubmit.mock.calls[0]?.[0];

    expect((screen.getByLabelText("Завершено: Клиент один") as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Повторить сохранение" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit.mock.calls[1]?.[0]).toEqual(firstCommand);
  });

  it("preserves the expected status when retrying an uncertain correction without a reason", async () => {
    const saved = {
      ...appointment,
      participants: appointment.participants.filter((person) => person.status === "completed"),
    };
    const onSubmit = vi
      .fn()
      .mockRejectedValueOnce(new Error("Сеть недоступна."))
      .mockResolvedValueOnce(undefined);
    render(
      <AppointmentResultPopover
        appointment={saved}
        open
        onOpenChange={vi.fn()}
        online
        onSubmit={onSubmit}
      />,
    );
    fireEvent.click(screen.getByLabelText("Сгорело: Клиент два"));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить результат" }));
    await screen.findByRole("alert");
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Повторить сохранение" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit.mock.calls[1]?.[0]).toEqual(onSubmit.mock.calls[0]?.[0]);
    expect(onSubmit.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({
        participants: [
          {
            clientId: saved.participants[0]?.clientId,
            expectedStatus: "completed",
            status: "burned",
          },
        ],
      }),
    );
  });

  it("allows editing after a definite conflict and issues a new command id", async () => {
    const onSubmit = vi
      .fn()
      .mockRejectedValueOnce(new ApiError("Запись уже изменена.", 409))
      .mockResolvedValueOnce(undefined);
    renderForm(onSubmit);
    fireEvent.click(screen.getByLabelText("Завершено: Клиент один"));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить результат" }));
    await screen.findByRole("alert");
    const firstCommandId = onSubmit.mock.calls[0]?.[0].commandId;

    fireEvent.click(screen.getByLabelText("Сгорело: Клиент один"));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить результат" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit.mock.calls[1]?.[0].commandId).not.toBe(firstCommandId);
    expect(onSubmit.mock.calls[1]?.[0].participants[0]?.status).toBe("burned");
  });

  it("keeps saving disabled while offline", () => {
    renderForm(vi.fn(), false);
    expect(
      (screen.getByRole("button", { name: "Сохранить результат" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("подключитесь к сети");
  });

  it("allows cancelling a future appointment but not completing it or marking it burned", async () => {
    const futureAppointment = {
      ...appointment,
      startsAt: new Date(Date.now() + 86_400_000).toISOString(),
      endsAt: new Date(Date.now() + 90_000_000).toISOString(),
    };
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <AppointmentResultPopover
        appointment={futureAppointment}
        open
        onOpenChange={vi.fn()}
        online
        onSubmit={onSubmit}
      />,
    );

    expect((screen.getByLabelText("Завершено: Клиент один") as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByLabelText("Сгорело: Клиент один") as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByLabelText("Отменено: Клиент один") as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(
      (screen.getByRole("button", { name: "Сохранить результат" }) as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.click(screen.getByLabelText("Отменено: Клиент один"));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить результат" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]?.[0].participants).toEqual([
      {
        clientId: appointment.participants[0]?.clientId,
        expectedStatus: "scheduled",
        status: "cancelled",
      },
    ]);
  });
});
