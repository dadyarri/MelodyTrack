import type { ContactIcon } from "@/shared/lib/contact-icons";
import { type ContactConversion, readContactConversion } from "@/shared/lib/contact-links";

export type { ContactIcon } from "@/shared/lib/contact-icons";
export type { ContactConversion } from "@/shared/lib/contact-links";

export type ContactFormat = "phone" | "email" | "link";

export interface ClientSource {
  id: string;
  name: string;
  isUsed: boolean;
  /** Missing only in offline records saved before source archival was introduced. */
  isArchived?: boolean;
}

export interface ExpenseCategory {
  id: string;
  name: string;
  isUsed: boolean;
  /** Missing only in offline records saved before category archival was introduced. */
  isArchived?: boolean;
}

export interface Room {
  id: string;
  name: string;
  comment: string | null;
  isUsed: boolean;
  isArchived: boolean;
}

export interface ServicePrice {
  effectiveFrom: string;
  amount: number;
}

export interface ServiceCatalogueEntry {
  id: string;
  name: string;
  publicName: string | null;
  durationMinutes: number;
  isConsultation: boolean;
  isArchived: boolean;
  canArchive?: boolean;
  archiveBlockedReason?: string;
  revision: number;
  prices: ServicePrice[];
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
    link: ["link", "telegram", "vk", "whatsapp", "instagram", "viber", "max"],
  };
  return compatibleConversions[format].includes(readContactConversion(conversion, format));
}
