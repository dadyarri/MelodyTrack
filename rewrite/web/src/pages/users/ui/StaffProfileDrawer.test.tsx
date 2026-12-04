import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StaffProfileDrawer } from "./StaffProfileDrawer";

const staff = {
  id: "staff-1",
  login: "teacher@example.test",
  firstName: "Анна",
  lastName: "Иванова",
  role: "teacher" as const,
  isBlocked: false,
  isArchived: false,
  participatesInScheduling: true,
  isListedOnLanding: true,
  contacts: [
    {
      id: "contact-1",
      kindId: "phone-kind",
      kindName: "Мобильный",
      format: "phone" as const,
      value: "+79990000000",
      comment: null,
      isPrimary: true,
    },
    {
      id: "contact-2",
      kindId: "phone-kind",
      kindName: "Рабочий",
      format: "phone" as const,
      value: "+79991111111",
      comment: null,
      isPrimary: false,
    },
  ],
};
const kinds = [
  {
    id: "phone-kind",
    name: "Телефон",
    format: "phone" as const,
    icon: "phone" as const,
    conversion: "phone" as const,
    isArchived: false,
    hasBeenUsed: true,
  },
];

describe("StaffProfileDrawer", () => {
  afterEach(cleanup);

  it("edits the name and chooses one primary contact per kind", () => {
    const onSave = vi.fn();
    render(
      <StaffProfileDrawer
        staff={staff}
        contactKinds={kinds}
        open
        saving={false}
        roleDisabled={false}
        onClose={() => {}}
        onSave={onSave}
      />,
    );

    fireEvent.change(screen.getByRole("textbox", { name: "Имя" }), { target: { value: "Мария" } });
    const primaryChoices = screen.getAllByLabelText("Основной", { selector: "input" });
    const secondContact = primaryChoices[1];
    if (!secondContact) throw new Error("Second primary-contact radio was not rendered");
    fireEvent.click(secondContact);
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ firstName: "Мария" }));
    const saved = onSave.mock.calls[0]?.[0];
    expect(saved.contacts.map((contact: { isPrimary: boolean }) => contact.isPrimary)).toEqual([
      false,
      true,
    ]);
  });

  it("requires each contact to have a value before saving", () => {
    const onSave = vi.fn();
    const contact = staff.contacts[0];
    if (!contact) throw new Error("Contact fixture was not found");
    render(
      <StaffProfileDrawer
        staff={{ ...staff, contacts: [{ ...contact, value: "" }] }}
        contactKinds={kinds}
        open
        saving={false}
        roleDisabled={false}
        onClose={() => {}}
        onSave={onSave}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("укажите значение");
  });

  it("allows saving a profile without contacts", () => {
    const onSave = vi.fn();
    render(
      <StaffProfileDrawer
        staff={{ ...staff, contacts: [] }}
        contactKinds={kinds}
        open
        saving={false}
        roleDisabled={false}
        onClose={() => {}}
        onSave={onSave}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(onSave).toHaveBeenCalledWith({
      role: "teacher",
      firstName: "Анна",
      lastName: "Иванова",
      participatesInScheduling: true,
      isListedOnLanding: true,
      contacts: [],
    });
  });

  it("saves changes to scheduling participation", () => {
    const onSave = vi.fn();
    render(
      <StaffProfileDrawer
        staff={staff}
        contactKinds={kinds}
        open
        saving={false}
        roleDisabled={false}
        onClose={() => {}}
        onSave={onSave}
      />,
    );

    fireEvent.click(screen.getByRole("checkbox", { name: "Участвует в расписании" }));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ participatesInScheduling: false, isListedOnLanding: true }),
    );
  });

  it("changes landing visibility independently of scheduling participation", () => {
    const onSave = vi.fn();
    render(
      <StaffProfileDrawer
        staff={staff}
        contactKinds={kinds}
        open
        saving={false}
        roleDisabled={false}
        onClose={() => {}}
        onSave={onSave}
      />,
    );

    fireEvent.click(screen.getByRole("checkbox", { name: "Показывать на лендинге" }));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ participatesInScheduling: true, isListedOnLanding: false }),
    );
  });
});
