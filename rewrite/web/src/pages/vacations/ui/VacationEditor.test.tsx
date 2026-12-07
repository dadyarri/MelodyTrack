import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/shared/api";
import { VacationEditor, type VacationEditorState } from "./VacationEditor";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  mutate: vi.fn(),
  getVacations: vi.fn(),
  submitVacationRequest: vi.fn(),
  createVacation: vi.fn(),
  approveVacationRequest: vi.fn(),
  approveVacationDeletionRequest: vi.fn(),
  changeVacation: vi.fn(),
  deleteVacation: vi.fn(),
  editVacationRequest: vi.fn(),
  rejectVacationRequest: vi.fn(),
  withdrawVacationRequest: vi.fn(),
}));

vi.mock("@/entities/session", () => ({
  useStaffSession: () => ({
    staff: { staffId: "staff-1" },
    status: "authenticated",
    request: mocks.request,
    mutate: mocks.mutate,
  }),
}));

vi.mock("@/entities/vacations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/entities/vacations")>()),
  getVacations: mocks.getVacations,
  submitVacationRequest: mocks.submitVacationRequest,
  createVacation: mocks.createVacation,
  approveVacationRequest: mocks.approveVacationRequest,
  approveVacationDeletionRequest: mocks.approveVacationDeletionRequest,
  changeVacation: mocks.changeVacation,
  deleteVacation: mocks.deleteVacation,
  editVacationRequest: mocks.editVacationRequest,
  rejectVacationRequest: mocks.rejectVacationRequest,
  withdrawVacationRequest: mocks.withdrawVacationRequest,
}));

vi.mock("@/shared/ui/date-time", () => ({
  DateRangeInput: ({
    value,
    onChange,
  }: {
    value: { from: string | null; to: string | null };
    onChange: (value: { from: string | null; to: string | null }) => void;
  }) => (
    <>
      <input
        aria-label="Период отпуска: с"
        type="date"
        value={value.from ?? ""}
        onChange={(event) => onChange({ ...value, from: event.target.value || null })}
      />
      <input
        aria-label="Период отпуска: по"
        type="date"
        value={value.to ?? ""}
        onChange={(event) => onChange({ ...value, to: event.target.value || null })}
      />
    </>
  ),
  TimeInput: ({
    ariaLabel,
    ...props
  }: {
    "aria-label"?: string;
    ariaLabel?: string;
    value: string | null;
    onChange: (value: string | null) => void;
    disabled?: boolean;
  }) => (
    <input
      aria-label={ariaLabel ?? props["aria-label"]}
      type="time"
      value={props.value ?? ""}
      disabled={props.disabled}
      onChange={(event) => props.onChange(event.target.value || null)}
    />
  ),
}));

vi.mock("@/shared/ui/paper", () => ({
  PaperDrawer: ({
    title,
    children,
    footer,
  }: {
    title: string;
    children: ReactNode;
    footer?: ReactNode;
  }) => (
    <div role="dialog" aria-label={title}>
      {children}
      {footer}
    </div>
  ),
  PaperButton: ({
    children,
    onClick,
    disabled,
    form,
    type = "button",
  }: {
    children: ReactNode;
    onClick?: () => void;
    disabled?: boolean;
    form?: string;
    type?: "button" | "submit";
  }) => (
    <button type={type} form={form} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  ),
}));

vi.mock("./VacationSubjectPicker", () => ({
  VacationSubjectPicker: ({
    onChange,
  }: {
    onChange: (value: { id: string; name: string }) => void;
  }) => (
    <button type="button" onClick={() => onChange({ id: "staff-2", name: "Сотрудник" })}>
      Выбрать сотрудника
    </button>
  ),
}));

const requestEntry = {
  id: "request-1",
  authorId: "staff-1",
  state: "pending" as const,
  startsAt: "2027-03-01T06:00:00.000Z",
  endsAt: "2027-03-01T07:00:00.000Z",
  targetVacationId: null,
  isDeletion: false,
  comment: "Плановый отпуск",
  decisionComment: null,
  resultVacationId: null,
  revision: 2,
};

function renderEditor(editor: VacationEditorState) {
  return render(<VacationEditor editor={editor} onClose={vi.fn()} onSaved={vi.fn()} />);
}

function setPeriod() {
  fireEvent.change(screen.getByLabelText("Период отпуска: с"), {
    target: { value: "2027-03-01" },
  });
  fireEvent.change(screen.getByLabelText("Период отпуска: по"), {
    target: { value: "2027-03-01" },
  });
  fireEvent.change(screen.getByLabelText("Начало отпуска"), {
    target: { value: "09:00" },
  });
  fireEvent.change(screen.getByLabelText("Окончание отпуска"), {
    target: { value: "10:00" },
  });
}

describe("VacationEditor", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getVacations.mockResolvedValue([]);
    mocks.request.mockImplementation(
      async (action: (api: object, signal: AbortSignal) => unknown, signal?: AbortSignal) =>
        action({}, signal ?? new AbortController().signal),
    );
    mocks.mutate.mockImplementation(async (action: (api: object, signal: AbortSignal) => unknown) =>
      action({}, new AbortController().signal),
    );
  });

  afterEach(cleanup);

  it.each([
    {
      editor: { kind: "create-staff" as const },
      chooseSubject: true,
      saveLabel: "Сохранить отпуск",
    },
    {
      editor: { kind: "approve" as const, request: requestEntry },
      chooseSubject: false,
      saveLabel: "Одобрить",
    },
  ])(
    "blocks $saveLabel while schedule conflicts cannot be verified",
    async ({ editor, chooseSubject, saveLabel }) => {
      renderEditor(editor);
      if (chooseSubject)
        fireEvent.click(screen.getByRole("button", { name: "Выбрать сотрудника" }));
      if (chooseSubject) {
        setPeriod();
        fireEvent.change(screen.getByRole("textbox", { name: "Комментарий (обязательно)" }), {
          target: { value: "Оформление отпуска" },
        });
      }
      fireEvent.click(screen.getByRole("button", { name: "Предпросмотр" }));

      const action = await screen.findByRole("button", { name: saveLabel });
      expect(action).toHaveProperty("disabled", true);
      expect(screen.getByText(/проверка пересечений с занятиями ещё не подключена/)).toBeTruthy();
      expect(mocks.createVacation).not.toHaveBeenCalled();
      expect(mocks.approveVacationRequest).not.toHaveBeenCalled();
      expect(mocks.mutate).not.toHaveBeenCalled();
    },
  );

  it("allows the requester to submit a period after preview when the required comment is present", async () => {
    renderEditor({ kind: "submit" });
    setPeriod();
    fireEvent.click(screen.getByRole("button", { name: "Предпросмотр" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Добавьте обязательный комментарий",
    );
    expect(mocks.getVacations).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("textbox", { name: "Комментарий (обязательно)" }), {
      target: { value: "  Нужен отпуск  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Предпросмотр" }));
    fireEvent.click(await screen.findByRole("button", { name: "Отправить заявку" }));

    await waitFor(() => expect(mocks.submitVacationRequest).toHaveBeenCalledTimes(1));
    expect(mocks.submitVacationRequest.mock.calls[0]?.[2]).toMatchObject({
      startsAt: "2027-03-01T06:00:00.000Z",
      endsAt: "2027-03-01T07:00:00.000Z",
      comment: "Нужен отпуск",
      targetVacationId: null,
      isDeletion: false,
    });
  });

  it("blocks duplicate submission and retries an uncertain command with the same id and payload", async () => {
    let rejectFirst!: (reason: Error) => void;
    mocks.submitVacationRequest
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockResolvedValue(undefined);
    renderEditor({ kind: "submit" });
    setPeriod();
    fireEvent.change(screen.getByRole("textbox", { name: "Комментарий (обязательно)" }), {
      target: { value: "Нужен отпуск" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Предпросмотр" }));
    fireEvent.click(await screen.findByRole("button", { name: "Отправить заявку" }));
    fireEvent.click(screen.getByRole("button", { name: "Отправить заявку" }));

    await waitFor(() => expect(mocks.submitVacationRequest).toHaveBeenCalledTimes(1));
    rejectFirst(new ApiError("Временная ошибка", 0));
    const retry = await screen.findByRole("button", { name: "Повторить" });
    fireEvent.click(retry);
    await waitFor(() => expect(mocks.submitVacationRequest).toHaveBeenCalledTimes(2));

    expect(mocks.submitVacationRequest.mock.calls[1]?.[2]).toEqual(
      mocks.submitVacationRequest.mock.calls[0]?.[2],
    );
    expect(mocks.submitVacationRequest.mock.calls[1]?.[2].commandId).toBe(
      mocks.submitVacationRequest.mock.calls[0]?.[2].commandId,
    );
  });
});
