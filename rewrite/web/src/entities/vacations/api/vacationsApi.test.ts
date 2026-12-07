import { JsonParseNode } from "@microsoft/kiota-serialization-json";
import { describe, expect, it, vi } from "vitest";
import { createVacationHistoryEntryFromDiscriminatorValue } from "@/shared/api/generated/models";
import {
  approveVacationRequest,
  createVacation,
  readVacationHistory,
  readVacationRequest,
} from "./vacationsApi";

describe("vacation response parsing", () => {
  it("reads the history author and name after generated Kiota deserialization", () => {
    const staffId = "019a2c63-8c00-7000-8000-000000000102";
    const entry = new JsonParseNode({
      sequence: 1,
      commandId: "019a2c63-8c00-7000-8000-000000000104",
      actorId: { value: staffId },
      actorName: "Тестовый Согласующий",
      action: "request-rejected",
      at: "2026-12-01T08:00:00Z",
      beforePeriod: null,
      afterPeriod: null,
      comment: null,
      decisionComment: "Синтетическое решение",
    }).getObjectValue(createVacationHistoryEntryFromDiscriminatorValue);

    expect(readVacationHistory(entry)).toMatchObject({
      actorId: staffId,
      actorName: "Тестовый Согласующий",
      beforePeriod: null,
      afterPeriod: null,
    });
  });

  it("maps nullable Kiota history periods, including an empty nullable object", () => {
    const history = readVacationHistory({
      sequence: 1,
      commandId: "command-1",
      actorId: { value: "staff-1" },
      actorName: "Тестовый Сотрудник",
      action: "created",
      at: "2026-12-01T08:00:00Z",
      beforePeriod: {},
      afterPeriod: {
        startsAt: "2026-12-10T06:00:00Z",
        endsAt: "2026-12-10T07:00:00Z",
      },
      comment: null,
      decisionComment: null,
    });

    expect(history.beforePeriod).toBeNull();
    expect(history.actorName).toBe("Тестовый Сотрудник");
    expect(history.afterPeriod).toEqual({
      startsAt: "2026-12-10T06:00:00.000Z",
      endsAt: "2026-12-10T07:00:00.000Z",
    });
    expect(
      readVacationHistory({
        sequence: 2,
        commandId: "command-2",
        actorId: "staff-1",
        action: "deleted",
        at: "2026-12-02T08:00:00Z",
        beforePeriod: null,
        afterPeriod: null,
        comment: null,
        decisionComment: null,
      }),
    ).toMatchObject({ beforePeriod: null, afterPeriod: null });
  });

  it.each(["2026-02-30T06:00:00Z", "2026-12-01", "not-a-date"])(
    "rejects malformed history timestamps: %s",
    (at) => {
      expect(() =>
        readVacationHistory({
          sequence: 1,
          commandId: "command-1",
          actorId: "staff-1",
          action: "created",
          at,
          beforePeriod: null,
          afterPeriod: null,
          comment: null,
          decisionComment: null,
        }),
      ).toThrow();
    },
  );

  it("rejects partial or empty history periods that are not represented as null", () => {
    expect(() =>
      readVacationHistory({
        sequence: 1,
        commandId: "command-1",
        actorId: "staff-1",
        action: "changed",
        at: "2026-12-01T08:00:00Z",
        beforePeriod: { startsAt: "2026-12-10T06:00:00Z" },
        afterPeriod: null,
        comment: null,
        decisionComment: null,
      }),
    ).toThrow();
  });

  it("rejects unknown request states instead of treating them as actionable", () => {
    expect(() =>
      readVacationRequest({
        id: "request-1",
        authorId: "staff-1",
        state: "cancelled",
        startsAt: "2026-12-10T06:00:00Z",
        endsAt: "2026-12-10T07:00:00Z",
        targetVacationId: null,
        isDeletion: false,
        comment: "Заявка",
        decisionComment: null,
        resultVacationId: null,
        revision: 1,
      }),
    ).toThrow();
  });
});

describe("vacation command adapter", () => {
  it("sends explicit create identifiers, Moscow instants, and the selected subject kind", async () => {
    const post = vi.fn().mockResolvedValue(undefined);
    const api = { vacations: { post } } as never;
    const signal = new AbortController().signal;

    await createVacation(api, signal, {
      commandId: "command-1",
      id: "vacation-1",
      subject: { type: "staff", id: "staff-1" },
      startsAt: "2026-12-10T06:00:00Z",
      endsAt: "2026-12-10T07:00:00Z",
      comment: "Согласовано",
    });

    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]?.[0]).toMatchObject({
      commandId: "command-1",
      id: "vacation-1",
      clientId: null,
      staffId: "staff-1",
      startsAt: new Date("2026-12-10T06:00:00Z"),
      endsAt: new Date("2026-12-10T07:00:00Z"),
      comment: "Согласовано",
    });
    expect(post.mock.calls[0]?.[1]).toMatchObject({ options: expect.any(Array) });
  });

  it("sends approval with the caller supplied revision and chosen vacation id", async () => {
    const post = vi.fn().mockResolvedValue(undefined);
    const api = {
      vacationRequests: { byId: vi.fn(() => ({ approve: { post } })) },
    } as never;

    await approveVacationRequest(api, new AbortController().signal, "request-1", {
      commandId: "command-2",
      expectedRevision: 3,
      vacationId: "vacation-2",
    });

    expect(post.mock.calls[0]?.[0]).toEqual({
      commandId: "command-2",
      expectedRevision: 3,
      vacationId: "vacation-2",
    });
  });
});
