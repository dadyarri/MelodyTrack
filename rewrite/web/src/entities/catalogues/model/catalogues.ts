import type { ContactIcon } from "@/shared/lib/contact-icons";
import { type ContactConversion, readContactConversion } from "@/shared/lib/contact-links";

export type { ContactIcon } from "@/shared/lib/contact-icons";
export type { ContactConversion } from "@/shared/lib/contact-links";

export type ContactFormat = "phone" | "email" | "link";

export interface ClientSource {
  id: string;
  name: string;
  isUsed: boolean;
}

export interface ExpenseCategory {
  id: string;
  name: string;
  isUsed: boolean;
}

export interface ContactKind {
  id: string;
  name: string;
  format: ContactFormat;
  conversion: ContactConversion;
  icon: ContactIcon;
  isArchived: boolean;
  hasBeenUsed: boolean;
}

export function isContactConversionCompatible(
  format: ContactFormat,
  conversion: ContactConversion,
): boolean {
  const compatibleConversions: Record<ContactFormat, readonly ContactConversion[]> = {
    phone: ["phone", "telegram", "whatsapp", "viber"],
    email: ["email"],
    link: ["link", "telegram", "vk", "whatsapp", "instagram", "viber"],
  };
  return compatibleConversions[format].includes(readContactConversion(conversion, format));
}
