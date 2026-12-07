import { describe, expect, it } from "vitest";
import type { Vacation } from "@/entities/vacations";
import {
  overlappingVacations,
  vacationInstant,
  vacationPeriod,
  vacationWallTime,
} from "./vacationPreview";

const vacation = (overrides: Partial<Vacation> = {}): Vacation => ({
  id: "vacation-1",
  subjectType: "staff",
  subjectId: "staff-1",
  startsAt: "2027-03-01T06:00:00.000Z",
  endsAt: "2027-03-01T07:00:00.000Z",
  comment: null,
  revision: 1,
  isDeleted: false,
  ...overrides,
});

describe("vacation date preview", () => {
  it("converts Moscow wall time to an instant and back without browser-local time", () => {
    const instant = vacationInstant("2027-03-01T09:15");
    expect(instant).toBe("2027-03-01T06:15:00.000Z");
    if (!instant) throw new Error("Expected a valid Moscow instant.");
    expect(vacationWallTime(instant)).toBe("2027-03-01T09:15");
  });

  it.each([
    "2027-02-29T09:00",
    "2027-04-31T09:00",
    "2027-03-01T24:00",
    "2027-03-01T09:60",
    "2027-03-01 09:00",
  ])("rejects invalid wall-clock input %s", (value) => {
    expect(vacationInstant(value)).toBeNull();
  });

  it("treats vacation ranges as half-open and ignores deleted, target, and other-subject entries", () => {
    const candidates = [
      vacation({
        id: "touches-start",
        startsAt: "2027-03-01T05:00:00Z",
        endsAt: "2027-03-01T06:00:00Z",
      }),
      vacation({ id: "overlap", startsAt: "2027-03-01T05:59:00Z", endsAt: "2027-03-01T06:30:00Z" }),
      vacation({
        id: "touches-end",
        startsAt: "2027-03-01T07:00:00Z",
        endsAt: "2027-03-01T08:00:00Z",
      }),
      vacation({ id: "deleted", isDeleted: true }),
      vacation({ id: "other-subject", subjectId: "staff-2" }),
      vacation({ id: "current-target" }),
    ];

    expect(
      overlappingVacations(
        candidates,
        "2027-03-01T06:00:00Z",
        "2027-03-01T07:00:00Z",
        "staff-1",
        "current-target",
      ).map((item) => item.id),
    ).toEqual(["overlap"]);
  });

  it.each([
    ["not-a-date", "2027-03-01T07:00:00Z"],
    ["2027-03-01T07:00:00Z", "2027-03-01T07:00:00Z"],
    ["2027-03-01T08:00:00Z", "2027-03-01T07:00:00Z"],
  ])("fails closed for invalid preview range %s — %s", (startsAt, endsAt) => {
    expect(() => overlappingVacations([], startsAt, endsAt, "staff-1")).toThrow(RangeError);
  });

  it("formats vacation periods in Moscow time", () => {
    const label = vacationPeriod(vacation());
    expect(label).toContain("09:00");
    expect(label).toContain("10:00");
  });
});
