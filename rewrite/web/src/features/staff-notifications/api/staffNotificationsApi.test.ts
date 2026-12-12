import { describe, expect, it } from "vitest";
import { readStaffNotifications } from "./staffNotificationsApi";

describe("schedule request notifications", () => {
  it("reads a new request with the employee and request identifiers used for navigation", () => {
    const notification = {
      id: "019a2c63-8c00-7000-8000-000000000701",
      eventKind: "workingScheduleRequestCreated",
      subjectId: "019a2c63-8c00-7000-8000-000000000702",
      relatedId: "019a2c63-8c00-7000-8000-000000000703",
      createdAt: "2026-12-11T15:00:00.000Z",
    };

    expect(readStaffNotifications([notification])).toEqual([notification]);
  });
});
