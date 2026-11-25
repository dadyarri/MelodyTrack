import { describe, expect, it } from "vitest";
import { contactIcons, readContactIcon } from "./contact-icons";

describe("contact icon", () => {
  it.each(contactIcons)("preserves the chosen %s icon independently of the format", (icon) => {
    expect(readContactIcon(icon, "phone")).toBe(icon);
    expect(readContactIcon(icon, "email")).toBe(icon);
    expect(readContactIcon(icon, "link")).toBe(icon);
  });

  it("reads old cached contacts using the format icon", () => {
    expect(readContactIcon(undefined, "phone")).toBe("phone");
    expect(readContactIcon(undefined, "email")).toBe("mail");
    expect(readContactIcon(undefined, "link")).toBe("link");
  });

  it.each([null, "unknown", "", 1, {}])("rejects the invalid explicit icon %j", (icon) => {
    expect(() => readContactIcon(icon, "link")).toThrow();
  });
});
