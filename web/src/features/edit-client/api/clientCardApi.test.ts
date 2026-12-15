import { describe, expect, it } from "vitest";
import { readCard } from "./clientCardApi";

const card = {
  id: "client-a",
  firstName: "Анна",
  lastName: "Тестова",
  isArchived: false,
  createdAt: "2026-10-10T22:00:00Z",
  contacts: [
    {
      id: "contact-a",
      kindId: "kind-a",
      kindName: "Telegram",
      format: "link",
      value: "https://t.me/example",
      isPrimary: true,
      icon: "telegram",
      conversion: "telegram",
    },
  ],
};

describe("client card response", () => {
  it("preserves the contact kind icon in the loaded card", () => {
    expect(readCard(card).contacts[0]?.icon).toBe("telegram");
    expect(readCard(card).contacts[0]?.conversion).toBe("telegram");
  });

  it("rejects an unknown conversion in a contact card", () => {
    expect(() =>
      readCard({
        ...card,
        contacts: [{ ...card.contacts[0], conversion: "unknown" }],
      }),
    ).toThrow();
  });

  it("keeps old cached cards readable with a format icon", () => {
    expect(
      readCard({
        ...card,
        contacts: [{ ...card.contacts[0], icon: undefined }],
      }).contacts[0]?.icon,
    ).toBe("link");
  });

  it("rejects unknown explicit icons instead of silently replacing them", () => {
    expect(() =>
      readCard({
        ...card,
        contacts: [{ ...card.contacts[0], icon: "unknown" }],
      }),
    ).toThrow();
  });
});
