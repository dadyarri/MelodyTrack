import { describe, expect, it } from "vitest";
import { projectStaffEntries, readStaffDirectory } from "./users";

const entries = [
  {
    id: "1",
    login: "zoya",
    firstName: "Зоя",
    lastName: "Миронова",
    role: "teacher" as const,
    isBlocked: false,
    isArchived: false,
    participatesInScheduling: false,
    isListedOnLanding: true,
    contacts: [],
  },
  {
    id: "2",
    login: "admin",
    firstName: null,
    lastName: null,
    role: "administrator" as const,
    isBlocked: true,
    isArchived: false,
    participatesInScheduling: true,
    isListedOnLanding: false,
    contacts: [],
  },
];

describe("staff directory projection", () => {
  it("keeps independent conversion and icon metadata for contact actions", () => {
    const staff = readStaffDirectory([
      {
        ...entries[0],
        contacts: [
          {
            id: "contact-a",
            kindId: "kind-a",
            kindName: "Рабочий Telegram",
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

    expect(staff[0]?.contacts[0]).toMatchObject({
      icon: "phone",
      conversion: "telegram",
      value: "@someone",
    });
  });

  it("filters by login, full name, and applies the selected sort", () => {
    expect(
      projectStaffEntries(entries, "Zoy", [{ key: "login", direction: "asc" }]).map(
        (entry) => entry.id,
      ),
    ).toEqual(["1"]);

    expect(
      projectStaffEntries(entries, "Зоя Миронова", [{ key: "login", direction: "asc" }]).map(
        (entry) => entry.id,
      ),
    ).toEqual(["1"]);

    expect(
      projectStaffEntries(entries, "", [{ key: "state", direction: "asc" }]).map(
        (entry) => entry.id,
      ),
    ).toEqual(["1", "2"]);

    expect(
      projectStaffEntries(entries, "", [{ key: "state", direction: "desc" }]).map(
        (entry) => entry.id,
      ),
    ).toEqual(["2", "1"]);
  });

  it("rejects malformed directory data before it enters the cache", () => {
    expect(() => readStaffDirectory([{ ...entries[0], role: "Teacher" }])).toThrow(
      "Не удалось прочитать список сотрудников.",
    );
  });
});
