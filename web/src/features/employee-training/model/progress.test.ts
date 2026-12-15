import { describe, expect, it } from "vitest";
import { createProgress, mergeTrainingProgress, readProgress } from "./progress";

describe("employee guide progress", () => {
  it("starts a new account with an incomplete guide", () => {
    expect(createProgress("staff-a").guide).toEqual({
      version: 1,
      completed: false,
      deferred: false,
      step: 0,
    });
  });

  it("does not treat the old demo exercise completion as completing the guide", () => {
    const oldProgress = {
      schemaVersion: 1,
      materialVersion: 1,
      staffId: "staff-a",
      demoStep: "completed",
      articleRead: true,
      deferred: true,
      clientDirectory: { version: 1, completed: true, deferred: true },
    };

    expect(readProgress(oldProgress, "staff-a").guide).toEqual({
      version: 1,
      completed: false,
      deferred: false,
      step: 0,
    });
  });

  it("rejects progress belonging to another account", () => {
    expect(() => readProgress(createProgress("staff-a"), "staff-b")).toThrow();
  });

  it("rejects future material formats instead of replacing saved progress", () => {
    const future = { ...createProgress("staff-a"), materialVersion: 2 };

    expect(() => readProgress(future, "staff-a")).toThrow();
  });

  it("keeps completion, deferral, and the furthest step across stale writes", () => {
    const latest = {
      ...createProgress("staff-a"),
      guide: { version: 1 as const, completed: true, deferred: true, step: 4 },
    };

    const merged = mergeTrainingProgress(latest, createProgress("staff-a"));

    expect(merged.guide).toEqual({ version: 1, completed: true, deferred: true, step: 4 });
  });
});
