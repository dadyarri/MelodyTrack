import { describe, expect, it } from "vitest";
import {
  contactHref,
  normalizeContactValue,
  readContactConversion,
  resolveContactHref,
} from "./contact-links";

describe("Contact links", () => {
  it("normalizes shorthand to the base format before saving", () => {
    expect(normalizeContactValue("link", "telegram", "@someone")).toBe("https://t.me/someone");
    expect(normalizeContactValue("phone", "whatsapp", "8 (900) 123-45-67")).toBe("+79001234567");
    expect(normalizeContactValue("email", "email", " someone@example.test ")).toBe(
      "someone@example.test",
    );
    expect(normalizeContactValue("link", "viber", "viber://chat?number=%2B79001234567")).toBe(
      "viber://chat?number=%2B79001234567",
    );
    expect(normalizeContactValue("phone", "phone", "9001234567")).toBeUndefined();
  });
  it.each([
    ["telegram", "@someone", "https://t.me/someone"],
    ["vk", "@id12345", "https://vk.ru/id12345"],
    ["max", "@someone_bot", "https://max.ru/someone_bot"],
    ["instagram", "@some.one", "https://instagram.com/some.one"],
    ["telegram", "+44 (20) 1234-5678", "https://t.me/+442012345678"],
    ["whatsapp", "8 (900) 123-45-67", "https://wa.me/79001234567"],
    ["viber", "+7 900 123-45-67", "viber://chat?number=%2B79001234567"],
  ] as const)("converts %s input %s into a contact link", (conversion, value, expected) => {
    expect(resolveContactHref("link", conversion, value)).toBe(expected);
  });

  it.each(["9001234567", "79001234567", "+01234567", "+7+9001234567", "8-call-9001234567"])(
    "does not guess the country or discard invalid characters in %s",
    (value) => {
      expect(resolveContactHref("link", "whatsapp", value)).toBeUndefined();
    },
  );

  it.each(["javascript:alert(1)", "data:text/html,test", "@someone/other", "@someone?x=1"])(
    "does not turn unsafe input %s into a link",
    (value) => {
      expect(resolveContactHref("link", "telegram", value)).toBeUndefined();
    },
  );

  it("normalizes MAX handles and preserves full links without converting phone numbers", () => {
    expect(normalizeContactValue("link", "max", " @someone_bot ")).toBe(
      "https://max.ru/someone_bot",
    );
    expect(normalizeContactValue("link", "max", "https://max.ru/u/profile")).toBe(
      "https://max.ru/u/profile",
    );
    for (const value of ["+79001234567", "@someone/other", "@someone?x=1", "@", "@some one"])
      expect(normalizeContactValue("link", "max", value)).toBeUndefined();
  });

  it("preserves a full URL and the original contact value", () => {
    const contact = {
      format: "link" as const,
      conversion: "telegram" as const,
      value: "https://example.test/profile?q=1#contact",
    };

    expect(contactHref(contact)).toBe(contact.value);
    expect(contact.value).toBe("https://example.test/profile?q=1#contact");
  });

  it("uses format defaults for historical contacts without conversion metadata", () => {
    expect(contactHref({ format: "phone", value: "8 (900) 123-45-67" })).toBe("tel:+79001234567");
    expect(contactHref({ format: "email", value: "mail+tag@example.test" })).toBe(
      "mailto:mail%2Btag%40example.test",
    );
    expect(contactHref({ format: "link", value: "@someone" })).toBeUndefined();
  });

  it("keeps a phone format from accepting a username", () => {
    expect(resolveContactHref("phone", "telegram", "@someone")).toBeUndefined();
  });

  it("rejects an unknown explicit conversion instead of treating it as a default", () => {
    expect(readContactConversion(undefined, "link")).toBe("link");
    expect(() => readContactConversion("unknown", "link")).toThrow();
    expect(() => readContactConversion(null, "link")).toThrow();
  });
});
