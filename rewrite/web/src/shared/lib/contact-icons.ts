import { invalidResponse } from "@/shared/api";

export const contactIcons = [
  "telegram",
  "vk",
  "whatsapp",
  "instagram",
  "phone",
  "mail",
  "viber",
  "link",
  "message",
  "max",
] as const;

export type ContactIcon = (typeof contactIcons)[number];

export function readContactIcon(value: unknown, format: "phone" | "email" | "link"): ContactIcon {
  if (value === undefined) return format === "email" ? "mail" : format;
  if (typeof value !== "string" || !contactIcons.some((icon) => icon === value)) {
    throw invalidResponse("contacts.icon");
  }
  return value as ContactIcon;
}
