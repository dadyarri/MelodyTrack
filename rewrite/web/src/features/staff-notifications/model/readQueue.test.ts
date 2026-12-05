import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  drainNotificationReadQueue,
  enqueueNotificationRead,
  readNotificationQueue,
} from "./readQueue";

const staffId = "10000000-0000-4000-8000-000000000001";
const firstId = "20000000-0000-4000-8000-000000000001";
const secondId = "20000000-0000-4000-8000-000000000002";

function memoryStorage() {
  const values = new Map<string, unknown>();
  return {
    get: async (id: string) => values.get(id),
    put: async (id: string, value: unknown) => {
      values.set(id, value);
    },
    remove: async (id: string) => {
      values.delete(id);
    },
  };
}

describe("staff notification read queue", () => {
  beforeEach(() => {
    vi.stubGlobal("navigator", {
      locks: {
        request: (_name: string, operation: () => Promise<unknown>) => operation(),
      },
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("drains reads added while an earlier read is being sent", async () => {
    const storage = memoryStorage();
    await enqueueNotificationRead(storage, staffId, firstId);
    const sent: string[] = [];

    const result = await drainNotificationReadQueue(
      storage,
      staffId,
      async (id) => {
        sent.push(id);
        if (id === firstId) await enqueueNotificationRead(storage, staffId, secondId);
      },
      () => false,
      new AbortController().signal,
    );

    expect(result).toEqual({ unavailableIds: [], processedCount: 2 });
    expect(sent).toEqual([firstId, secondId]);
    expect((await readNotificationQueue(storage, staffId)).notificationIds).toEqual([]);
  });

  it("keeps a failed read queued so it can replay after reconnect", async () => {
    const storage = memoryStorage();
    await enqueueNotificationRead(storage, staffId, firstId);

    const failed = await drainNotificationReadQueue(
      storage,
      staffId,
      async () => {
        throw new Error("offline");
      },
      () => false,
      new AbortController().signal,
    );
    expect(failed.error).toBeInstanceOf(Error);
    expect((await readNotificationQueue(storage, staffId)).notificationIds).toEqual([firstId]);

    const replayed: string[] = [];
    const retried = await drainNotificationReadQueue(
      storage,
      staffId,
      async (id) => {
        replayed.push(id);
      },
      () => false,
      new AbortController().signal,
    );
    expect(retried.error).toBeUndefined();
    expect(replayed).toEqual([firstId]);
    expect((await readNotificationQueue(storage, staffId)).notificationIds).toEqual([]);
  });
});
