import { invalidResponse } from "@/shared/api";

export const contactConversions = [
  "phone",
  "email",
  "link",
  "telegram",
  "vk",
  "whatsapp",
  "instagram",
  "viber",
  "max",
] as const;

export type ContactConversion = (typeof contactConversions)[number];
type ContactFormat = "phone" | "email" | "link";

export function readContactConversion(value: unknown, format: ContactFormat): ContactConversion {
  if (value === undefined) return format;
  if (typeof value !== "string" || !contactConversions.some((rule) => rule === value)) {
    throw invalidResponse("contacts.conversion");
  }
  return value as ContactConversion;
}

export function normalizeContactPhone(value: string): string | undefined {
  const raw = value.trim();
  if (!/^\+?[0-9\s().-]+$/.test(raw)) return undefined;
  const digits = raw.replace(/[^0-9]/g, "");
  if (raw.startsWith("+")) return /^[1-9][0-9]{0,14}$/.test(digits) ? `+${digits}` : undefined;
  return digits.length === 11 && digits.startsWith("8") ? `+7${digits.slice(1)}` : undefined;
}

export function resolveContactHref(
  format: ContactFormat,
  conversion: ContactConversion,
  value: string,
): string | undefined {
  const raw = value.trim();
  if (format === "email") {
    return conversion === "email" && /^[^\s@]+@[^\s@]+$/.test(raw)
      ? `mailto:${encodeURIComponent(raw)}`
      : undefined;
  }
  if (format === "link") {
    if (conversion === "viber" && /^viber:\/\/chat\?number=%2B[1-9][0-9]{0,14}$/.test(raw))
      return raw;
    try {
      const url = new URL(raw);
      if (url.protocol === "https:" || url.protocol === "http:") return url.href;
    } catch {
      // A shorthand is handled by its explicit conversion rule below.
    }
  }
  const phone = normalizeContactPhone(raw);
  if (phone) {
    if (conversion === "phone" && format === "phone") return `tel:${phone}`;
    if (conversion === "telegram") return `https://t.me/${phone}`;
    if (conversion === "whatsapp") return `https://wa.me/${phone.slice(1)}`;
    if (conversion === "viber") return `viber://chat?number=${encodeURIComponent(phone)}`;
  }
  if (format !== "link") return undefined;
  if (conversion === "telegram" && /^@[A-Za-z0-9_]{1,32}$/.test(raw))
    return `https://t.me/${raw.slice(1)}`;
  if (conversion === "vk" && /^@[A-Za-z0-9_.]{1,64}$/.test(raw))
    return `https://vk.ru/${raw.slice(1)}`;
  if (conversion === "max" && /^@[A-Za-z0-9_]+$/.test(raw)) return `https://max.ru/${raw.slice(1)}`;
  if (
    conversion === "instagram" &&
    /^@[A-Za-z0-9_](?:[A-Za-z0-9_.]{0,28}[A-Za-z0-9_])?$/.test(raw) &&
    !raw.includes("..")
  )
    return `https://instagram.com/${raw.slice(1)}`;
  return undefined;
}

export function contactHref(contact: {
  format: ContactFormat;
  conversion?: ContactConversion;
  value: string;
}): string | undefined {
  return resolveContactHref(
    contact.format,
    readContactConversion(contact.conversion, contact.format),
    contact.value,
  );
}

export function normalizeContactValue(
  format: ContactFormat,
  conversion: ContactConversion | undefined,
  value: string,
): string | undefined {
  if (format === "phone") return normalizeContactPhone(value);
  if (format === "email") return /^[^\s@]+@[^\s@]+$/.test(value.trim()) ? value.trim() : undefined;
  return resolveContactHref(format, readContactConversion(conversion, format), value);
}

export function contactValuePlaceholder(
  format: ContactFormat,
  conversion?: ContactConversion,
): string {
  switch (readContactConversion(conversion, format)) {
    case "telegram":
      return format === "phone" ? "+7 900 123-45-67" : "@username, +7 900 123-45-67 или ссылка";
    case "vk":
    case "instagram":
    case "max":
      return "@username или ссылка";
    case "phone":
    case "whatsapp":
    case "viber":
      return "+7 900 123-45-67";
    case "email":
      return "name@example.com";
    case "link":
      return "https://…";
  }
}
