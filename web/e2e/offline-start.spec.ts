import { expect, test } from "@playwright/test";

const origin = `http://localhost:${Number(process.env.AGENT_CHECKS_BROWSER_PORT ?? 5174) + 1}`;
const staffId = "019a2c63-8c00-7000-8000-000000000001";

test("reopens the production shell and an unvisited route without network or tokens", async ({
  page,
  context,
}) => {
  await context.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/staff/restore") {
      await route.fulfill({
        json: {
          staffId,
          accessToken: "synthetic-access",
          refreshToken: "synthetic-refresh",
          expiresIn: 300,
        },
      });
    } else if (path === "/api/auth/me") {
      await route.fulfill({
        json: {
          staffId,
          login: "offline.synthetic",
          role: "teacher",
          permissions: [
            { permission: "clientsRead", allowed: true, dataScope: "available", timeScope: "any" },
          ],
        },
      });
    } else await route.fulfill({ status: 404 });
  });
  const accountMenu = page.getByRole("button", { name: "Меню пользователя offline.synthetic" });
  await page.goto(`${origin}/workspace`);
  await page.getByRole("button", { name: "Отложить", exact: true }).click();
  await expect(accountMenu).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve) =>
        navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), {
          once: true,
        }),
      );
    }
  });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          new Promise<number>((resolve, reject) => {
            const open = indexedDB.open("melodytrack-rewrite-offline-v1");
            open.onerror = () => reject(new Error("Storage unavailable"));
            open.onsuccess = () => {
              const db = open.result;
              const transaction = db.transaction("vaults", "readonly");
              const count = transaction.objectStore("vaults").count();
              count.onsuccess = () => resolve(count.result);
              transaction.oncomplete = () => db.close();
            };
          }),
      ),
    )
    .toBe(1);
  await context.unrouteAll({ behavior: "wait" });
  await context.setOffline(true);

  // A new document has no in-memory credentials; this lazy route was never visited online.
  await page.goto(`${origin}/clients`);

  await expect(page.getByRole("button", { name: "Синхронизация: Нет подключения" })).toBeVisible();
  await expect(accountMenu).toBeVisible();
  expect(
    await page.evaluate(async () => {
      const stored = Object.values(localStorage).join(" ");
      const urls = (
        await Promise.all(
          (
            await caches.keys()
          ).map(async (name) =>
            (
              await (await caches.open(name)).keys()
            ).map((request) => new URL(request.url).pathname),
          ),
        )
      ).flat();
      return {
        credentials: stored.includes("synthetic-access") || stored.includes("synthetic-refresh"),
        api: urls.some((url) => url.startsWith("/api/")),
      };
    }),
  ).toEqual({ credentials: false, api: false });
});
