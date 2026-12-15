import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PersonalProfileSettings } from "./PersonalProfileSettings";

const session = vi.hoisted(() => ({
  staff: { staffId: "staff-a" },
  status: "authenticated" as "authenticated" | "offline",
  request: vi.fn(),
  mutate: vi.fn(),
  synchronizeIdentity: vi.fn(),
}));

vi.mock("@/entities/session", () => ({ useStaffSession: () => session }));

const profile = {
  id: "staff-a",
  login: "member",
  firstName: "Анна",
  lastName: "Иванова",
  role: "teacher",
  isBlocked: false,
  isArchived: false,
  participatesInScheduling: true,
  isListedOnLanding: false,
  contacts: [
    {
      id: "contact-a",
      kindId: "kind-phone",
      kindName: "Телефон",
      format: "phone",
      conversion: "phone",
      value: "+79991234567",
      comment: null,
      isPrimary: true,
    },
  ],
};

const contactKinds = [
  {
    id: "kind-phone",
    name: "Телефон",
    format: "phone",
    conversion: "phone",
    icon: "phone",
    isArchived: false,
    hasBeenUsed: true,
  },
  {
    id: "kind-archived",
    name: "Старый телефон",
    format: "phone",
    conversion: "phone",
    icon: "phone",
    isArchived: true,
    hasBeenUsed: true,
  },
];

const api = {
  auth: {
    staff: {
      profile: {
        get: vi.fn(),
        put: vi.fn(),
        contactKinds: { get: vi.fn() },
      },
    },
  },
};

beforeEach(() => {
  session.staff = { staffId: "staff-a" };
  session.status = "authenticated";
  session.request.mockReset().mockImplementation((send, signal) => send(api, signal));
  session.mutate.mockReset().mockImplementation((send, signal) => send(api, signal));
  session.synchronizeIdentity.mockReset().mockResolvedValue(undefined);
  api.auth.staff.profile.get.mockReset().mockResolvedValue(profile);
  api.auth.staff.profile.put.mockReset().mockResolvedValue(undefined);
  api.auth.staff.profile.contactKinds.get.mockReset().mockResolvedValue(contactKinds);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("personal profile settings", () => {
  it("saves editable profile fields and keeps a successful save when header sync fails", async () => {
    session.synchronizeIdentity.mockRejectedValue(new Error("Refresh failed"));
    render(<PersonalProfileSettings />);

    expect(await screen.findByText("Анна")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Изменить профиль" }));
    fireEvent.change(screen.getByLabelText("Имя"), { target: { value: "Мария" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(api.auth.staff.profile.put).toHaveBeenCalledOnce());
    expect(api.auth.staff.profile.put).toHaveBeenCalledWith(
      {
        firstName: "Мария",
        lastName: "Иванова",
        contacts: [
          {
            id: "contact-a",
            kindId: "kind-phone",
            value: "+79991234567",
            comment: null,
            isPrimary: true,
          },
        ],
      },
      expect.anything(),
    );
    expect(await screen.findByText("Профиль сохранён.")).toBeDefined();
    expect(screen.getByText("Имя в шапке пока не обновилось.")).toBeDefined();
    expect(screen.getByText("Мария")).toBeDefined();
    expect(session.synchronizeIdentity).toHaveBeenCalledOnce();
  });

  it("offers retry after a failed read and hides profile editing while offline", async () => {
    session.request.mockRejectedValueOnce(new Error("Unavailable"));
    const view = render(<PersonalProfileSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Повторить загрузку профиля" }));
    expect(await screen.findByText("Анна")).toBeDefined();

    act(() => {
      session.status = "offline";
      session.request.mockClear();
    });
    view.rerender(<PersonalProfileSettings />);

    expect(screen.getByText("Профиль доступен при подключении к сети.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Изменить профиль" })).toBeNull();
    expect(session.mutate).not.toHaveBeenCalled();
  });

  it("cancels an in-flight profile read when the component unmounts", async () => {
    let signal: AbortSignal | undefined;
    session.request.mockImplementation((_send, requestSignal) => {
      signal = requestSignal;
      return new Promise(() => undefined);
    });
    const view = render(<PersonalProfileSettings />);
    await waitFor(() => expect(signal).toBeDefined());

    view.unmount();

    expect(signal?.aborted).toBe(true);
  });

  it("cancels the previous account read and clears its profile when the session changes", async () => {
    let signal: AbortSignal | undefined;
    session.request.mockImplementation((_send, requestSignal) => {
      signal = requestSignal;
      return new Promise(() => undefined);
    });
    const view = render(<PersonalProfileSettings />);
    await waitFor(() => expect(signal).toBeDefined());
    const previousSignal = signal;

    session.staff = { staffId: "staff-b" };
    view.rerender(<PersonalProfileSettings />);

    await waitFor(() => expect(previousSignal?.aborted).toBe(true));
    expect(screen.queryByText("Анна")).toBeNull();
  });
});
