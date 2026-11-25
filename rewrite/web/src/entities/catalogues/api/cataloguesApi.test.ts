import { describe, expect, it } from "vitest";
import { readContactKinds } from "./cataloguesApi";

describe("readContactKinds", () => {
  it("defaults missing legacy icons and conversions from format and rejects unknown values", () => {
    const entries = ["phone", "email", "link"].map((format, index) => ({
      id: `20000000-0000-4000-8000-00000000000${index + 1}`,
      name: format,
      format,
      isArchived: false,
      hasBeenUsed: false,
    }));

    expect(readContactKinds(entries).map(({ icon, conversion }) => [icon, conversion])).toEqual([
      ["phone", "phone"],
      ["mail", "email"],
      ["link", "link"],
    ]);
    expect(() => readContactKinds([{ ...entries[0], icon: "unknown" }])).toThrow();
    expect(() => readContactKinds([{ ...entries[0], conversion: "sms" }])).toThrow();
    expect(() => readContactKinds([{ ...entries[1], conversion: "phone" }])).toThrow();
  });
});
