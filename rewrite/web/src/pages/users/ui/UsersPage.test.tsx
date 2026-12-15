import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffDirectoryEntry } from "@/entities/users";
import { Notifications } from "@/shared/ui/notifications";
import { PaperDrawerStackProvider } from "@/shared/ui/paper";
import type { StaffProfileDraft } from "./StaffProfileDrawer";
import { UsersPage } from "./UsersPage";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  synchronizeIdentity: vi.fn(),
  getStaffDirectory: vi.fn(),
  getContactKinds: vi.fn(),
  inviteStaff: vi.fn(),
  resetStaffAccess: vi.fn(),
  setStaffAccess: vi.fn(),
  updateStaffProfile: vi.fn(),
  openCatalogueGuide: vi.fn(),
  role: "superuser" as string,
  storageStatus: "locked" as string,
  storageGet: vi.fn(),
  storagePut: vi.fn(),
}));

vi.mock("@/entities/session", () => ({
  useStaffSession: () => ({
    staff: { staffId: "staff-a", role: mocks.role },
    status: "authenticated",
    request: mocks.request,
    synchronizeIdentity: mocks.synchronizeIdentity,
  }),
}));

vi.mock("@/entities/offline-storage", () => ({
  useOfflineStorage: () => ({
    staffId: "staff-a",
    status: mocks.storageStatus,
    get: mocks.storageGet,
    put: mocks.storagePut,
  }),
}));

vi.mock("@/features/employee-training", () => ({
  useEmployeeTraining: () => ({ openCatalogueGuide: mocks.openCatalogueGuide }),
}));

vi.mock("@/widgets/working-schedules", () => ({
  WorkingSchedulePanel: ({ staffId }: { staffId: string }) => <p>График сотрудника {staffId}</p>,
}));

vi.mock("@/entities/users/api/usersApi", () => ({
  getStaffDirectory: mocks.getStaffDirectory,
  inviteStaff: mocks.inviteStaff,
  resetStaffAccess: mocks.resetStaffAccess,
  setStaffAccess: mocks.setStaffAccess,
  updateStaffProfile: mocks.updateStaffProfile,
}));

vi.mock("@/entities/catalogues/api/cataloguesApi", () => ({
  getContactKinds: mocks.getContactKinds,
}));

vi.mock("@/shared/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/api")>()),
  subscribeDataChanges: () => () => undefined,
}));

const directory = [
  {
    id: "staff-b",
    login: "teacher@example.test",
    firstName: "Анна",
    lastName: "Иванова",
    role: "teacher" as const,
    isBlocked: false,
    isArchived: false,
    participatesInScheduling: false,
    isListedOnLanding: false,
    contacts: [
      {
        id: "contact-phone",
        kindId: "phone-kind",
        kindName: "Мобильный",
        format: "phone" as const,
        value: "+79990000000",
        comment: "Рабочий",
        isPrimary: true,
      },
      {
        id: "contact-unsafe",
        kindId: "link-kind",
        kindName: "Сайт",
        format: "link" as const,
        value: "javascript:alert(1)",
        comment: null,
        isPrimary: true,
      },
    ],
  },
];
const selfDirectoryEntry = {
  id: "staff-a",
  login: "admin@example.test",
  firstName: null,
  lastName: null,
  role: "superuser" as const,
  isBlocked: false,
  isArchived: false,
  participatesInScheduling: true,
  isListedOnLanding: false,
  contacts: [],
};

function renderPage() {
  return render(pageTree());
}

function pageTree() {
  return (
    <MemoryRouter initialEntries={["/catalogues/users"]}>
      <UsersPage />
      <Notifications appearance="light" />
    </MemoryRouter>
  );
}

describe("UsersPage", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.role = "superuser";
    mocks.storageStatus = "locked";
    mocks.getStaffDirectory.mockResolvedValue(directory);
    mocks.getContactKinds.mockResolvedValue([
      {
        id: "phone-kind",
        name: "Мобильный",
        format: "phone",
        icon: "phone",
        isArchived: false,
        hasBeenUsed: true,
      },
    ]);
    mocks.inviteStaff.mockResolvedValue("A".repeat(64));
    mocks.resetStaffAccess.mockResolvedValue("B".repeat(64));
    mocks.setStaffAccess.mockResolvedValue(undefined);
    mocks.updateStaffProfile.mockResolvedValue(undefined);
    mocks.synchronizeIdentity.mockResolvedValue(undefined);
    mocks.request.mockImplementation(
      (send: (api: object, signal: AbortSignal) => unknown, signal?: AbortSignal) =>
        send({}, signal ?? new AbortController().signal),
    );
  });

  afterEach(cleanup);

  it("opens the selected employee schedule from the dataview row", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Рабочий график: Анна Иванова" }));

    const drawer = await screen.findByRole("dialog", { name: "График: Анна Иванова" });
    expect(within(drawer).getByText("График сотрудника staff-b")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Анна Иванова" })).toBeNull();
  });

  it("waits for local storage to open before loading and caching users", async () => {
    mocks.storageStatus = "checking";
    const view = renderPage();

    expect(mocks.getStaffDirectory).not.toHaveBeenCalled();
    expect(screen.queryByText("Данные не сохранены на устройстве")).toBeNull();

    mocks.storageStatus = "unlocked";
    view.rerender(pageTree());

    await screen.findByRole("button", { name: "Анна Иванова" });
    await waitFor(() =>
      expect(mocks.storagePut).toHaveBeenCalledWith(
        "server-cache:catalogues:users",
        expect.objectContaining({ schemaVersion: 1, value: directory }),
        "cache",
      ),
    );
    expect(mocks.getStaffDirectory).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Данные не сохранены на устройстве")).toBeNull();
  });

  it("opens a read-only card with every contact and switches to profile editing", async () => {
    const entry = directory[0];
    if (!entry) throw new Error("Staff fixture is missing");
    mocks.getStaffDirectory.mockResolvedValue([
      {
        ...entry,
        contacts: [
          ...entry.contacts,
          {
            id: "contact-secondary",
            kindId: "phone-kind",
            kindName: "Мобильный",
            format: "phone",
            value: "+79990000001",
            comment: "Дополнительный",
            isPrimary: false,
          },
        ],
      },
    ]);
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Анна Иванова" }));
    const card = await screen.findByRole("dialog", { name: "Анна Иванова" });
    expect(within(card).getByText("teacher@example.test")).toBeTruthy();
    expect(within(card).getByRole("link", { name: "+79990000000" }).getAttribute("href")).toBe(
      "tel:+79990000000",
    );
    expect(within(card).getByRole("link", { name: "+79990000001" }).getAttribute("href")).toBe(
      "tel:+79990000001",
    );
    expect(within(card).getByText("Дополнительный")).toBeTruthy();
    expect(within(card).getByText("Мобильный · основной")).toBeTruthy();
    expect(within(card).getByText("javascript:alert(1)").closest("a")).toBeNull();
    expect(within(card).queryByRole("textbox")).toBeNull();

    fireEvent.click(within(card).getByRole("button", { name: "Редактировать профиль" }));
    const editor = await screen.findByRole("dialog", { name: "Профиль сотрудника «Анна Иванова»" });
    expect(within(editor).getByRole("textbox", { name: "Имя" })).toBeTruthy();
    expect(mocks.updateStaffProfile).not.toHaveBeenCalled();
  });

  it("issues a recovery link for the selected administrator only after confirmation", async () => {
    mocks.getStaffDirectory.mockResolvedValue([{ ...directory[0], role: "administrator" }]);
    render(<PaperDrawerStackProvider>{pageTree()}</PaperDrawerStackProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Анна Иванова" }));
    const card = await screen.findByRole("dialog", { name: "Анна Иванова" });
    fireEvent.click(within(card).getByRole("button", { name: "Сбросить доступ" }));
    const drawer = await screen.findByRole("dialog", { name: "Сброс доступа" });
    expect(mocks.resetStaffAccess).not.toHaveBeenCalled();

    fireEvent.click(
      within(drawer).getByRole("button", { name: "Сбросить доступ и выдать ссылку" }),
    );
    const url = `${window.location.origin}/auth/recovery#recovery=${"B".repeat(64)}`;
    expect(await within(drawer).findByText(url)).toBeTruthy();
    expect(mocks.resetStaffAccess).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      "staff-b",
      expect.any(AbortSignal),
    );
    expect(mocks.inviteStaff).not.toHaveBeenCalled();

    const footerClose = within(drawer).getAllByRole("button", { name: "Закрыть" }).at(-1);
    if (!footerClose) throw new Error("Recovery drawer close button was not found");
    fireEvent.click(footerClose);
    await waitFor(() => expect(screen.queryByText(url)).toBeNull());
    expect(await screen.findByRole("dialog", { name: "Анна Иванова" })).toBeTruthy();
  });

  it("creates an invitation link in memory and clears it when the drawer closes", async () => {
    renderPage();
    await screen.findByRole("row", { name: /Анна Иванова/ });

    fireEvent.click(screen.getByRole("button", { name: "Пригласить сотрудника" }));
    const drawer = await screen.findByRole("dialog", { name: "Пригласить сотрудника" });
    fireEvent.click(within(drawer).getByRole("button", { name: "Создать приглашение" }));

    const invitation = await screen.findByText(
      `${window.location.origin}/auth/register#invitation=${"A".repeat(64)}`,
    );
    expect(mocks.inviteStaff).toHaveBeenCalledOnce();
    const closeButtons = within(drawer).getAllByRole("button", { name: "Закрыть" });
    const footerClose = closeButtons.at(-1);
    if (!footerClose) throw new Error("Invitation drawer close button was not found");
    fireEvent.click(footerClose);
    await waitFor(() => expect(screen.queryByText(invitation.textContent ?? "")).toBeNull());
  });

  it("does not expose a late invitation after the user's role is revoked", async () => {
    let resolveInvitation: ((challenge: string) => void) | undefined;
    mocks.inviteStaff.mockReturnValue(
      new Promise<string>((resolve) => {
        resolveInvitation = resolve;
      }),
    );
    const view = render(pageTree());
    await screen.findByRole("row", { name: /Анна Иванова/ });
    fireEvent.click(screen.getByRole("button", { name: "Пригласить сотрудника" }));
    const drawer = await screen.findByRole("dialog", { name: "Пригласить сотрудника" });
    fireEvent.click(within(drawer).getByRole("button", { name: "Создать приглашение" }));
    await waitFor(() => expect(mocks.inviteStaff).toHaveBeenCalledOnce());

    mocks.role = "teacher";
    view.rerender(pageTree());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => {
      resolveInvitation?.("B".repeat(64));
      await Promise.resolve();
    });

    mocks.role = "superuser";
    view.rerender(pageTree());
    await screen.findByRole("row", { name: /Анна Иванова/ });
    expect(screen.queryByText(new RegExp("B".repeat(64)))).toBeNull();
  });

  it("clears the busy state and reports an invitation failure", async () => {
    mocks.inviteStaff.mockRejectedValueOnce(new Error("Приглашение не создано."));
    renderPage();
    await screen.findByRole("row", { name: /Анна Иванова/ });
    fireEvent.click(screen.getByRole("button", { name: "Пригласить сотрудника" }));
    const drawer = await screen.findByRole("dialog", { name: "Пригласить сотрудника" });
    const createButton = within(drawer).getByRole("button", { name: "Создать приглашение" });
    fireEvent.click(createButton);

    await waitFor(() => expect(createButton).toHaveProperty("disabled", false));
    expect(await screen.findByText("Приглашение не создано.")).toBeTruthy();
  });

  it("blocks a selected employee from the anchored confirmation", async () => {
    renderPage();
    await screen.findByRole("row", { name: /Анна Иванова/ });
    fireEvent.click(screen.getByRole("button", { name: "Заблокировать Анна Иванова" }));

    const confirmation = await screen.findByRole("dialog", {
      name: "Заблокировать «Анна Иванова»?",
    });
    fireEvent.click(within(confirmation).getByRole("button", { name: "Заблокировать" }));

    await waitFor(() => expect(mocks.setStaffAccess).toHaveBeenCalledOnce());
    expect(mocks.setStaffAccess.mock.calls[0]?.[1]).toBe("staff-b");
    expect(
      await screen.findByText(
        "Доступ заблокирован. Проверьте будущие занятия и назначения курсов: они сохранены.",
      ),
    ).toBeTruthy();
  });

  it("prevents changing the current user's role or access", async () => {
    mocks.getStaffDirectory.mockResolvedValue([selfDirectoryEntry, ...directory]);
    renderPage();
    const ownRow = await screen.findByRole("row", { name: /admin@example.test/ });
    const accessButton = within(ownRow).getByRole("button", {
      name: "Заблокировать admin@example.test",
    });

    expect(accessButton).toHaveProperty("disabled", true);
    expect(accessButton.getAttribute("title")).toBeNull();
    fireEvent.click(accessButton);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(ownRow).queryByRole("button", { name: /Изменить роль/ })).toBeNull();
    fireEvent.click(
      within(ownRow).getByRole("button", {
        name: "Редактировать профиль admin@example.test",
      }),
    );
    const drawer = await screen.findByRole("dialog", {
      name: "Профиль сотрудника «admin@example.test»",
    });
    expect(within(drawer).getByRole("combobox", { name: "Роль сотрудника" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(within(drawer).getByRole("textbox", { name: "Имя" })).toHaveProperty("disabled", false);
    expect(mocks.setStaffAccess).not.toHaveBeenCalled();
  });

  it("saves the current user's profile online and refreshes the list", async () => {
    let currentEntry: StaffDirectoryEntry = { ...selfDirectoryEntry };
    mocks.getStaffDirectory.mockImplementation(async () => [currentEntry]);
    mocks.updateStaffProfile.mockImplementation(
      async (_api: unknown, staffId: string, profile: StaffProfileDraft) => {
        expect(staffId).toBe("staff-a");
        currentEntry = {
          ...currentEntry,
          firstName: profile.firstName,
          lastName: profile.lastName,
          contacts: profile.contacts.map((contact) => ({
            ...contact,
            kindName: "Мобильный",
            format: "phone" as const,
          })),
        };
      },
    );
    renderPage();
    const ownRow = await screen.findByRole("row", { name: /admin@example.test/ });
    fireEvent.click(
      within(ownRow).getByRole("button", {
        name: "Редактировать профиль admin@example.test",
      }),
    );
    const profileDrawer = await screen.findByRole("dialog", {
      name: "Профиль сотрудника «admin@example.test»",
    });
    fireEvent.change(within(profileDrawer).getByRole("textbox", { name: "Имя" }), {
      target: { value: "Мария" },
    });
    fireEvent.change(within(profileDrawer).getByRole("textbox", { name: "Фамилия" }), {
      target: { value: "Петрова" },
    });
    const addContact = within(profileDrawer).getByRole("button", { name: "Добавить контакт" });
    await waitFor(() => expect(addContact).toHaveProperty("disabled", false));
    fireEvent.click(addContact);
    fireEvent.change(within(profileDrawer).getByRole("textbox", { name: "Значение контакта 1" }), {
      target: { value: "+79992223344" },
    });
    fireEvent.click(within(profileDrawer).getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(mocks.updateStaffProfile).toHaveBeenCalledOnce());
    expect(mocks.updateStaffProfile.mock.calls[0]?.[2]).toEqual(
      expect.objectContaining({
        firstName: "Мария",
        lastName: "Петрова",
        contacts: [
          expect.objectContaining({
            kindId: "phone-kind",
            value: "+79992223344",
            isPrimary: true,
          }),
        ],
      }),
    );
    expect(await screen.findByRole("row", { name: /Мария Петрова/ })).toBeTruthy();
    expect(mocks.setStaffAccess).not.toHaveBeenCalled();
  });

  it("saves another user's role and name from the same form", async () => {
    mocks.getStaffDirectory.mockResolvedValue(
      directory.map((entry) => ({
        ...entry,
        contacts: entry.contacts.filter((contact) => contact.format === "phone"),
      })),
    );
    renderPage();
    await screen.findByRole("row", { name: /Анна Иванова/ });
    fireEvent.click(screen.getByRole("button", { name: "Редактировать профиль Анна Иванова" }));
    const drawer = await screen.findByRole("dialog", {
      name: "Профиль сотрудника «Анна Иванова»",
    });

    fireEvent.change(within(drawer).getByRole("textbox", { name: "Имя" }), {
      target: { value: "Мария" },
    });
    const roleField = within(drawer).getByRole("combobox", { name: "Роль сотрудника" });
    fireEvent.click(roleField);
    const option = await screen.findByRole("option", { name: "Администратор" });
    fireEvent.pointerDown(option, { pointerType: "mouse" });
    fireEvent.click(option);
    expect(roleField.textContent).toContain("Администратор");
    fireEvent.click(within(drawer).getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(mocks.updateStaffProfile).toHaveBeenCalledOnce());
    expect(mocks.updateStaffProfile.mock.calls[0]?.[1]).toBe("staff-b");
    expect(mocks.updateStaffProfile.mock.calls[0]?.[2]).toEqual(
      expect.objectContaining({ firstName: "Мария", role: "administrator" }),
    );
    expect(mocks.setStaffAccess).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows the full name, searches it, and exposes only safe primary contact actions", async () => {
    renderPage();
    const row = await screen.findByRole("row", { name: /Анна Иванова/ });

    fireEvent.change(screen.getByRole("searchbox", { name: "Поиск по имени или логину" }), {
      target: { value: "иванова" },
    });
    expect(screen.getByRole("row", { name: /Анна Иванова/ })).toBeTruthy();
    expect(
      within(row).getByRole("link", { name: "Мобильный: +79990000000" }).getAttribute("href"),
    ).toBe("tel:+79990000000");
    expect(within(row).queryByRole("link", { name: "Сайт: javascript:alert(1)" })).toBeNull();
  });

  it("opens a primary social contact with its selected icon and conversion", async () => {
    mocks.getStaffDirectory.mockResolvedValue([
      {
        ...directory[0],
        contacts: [
          {
            id: "contact-telegram",
            kindId: "telegram-kind",
            kindName: "Telegram",
            format: "link",
            icon: "phone",
            conversion: "telegram",
            value: "@someone",
            comment: null,
            isPrimary: true,
          },
        ],
      },
    ]);
    renderPage();

    const row = await screen.findByRole("row", { name: /Анна Иванова/ });
    const link = within(row).getByRole("link", { name: "Telegram: @someone" });

    expect(link.getAttribute("href")).toBe("https://t.me/someone");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.querySelector("svg.tabler-icon-phone")).not.toBeNull();
  });
});
