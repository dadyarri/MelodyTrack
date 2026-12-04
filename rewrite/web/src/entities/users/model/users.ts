import { type ContactIcon, readContactIcon } from "@/shared/lib/contact-icons";
import { type ContactConversion, readContactConversion } from "@/shared/lib/contact-links";

export type StaffRole = "superuser" | "administrator" | "teacher";

export type StaffContact = {
  id: string;
  kindId: string;
  kindName: string;
  format: "phone" | "email" | "link";
  icon?: ContactIcon;
  conversion?: ContactConversion;
  value: string;
  comment: string | null;
  isPrimary: boolean;
};

export interface StaffDirectoryEntry {
  id: string;
  login: string;
  firstName: string | null;
  lastName: string | null;
  role: StaffRole;
  isBlocked: boolean;
  isArchived: boolean;
  participatesInScheduling: boolean;
  isListedOnLanding: boolean;
  contacts: StaffContact[];
}

export function staffDisplayName(staff: {
  firstName?: string | null;
  lastName?: string | null;
  login: string;
}) {
  return staff.firstName && staff.lastName ? `${staff.firstName} ${staff.lastName}` : staff.login;
}

export const staffRoles: { value: StaffRole; label: string }[] = [
  { value: "teacher", label: "Преподаватель" },
  { value: "administrator", label: "Администратор" },
  { value: "superuser", label: "Суперпользователь" },
];

export function roleLabel(role: StaffRole): string {
  return staffRoles.find((option) => option.value === role)?.label ?? role;
}

export function projectStaffEntries(
  entries: readonly StaffDirectoryEntry[],
  search: string,
  sort: readonly { key: string; direction: "asc" | "desc" }[],
): StaffDirectoryEntry[] {
  const query = search.trim().toLocaleLowerCase("ru");
  return entries
    .filter((entry) =>
      [entry.login, entry.firstName, entry.lastName, staffDisplayName(entry)]
        .filter((value): value is string => value !== null)
        .some((value) => value.toLocaleLowerCase("ru").includes(query)),
    )
    .slice()
    .sort((left, right) => {
      for (const field of sort) {
        const value = (entry: StaffDirectoryEntry) =>
          field.key === "role"
            ? roleLabel(entry.role)
            : field.key === "state"
              ? entry.isBlocked
                ? "Заблокирован"
                : "Активен"
              : field.key === "login"
                ? staffDisplayName(entry)
                : entry.login;
        const comparison = value(left).localeCompare(value(right), "ru", { numeric: true });
        if (comparison) return field.direction === "asc" ? comparison : -comparison;
      }
      return 0;
    });
}

export function readStaffDirectory(value: unknown): StaffDirectoryEntry[] {
  if (!Array.isArray(value) || value.length > 100_000)
    throw new Error("Не удалось прочитать список сотрудников.");
  return value.map((entry) => {
    const record = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : null;
    if (
      !record ||
      typeof record.id !== "string" ||
      typeof record.login !== "string" ||
      (record.firstName !== undefined &&
        record.firstName !== null &&
        typeof record.firstName !== "string") ||
      (record.lastName !== undefined &&
        record.lastName !== null &&
        typeof record.lastName !== "string") ||
      typeof record.role !== "string" ||
      !["superuser", "administrator", "teacher"].includes(record.role) ||
      typeof record.isBlocked !== "boolean" ||
      typeof record.isArchived !== "boolean" ||
      typeof record.participatesInScheduling !== "boolean" ||
      typeof record.isListedOnLanding !== "boolean"
    ) {
      throw new Error("Не удалось прочитать список сотрудников.");
    }
    const contacts = record.contacts === undefined ? [] : record.contacts;
    if (!Array.isArray(contacts)) throw new Error("Не удалось прочитать список сотрудников.");
    return {
      id: record.id,
      login: record.login,
      firstName: typeof record.firstName === "string" ? record.firstName : null,
      lastName: typeof record.lastName === "string" ? record.lastName : null,
      role: record.role as StaffRole,
      isBlocked: record.isBlocked,
      isArchived: record.isArchived,
      participatesInScheduling: record.participatesInScheduling,
      isListedOnLanding: record.isListedOnLanding,
      contacts: contacts.map((contact: unknown): StaffContact => {
        const item =
          contact && typeof contact === "object" ? (contact as Record<string, unknown>) : null;
        if (
          !item ||
          typeof item.id !== "string" ||
          typeof item.kindId !== "string" ||
          typeof item.kindName !== "string" ||
          (item.format !== "phone" && item.format !== "email" && item.format !== "link") ||
          typeof item.value !== "string" ||
          (item.comment !== null &&
            item.comment !== undefined &&
            typeof item.comment !== "string") ||
          typeof item.isPrimary !== "boolean"
        )
          throw new Error("Не удалось прочитать список сотрудников.");
        return {
          id: item.id,
          kindId: item.kindId,
          kindName: item.kindName,
          format: item.format,
          icon: readContactIcon(item.icon, item.format),
          conversion: readContactConversion(item.conversion, item.format),
          value: item.value,
          comment: typeof item.comment === "string" ? item.comment : null,
          isPrimary: item.isPrimary,
        };
      }),
    };
  });
}
