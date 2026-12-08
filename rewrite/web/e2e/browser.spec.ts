import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { startCookieServer } from "./cookie-server";

const staffId = "019a2c63-8c00-7000-8000-000000000001";
const servers = new WeakMap<BrowserContext, Awaited<ReturnType<typeof startCookieServer>>>();

test("keeps confirmation beside its trigger at each viewport corner", async ({ page, context }) => {
  await installApi(context);
  await page.goto("/e2e/harness.html");
  const trigger = page.getByRole("button", { name: "Confirm action", exact: true });
  for (const corner of ["top-left", "top-right", "bottom-left", "bottom-right"]) {
    await trigger.evaluate((button, placement) => {
      Object.assign(button.style, {
        position: "fixed",
        top: placement.startsWith("top") ? "16px" : "auto",
        bottom: placement.startsWith("bottom") ? "16px" : "auto",
        left: placement.endsWith("left") ? "16px" : "auto",
        right: placement.endsWith("right") ? "16px" : "auto",
      });
    }, corner);
    await trigger.click();
    const popup = page.getByRole("dialog", { name: "Confirm action?" });
    await expect(popup).toBeVisible();
    await expect(async () => {
      const anchor = await trigger.boundingBox();
      const box = await popup.boundingBox();
      const viewport = page.viewportSize();
      if (!anchor || !box || !viewport) throw new Error("Missing confirmation geometry");
      expect(box.x).toBeGreaterThanOrEqual(7);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width - 7);
      expect(box.y).toBeGreaterThanOrEqual(7);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height - 7);
      const gap = corner.startsWith("top")
        ? box.y - (anchor.y + anchor.height)
        : anchor.y - (box.y + box.height);
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThanOrEqual(12);
    }).toPass();
    await popup.getByRole("button", { name: "Отмена" }).click();
    await expect(popup).not.toBeVisible();
  }
  await trigger.click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page.getByLabel("result")).toHaveText("confirmed");
});

test("applies the stored dark theme before the application module runs", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => {
    localStorage.setItem("melodytrack.rewrite.appearance", "dark");
  });
  await page.route("**/src/main.tsx", (route) => route.abort());

  await page.goto("/");

  await expect(page.locator("html")).toHaveAttribute("data-appearance", "dark");
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  await expect(page.locator("html")).toHaveCSS("background-color", "rgb(21, 18, 15)");
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#15120f");
  await expect(page.locator("#root")).toBeEmpty();
});

test("applies the system theme before startup when preference storage is unavailable", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Storage unavailable", "SecurityError");
      },
    });
  });
  await page.route("**/src/main.tsx", (route) => route.abort());

  await page.goto("/");

  await expect(page.locator("html")).toHaveAttribute("data-appearance", "dark");
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  await expect(page.locator("#root")).toBeEmpty();
});

test.afterEach(async ({ context }) => {
  await servers.get(context)?.close();
});

// Synthetic HTTP outcomes isolate browser policy from the separately tested PostgreSQL API.
async function installApi(
  context: BrowserContext,
  paymentAccess?: {
    read: boolean;
    record: boolean;
    archived?: boolean;
    loseFirstResponse?: boolean;
    retryResponseGate?: Promise<void>;
    balances?: boolean;
    paymentHistoryReady?: Promise<void>;
  },
) {
  const server = await startCookieServer();
  servers.set(context, server);
  let clientFirstName = "Клиент";
  const client = () => ({
    id: "019a2c63-8c00-7000-8000-000000000002",
    firstName: clientFirstName,
    lastName: "Синтетический",
    middleName: null,
    birthdate: "2001-05-06",
    sourceId: null,
    sourceName: null,
    isArchived: paymentAccess?.archived ?? false,
    createdAt: "2026-11-15T22:00:00Z",
    balance: paymentAccess?.read
      ? {
          amount: 250,
          services: [
            {
              serviceId: "019a2c63-8c00-7000-8000-000000000006",
              serviceName: "Фортепиано",
              amount: 250,
            },
          ],
        }
      : null,
    contacts: [
      {
        id: "019a2c63-8c00-7000-8000-000000000003",
        kindId: "019a2c63-8c00-7000-8000-000000000004",
        kindName: "Email",
        format: "email",
        value: "synthetic@example.invalid",
        comment: "Тестовый контакт",
        isPrimary: true,
      },
    ],
  });
  const paymentCommands: Record<string, unknown>[] = [];
  const payments: Record<string, unknown>[] = [];
  let separateBalanceRequests = 0;
  const serviceId = "019a2c63-8c00-7000-8000-000000000006";
  await context.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (!path.startsWith("/api/")) return route.continue();
    // Continue through the browser network stack: WebKit adds Cookie after routing.
    // Ports differ, but localhost + HTTP preserves the cookie's same-site boundary.
    if (path === "/api/auth/me" && paymentAccess) {
      return route.fulfill({
        json: {
          staffId,
          login: "browser.synthetic",
          role: "teacher",
          permissions: [
            { permission: "clientsRead", allowed: true, dataScope: "available", timeScope: "any" },
            {
              permission: "financeRead",
              allowed: paymentAccess.read,
              dataScope: "available",
              timeScope: "any",
            },
            {
              permission: "paymentRecord",
              allowed: paymentAccess.record,
              dataScope: "available",
              timeScope: "any",
            },
          ],
        },
      });
    }
    if (path.startsWith("/api/auth/")) return route.continue({ url: `${server.origin}${path}` });
    if (path === "/api/changes/events") return route.continue({ url: `${server.origin}${path}` });
    const json = (body: unknown, headers = {}) => route.fulfill({ json: body, headers });
    if (path === "/api/releases/current")
      return json({ version: "2026.11.1", codename: null, codenameMeaning: null });
    if (path === "/api/payments/create-options") {
      return json({
        paidAt: new URL(route.request().url()).searchParams.get("paidAt") ?? "2026-11-27T10:00:00Z",
        services: [{ id: serviceId, name: "Фортепиано", unitPrice: 1234.56 }],
      });
    }
    if (path === "/api/clients/financial-balances") separateBalanceRequests++;
    if (
      path === `/api/clients/${client().id}/payments` ||
      path === `/api/clients/${client().id}/financial-history`
    ) {
      if (route.request().method() === "POST") {
        const command = route.request().postDataJSON() as Record<string, unknown>;
        paymentCommands.push(command);
        if (paymentCommands.length === 2 && paymentAccess?.retryResponseGate)
          await paymentAccess.retryResponseGate;
        let payment = payments.find((entry) => entry.id === command.commandId);
        if (!payment) {
          payment = {
            id: command.commandId,
            version: 1,
            clientId: client().id,
            serviceId,
            serviceName: "Фортепиано",
            quantity: command.quantity,
            unitPrice: 1234.56,
            amount: 1234.56 * Number(command.quantity),
            paidAt: command.paidAt,
            comment: command.comment,
          };
          payments.push(payment);
        }
        if (paymentAccess?.loseFirstResponse && paymentCommands.length === 1)
          return route.abort("failed");
        return json(payment);
      }
      return json({
        items: payments.slice(-3).reverse(),
        page: 1,
        pageSize: 3,
        totalCount: payments.length,
        totalPages: payments.length ? 1 : 0,
        historyIsComplete: true,
      });
    }
    if (path.endsWith("/clients/options"))
      return json({
        sources: [{ id: "019a2c63-8c00-7000-8000-000000000005", name: "Сайт" }],
        contactKinds: [],
      });
    if (path === `/api/clients/${client().id}`) return json(client());
    if (path === "/api/payments/options" && paymentAccess?.balances)
      return json({
        services: [
          { id: serviceId, name: "Фортепиано" },
          { id: "019a2c63-8c00-7000-8000-000000000007", name: "Вокал" },
        ],
      });
    if (path === "/api/payments" && paymentAccess?.balances) {
      await paymentAccess.paymentHistoryReady;
      const params = new URL(route.request().url()).searchParams;
      const item = {
        id: "019a2c63-8c00-7000-8000-000000000099",
        version: 1,
        clientId: client().id,
        clientName: "Синтетический Клиент",
        serviceId,
        serviceName: "Фортепиано",
        quantity: 2,
        unitPrice: 1000,
        amount: 2000,
        paidAt: "2026-11-27T10:00:00Z",
        comment: "Оплата",
      };
      const matches = !params.get("serviceId") || params.get("serviceId") === serviceId;
      return json({
        items: matches ? [item] : [],
        page: Number(params.get("page") ?? 1),
        pageSize: Number(params.get("pageSize") ?? 20),
        totalCount: matches ? 1 : 0,
        totalPages: matches ? 1 : 0,
      });
    }
    if (path.endsWith("/clients"))
      return json({
        items: paymentAccess?.balances
          ? [
              client(),
              {
                ...client(),
                id: "019a2c63-8c00-7000-8000-000000000012",
                firstName: "Ирина",
                lastName: "Минусова",
                balance: {
                  amount: -125,
                  services: [{ serviceId, serviceName: "Фортепиано", amount: -125 }],
                },
              },
              {
                ...client(),
                id: "019a2c63-8c00-7000-8000-000000000022",
                firstName: "Ольга",
                lastName: "Импортированная",
                balance: {
                  amount: 775,
                  services: [{ serviceId, serviceName: "Фортепиано", amount: 775 }],
                },
              },
            ]
          : [client()],
        totalCount: paymentAccess?.balances ? 3 : 1,
        totalPages: 1,
        page: 1,
        pageSize: 10,
      });
    return route.fulfill({ status: 404, json: {} });
  });
  return {
    maximumRestores: server.maximumRestores,
    waitForEventStream: server.waitForEventStream,
    setClientFirstName: (value: string) => {
      clientFirstName = value;
    },
    invalidate: server.invalidate,
    paymentCommands,
    separateBalanceRequests: () => separateBalanceRequests,
  };
}

async function openClientForPayments(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await openProbe(page);
  await page.evaluate(async (staffId) => {
    const storage = await import("../src/features/employee-training/model/storage.ts");
    const model = await import("../src/features/employee-training/model/progress.ts");
    await storage.saveTrainingProgress(
      {
        ...model.createProgress(staffId),
        guide: { version: 1, completed: false, deferred: true, step: 0 },
      },
      new AbortController().signal,
    );
  }, staffId);
  await page.goto("/clients");
  await page.getByLabel("Логин", { exact: true }).fill("browser.synthetic");
  await page.getByLabel("Пароль", { exact: true }).fill("synthetic-password");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page).toHaveURL(/\/workspace$/);
  await page.getByRole("button", { name: "Открыть меню", exact: true }).click();
  await page
    .getByRole("navigation", { name: "Разделы приложения на телефоне", exact: true })
    .getByRole("link", { name: "Клиенты" })
    .click();
  await page.getByRole("row", { name: /Синтетический Клиент/ }).click();
  const panel = page.locator('[data-guide-target="client-payments"]');
  await expect(panel).toBeVisible();
  return panel;
}

test("retries the original payment after a lost response without creating a second payment", async ({
  page,
  context,
}) => {
  let releaseRetryResponse!: () => void;
  const retryResponseGate = new Promise<void>((resolve) => {
    releaseRetryResponse = resolve;
  });
  const api = await installApi(context, {
    read: true,
    record: true,
    loseFirstResponse: true,
    retryResponseGate,
  });
  context.once("close", releaseRetryResponse);
  const panel = await openClientForPayments(page);
  await panel.getByRole("button", { name: "Внести платёж", exact: true }).click();
  const paymentDrawer = page.getByRole("dialog", { name: "Внести платёж", exact: true });
  await expect(paymentDrawer).toBeVisible();
  await expect(paymentDrawer.getByRole("combobox", { name: "Услуга платежа" })).toBeEnabled();
  await paymentDrawer.getByLabel("Количество занятий", { exact: true }).fill("2");
  await paymentDrawer
    .getByLabel("Комментарий к платежу", { exact: true })
    .fill("Синтетический платёж");
  await paymentDrawer.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(paymentDrawer).toBeHidden();
  await expect
    .poll(
      async () => {
        if (api.paymentCommands.length < 2)
          await page.evaluate(() => window.dispatchEvent(new Event("online")));
        return api.paymentCommands.length;
      },
      { timeout: 5000 },
    )
    .toBe(2);
  expect(api.paymentCommands[1]).toEqual(api.paymentCommands[0]);
  await expect(panel.getByText("Изменения платежей ожидают синхронизации.")).toBeVisible();
  releaseRetryResponse();
  await expect(panel.getByText("Изменения платежей ожидают синхронизации.")).toHaveCount(0);
  await expect(panel.getByText("Синтетический платёж", { exact: true })).toBeVisible();
  await expect(panel.getByRole("listitem")).toHaveCount(1);
  await expect(panel.getByText(/Фортепиано · 2 × 1\s234,56\s₽/)).toBeVisible();
  expect(api.paymentCommands).toHaveLength(2);
  expect(api.paymentCommands[1]).toEqual(api.paymentCommands[0]);
  expect(api.paymentCommands[0]).toMatchObject({ quantity: 2, expectedUnitPrice: 1234.56 });
});

test("offers payment recording without finance history or catalogue management permission", async ({
  page,
  context,
}) => {
  await installApi(context, { read: false, record: true });
  const panel = await openClientForPayments(page);
  await expect(panel.getByText("Нет доступа к истории платежей.")).toBeVisible();
  await panel.getByRole("button", { name: "Внести платёж", exact: true }).click();
  const paymentDrawer = page.getByRole("dialog", { name: "Внести платёж", exact: true });
  await expect(paymentDrawer).toBeVisible();
  await expect(paymentDrawer.getByRole("combobox", { name: "Услуга платежа" })).toBeEnabled();
  await paymentDrawer.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Внести платёж", exact: true })).toBeVisible();
  await expect(paymentDrawer).toBeHidden();
});

test("requires restoring an archived client before recording a payment", async ({
  page,
  context,
}) => {
  await installApi(context, { read: true, record: true, archived: true });
  const panel = await openClientForPayments(page);
  await expect(
    panel.getByText("Клиента нужно восстановить, прежде чем вносить платёж."),
  ).toBeVisible();
  await expect(panel.getByRole("button", { name: "Внести платёж", exact: true })).toHaveCount(0);
});

test("shows current client balances and filters the payment history", async ({ page, context }) => {
  await page.clock.setFixedTime(new Date("2026-11-27T12:00:00Z"));
  let releasePayments: () => void = () => undefined;
  const paymentHistoryReady = new Promise<void>((resolve) => {
    releasePayments = resolve;
  });
  const api = await installApi(context, {
    read: true,
    record: false,
    balances: true,
    paymentHistoryReady,
  });
  await openProbe(page);
  await page.evaluate(async (id) => {
    const storage = await import("../src/features/employee-training/model/storage.ts");
    const model = await import("../src/features/employee-training/model/progress.ts");
    await storage.saveTrainingProgress(
      {
        ...model.createProgress(id),
        guide: { version: 1, completed: false, deferred: true, step: 0 },
      },
      new AbortController().signal,
    );
  }, staffId);
  await page.goto("/clients");
  await page.getByLabel("Логин", { exact: true }).fill("browser.synthetic");
  await page.getByLabel("Пароль", { exact: true }).fill("synthetic-password");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page).toHaveURL(/\/workspace$/);
  await page.goto("/clients");
  const positive = page.getByRole("button", { name: /Баланс.*250/ });
  const negative = page.getByRole("button", { name: /Баланс.*125/ });
  const imported = page.getByRole("button", { name: /Баланс.*775/ });
  await expect(positive).toBeVisible();
  await expect(negative).toBeVisible();
  await expect(positive).toHaveCSS("color", "rgb(95, 123, 75)");
  await expect(negative).toHaveCSS("color", "rgb(155, 74, 60)");
  await positive.focus();
  await expect(page.getByText("Фортепиано", { exact: true }).last()).toBeVisible();
  await expect(imported).toBeVisible();
  await imported.focus();
  await expect(page.getByText("Фортепиано", { exact: true }).last()).toBeVisible();
  await page.goto("/payments");
  await expect(page.getByRole("heading", { name: "Платежи", exact: true })).toBeVisible();
  await expect(page.getByText("Загрузка…", { exact: true })).toBeVisible();
  releasePayments();
  await expect(page.getByRole("row", { name: /Синтетический Клиент.*Фортепиано/ })).toBeVisible();
  await page
    .getByRole("button", { name: /^Период платежей:/ })
    .first()
    .click();
  const calendar = page.getByRole("dialog", { name: "Календарь", exact: true });
  await calendar.getByRole("button", { name: /27 ноября 2026/ }).click();
  await calendar.getByRole("button", { name: /27 ноября 2026/ }).click();
  await expect(
    page.getByRole("button", { name: "Период платежей: 27.11.2026 — 27.11.2026", exact: true }),
  ).toBeVisible();
  await page.getByLabel("Фильтр по услуге").click();
  await page.getByRole("option", { name: "Вокал", exact: true }).click();
  await expect(page.getByText("Ничего не найдено")).toBeVisible();
  await page.getByRole("button", { name: /Сбросить фильтры/ }).click();
  await expect(page.getByRole("row", { name: /Синтетический Клиент.*Фортепиано/ })).toBeVisible();
  expect(api.separateBalanceRequests()).toBe(0);
});

async function openProbe(page: Page) {
  await page.goto("/e2e/harness.html");
  await expect(page.getByLabel("session", { exact: true })).toHaveText("anonymous:");
}

test("renders multiple pages through Vite and changes the page and page size", async ({
  page,
  context,
}) => {
  await installApi(context);
  await openProbe(page);

  await page.getByRole("button", { name: "Show pagination", exact: true }).click();
  await page.getByRole("button", { name: "Страница 2", exact: true }).click();
  await expect(page.getByLabel("pagination", { exact: true })).toHaveText("2:10");
  await page.getByRole("combobox", { name: "Строк на странице", exact: true }).click();
  await page.getByRole("option", { name: "20 / страница", exact: true }).click();
  await expect(page.getByLabel("pagination", { exact: true })).toHaveText("1:20");
  await expect(page.getByRole("button", { name: "Страница 4", exact: true })).toBeVisible();
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`keeps dialogs and expanding content usable with motion preference ${reducedMotion}`, async ({
    page,
    context,
  }) => {
    await installApi(context);
    await page.emulateMedia({ reducedMotion });
    await openProbe(page);
    const trigger = page.getByRole("button", { name: "Motion preview", exact: true });

    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Motion preview", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveCSS("opacity", "1");
    await dialog.getByRole("button", { name: "Preview details", exact: true }).click();
    const done = dialog.getByRole("button", { name: "Done", exact: true });
    await expect(done).toBeVisible();
    await done.focus();
    await expect(done).toBeFocused();
    const animations = await dialog.evaluate((element) =>
      element.getAnimations({ subtree: true }).map((animation) => ({
        duration: animation.effect?.getComputedTiming().duration,
        state: animation.playState,
      })),
    );
    if (reducedMotion === "reduce") {
      expect(
        animations.filter(({ duration, state }) => state === "running" && Number(duration) > 1),
      ).toEqual([]);
    }

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Закрыть окно", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });
}

test("persists an HttpOnly cookie across reload and removes it on logout", async ({
  page,
  context,
}) => {
  await installApi(context);
  await openProbe(page);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByLabel("session", { exact: true })).toHaveText(
    "authenticated:browser.synthetic",
  );
  const cookie = (await context.cookies()).find((value) => value.name === "synthetic-session");
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Strict", path: "/api/auth" });
  expect(await page.evaluate(() => document.cookie)).not.toContain("synthetic-session");
  await page.reload();
  await expect(page.getByLabel("session", { exact: true })).toHaveText(
    "authenticated:browser.synthetic",
  );
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByLabel("session", { exact: true })).toHaveText("anonymous:");
  await page.reload();
  await expect(page.getByLabel("session", { exact: true })).toHaveText("anonymous:");
  expect((await context.cookies()).some((value) => value.name === "synthetic-session")).toBe(false);
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain(
    "synthetic-refresh",
  );
});

test("serializes cookie restoration across tabs and delivers account changes", async ({
  page,
  context,
}) => {
  const api = await installApi(context);
  await openProbe(page);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByLabel("session", { exact: true })).toHaveText(
    "authenticated:browser.synthetic",
  );
  const second = await context.newPage();
  await Promise.all([page.reload(), second.goto("/e2e/harness.html")]);
  for (const tab of [page, second])
    await expect(tab.getByLabel("session", { exact: true })).toHaveText(
      "authenticated:browser.synthetic",
    );
  expect(api.maximumRestores()).toBe(1);
  await second.getByRole("button", { name: "Sign out", exact: true }).click();
  for (const tab of [page, second])
    await expect(tab.getByLabel("session", { exact: true })).toHaveText("anonymous:");
});

test("merges real IndexedDB transactions from stale tabs without mixing owners", async ({
  page,
  context,
}) => {
  await installApi(context);
  await openProbe(page);
  const second = await context.newPage();
  await openProbe(second);
  const save = async (tab: Page, owner: string, complete: boolean) =>
    tab.evaluate(
      async ({ owner, complete }) => {
        const storage = await import("../src/features/employee-training/model/storage.ts");
        const model = await import("../src/features/employee-training/model/progress.ts");
        const progress = model.createProgress(owner);
        progress.guide.completed = complete;
        progress.guide.step = complete ? 4 : 0;
        await storage.saveTrainingProgress(progress, new AbortController().signal);
      },
      { owner, complete },
    );
  await save(page, "owner-a", true);
  await Promise.all([save(second, "owner-a", false), save(page, "owner-b", false)]);
  await page.reload();
  const result = await page.evaluate(async () => {
    const storage = await import("../src/features/employee-training/model/storage.ts");
    return Promise.all(
      ["owner-a", "owner-b"].map((id) =>
        storage.loadTrainingProgress(id, new AbortController().signal),
      ),
    );
  });
  expect(result[0]).toMatchObject({
    staffId: "owner-a",
    guide: { completed: true, step: 4 },
  });
  expect(result[1]).toMatchObject({
    staffId: "owner-b",
    guide: { completed: false, step: 0 },
  });
  expect(
    await page.evaluate(async () => {
      const storage = await import("../src/features/employee-training/model/storage.ts");
      const controller = new AbortController();
      controller.abort();
      try {
        await storage.loadTrainingProgress("owner-a", controller.signal);
        return "unexpected success";
      } catch (error) {
        return (error as DOMException).name;
      }
    }),
  ).toBe("AbortError");
});

test("reports real IndexedDB transaction abort and quota errors instead of success", async ({
  page,
  context,
}) => {
  await installApi(context);
  await openProbe(page);
  for (const failure of ["abort", "quota"]) {
    const outcome = await page.evaluate(async (failure) => {
      const storage = await import("../src/features/employee-training/model/storage.ts");
      const model = await import("../src/features/employee-training/model/progress.ts");
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (failure === "quota") throw new DOMException("Synthetic quota", "QuotaExceededError");
        const request = original.apply(this, args);
        this.transaction.abort();
        return request;
      };
      try {
        await storage.saveTrainingProgress(
          model.createProgress("failed-owner"),
          new AbortController().signal,
        );
        return "unexpected success";
      } catch {
        return "rejected";
      } finally {
        IDBObjectStore.prototype.put = original;
      }
    }, failure);
    expect(outcome).toBe("rejected");
  }
  expect(
    await page.evaluate(async () => {
      const storage = await import("../src/features/employee-training/model/storage.ts");
      return storage.loadTrainingProgress("failed-owner", new AbortController().signal);
    }),
  ).toMatchObject({ guide: { completed: false, step: 0 } });
});

test("aborts in-flight IndexedDB operations without persisting cancelled progress", async ({
  page,
  context,
}) => {
  await installApi(context);
  await openProbe(page);
  const outcomes = await page.evaluate(async () => {
    const storage = await import("../src/features/employee-training/model/storage.ts");
    const model = await import("../src/features/employee-training/model/progress.ts");
    const outcomes: string[] = [];
    for (const operation of ["load", "save"]) {
      const controller = new AbortController();
      const original = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (key) {
        const request = original.call(this, key);
        queueMicrotask(() => controller.abort());
        return request;
      };
      try {
        const progress = model.createProgress("cancelled-owner");
        progress.guide.completed = true;
        if (operation === "load")
          await storage.loadTrainingProgress(progress.staffId, controller.signal);
        else await storage.saveTrainingProgress(progress, controller.signal);
        outcomes.push("unexpected success");
      } catch (error) {
        outcomes.push(error instanceof DOMException ? error.name : "wrong error");
      } finally {
        IDBObjectStore.prototype.get = original;
      }
    }
    const progress = await storage.loadTrainingProgress(
      "cancelled-owner",
      new AbortController().signal,
    );
    return { outcomes, completed: progress.guide.completed };
  });
  expect(outcomes).toEqual({ outcomes: ["AbortError", "AbortError"], completed: false });
});

test("keeps the calendar within a narrow viewport and returns keyboard focus", async ({
  page,
  context,
}) => {
  await installApi(context);
  await page.setViewportSize({ width: 390, height: 844 });
  await openProbe(page);
  const input = page.getByRole("textbox", { name: "Дата", exact: true });
  await input.focus();
  await input.press("Alt+ArrowDown");
  const calendar = page.getByRole("dialog", { name: "Календарь" });
  await expect(calendar).toBeVisible();
  const box = await calendar.boundingBox();
  if (!box) throw new Error("Calendar has no visible bounds");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("date", { exact: true })).toHaveText("2026-11-16");
  await input.focus();
  await input.press("Alt+ArrowDown");
  await expect(calendar).toBeVisible();
  await expect(calendar.getByRole("button", { name: /16 ноября 2026/ })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Дата: открыть календарь" })).toBeFocused();
});

test("keeps client editor popups keyboard-dismissable inside its mobile drawer", async ({
  page,
  context,
}) => {
  await installApi(context);
  await context.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: {
        staffId,
        login: "browser.synthetic",
        role: "teacher",
        permissions: [
          { permission: "clientsRead", allowed: true, dataScope: "available", timeScope: "any" },
          { permission: "clientsWrite", allowed: true, dataScope: "available", timeScope: "any" },
        ],
      },
    }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem("melodytrack.rewrite.appearance", "dark");
  });
  await openProbe(page);
  await page.evaluate(async (staffId) => {
    const storage = await import("../src/features/employee-training/model/storage.ts");
    const model = await import("../src/features/employee-training/model/progress.ts");
    await storage.saveTrainingProgress(
      {
        ...model.createProgress(staffId),
        guide: { version: 1, completed: false, deferred: true, step: 0 },
      },
      new AbortController().signal,
    );
  }, staffId);
  await page.goto("/clients");
  await page.getByLabel("Логин", { exact: true }).fill("browser.synthetic");
  await page.getByLabel("Пароль", { exact: true }).fill("synthetic-password");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page).toHaveURL(/\/workspace$/);
  await page.getByRole("button", { name: "Открыть меню", exact: true }).click();
  await page
    .getByRole("navigation", { name: "Разделы приложения на телефоне", exact: true })
    .getByRole("link", { name: "Клиенты" })
    .click();
  await page.getByRole("row", { name: /Синтетический Клиент/ }).click();

  const parentDrawer = page.getByRole("dialog", {
    name: "Синтетический Клиент",
    exact: true,
  });
  await expect(parentDrawer).toBeVisible();
  await page.setViewportSize({ width: 900, height: 844 });
  const parentBounds = await parentDrawer.boundingBox();
  if (!parentBounds) throw new Error("Client card has no visible bounds");

  await parentDrawer.getByRole("button", { name: "Изменить карточку", exact: true }).click();

  const drawer = page.getByRole("dialog", { name: "Изменить карточку", exact: true });
  await expect(drawer).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-appearance", "dark");
  const editorBounds = await drawer.boundingBox();
  if (!editorBounds) throw new Error("Client editor has no visible bounds");
  expect(editorBounds.width).toBeCloseTo(parentBounds.width, 0);

  await drawer.getByRole("button", { name: "Закрыть", exact: true }).click();
  await expect(drawer).toBeHidden();
  await expect(parentDrawer).toBeVisible();
  const returnedParentBounds = await parentDrawer.boundingBox();
  if (!returnedParentBounds) throw new Error("Client card did not return to the viewport");
  expect(returnedParentBounds.width).toBeCloseTo(parentBounds.width, 0);

  await page.setViewportSize({ width: 390, height: 844 });
  await parentDrawer.getByRole("button", { name: "Изменить карточку", exact: true }).click();
  await expect(drawer).toBeVisible();
  const drawerBounds = await drawer.boundingBox();
  if (!drawerBounds) throw new Error("Client editor has no visible bounds");
  expect(drawerBounds.width).toBeLessThanOrEqual(390.5);

  const source = drawer.getByRole("combobox", { name: "Источник", exact: true });
  await source.click();
  const options = page.getByRole("listbox");
  await expect(options.getByRole("option", { name: "Сайт", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(options).toBeHidden();
  await expect(drawer).toBeVisible();
  await expect(source).toBeFocused();

  const calendarTrigger = drawer.getByRole("button", {
    name: "Дата рождения: открыть календарь",
    exact: true,
  });
  await calendarTrigger.click();
  const calendar = page.getByRole("dialog", { name: "Календарь", exact: true });
  await expect(calendar).toBeVisible();
  const calendarBounds = await calendar.boundingBox();
  if (!calendarBounds) throw new Error("Calendar has no visible bounds");
  expect(calendarBounds.x).toBeGreaterThanOrEqual(0);
  expect(calendarBounds.x + calendarBounds.width).toBeLessThanOrEqual(390);
  await page.keyboard.press("Escape");
  await expect(calendar).toBeHidden();
  await expect(drawer).toBeVisible();
  await expect(calendarTrigger).toBeFocused();

  await drawer.getByRole("button", { name: "Закрыть", exact: true }).click();
  await expect(drawer).toBeHidden();
  await expect(
    page.getByRole("dialog", { name: "Синтетический Клиент", exact: true }),
  ).toBeVisible();
});

test("calls a synthetic passkey chooser in an active user gesture and handles cancellation", async ({
  page,
  context,
}) => {
  await installApi(context);
  await openProbe(page);
  await page.evaluate(() => {
    // Linux WebKit has no native WebAuthn. This probe measures gesture propagation,
    // while the separate Chromium authenticator scenario exercises native WebAuthn.
    if (!navigator.credentials)
      Object.defineProperty(navigator, "credentials", { value: { get: () => null } });
    if (!window.PublicKeyCredential)
      Object.defineProperty(window, "PublicKeyCredential", { value: class {} });
    Object.defineProperty(navigator.credentials, "create", {
      configurable: true,
      value: () => {
        document.documentElement.dataset.activeGesture = String(navigator.userActivation.isActive);
        return Promise.reject(new DOMException("Synthetic cancellation", "NotAllowedError"));
      },
    });
  });
  await page.getByRole("button", { name: "Create passkey" }).click();
  await expect(page.getByLabel("result", { exact: true })).toHaveText("cancelled");
  expect(await page.evaluate(() => document.documentElement.dataset.activeGesture)).toBe("true");
});

test("registers and authenticates with a virtual passkey", async ({
  page,
  context,
  browserName,
}) => {
  await installApi(context);
  // Keep Chromium's native WebAuthn coverage; WebKit uses Playwright's API interception.
  await openProbe(page);
  if (browserName !== "chromium") {
    // Linux WebKit omits these interfaces; Playwright uses their prototypes for virtual responses.
    await page.evaluate(() => {
      for (const name of [
        "PublicKeyCredential",
        "AuthenticatorAttestationResponse",
        "AuthenticatorAssertionResponse",
      ]) {
        if (!(name in window))
          Object.defineProperty(window, name, { configurable: true, value: class {} });
      }
    });
    await context.credentials.install();
  }
  const cdp = browserName === "chromium" ? await context.newCDPSession(page) : undefined;
  let authenticatorId: string | undefined;
  if (cdp) {
    await cdp.send("WebAuthn.enable");
    ({ authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    }));
  }
  try {
    await page.getByRole("button", { name: "Create passkey" }).click();
    await expect(page.getByLabel("result", { exact: true })).toHaveText("created");
    const credentials =
      cdp && authenticatorId
        ? (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials.map(
            (credential) => ({
              id: Buffer.from(credential.credentialId, "base64").toString("base64url"),
              rpId: credential.rpId,
            }),
          )
        : await context.credentials.get({ rpId: "localhost" });
    expect(credentials).toHaveLength(1);
    expect(credentials[0]?.rpId).toBe("localhost");
    const assertion = await page.evaluate(async () => {
      const { getPasskeyAssertion } = await import("../src/shared/lib/passkeys.ts");
      return getPasskeyAssertion(
        JSON.stringify({ challenge: "BQYHCA", rpId: "localhost", userVerification: "preferred" }),
        new AbortController().signal,
      );
    });
    const credential = credentials[0];
    if (!credential) throw new Error("Virtual authenticator has no credential");
    expect(assertion.id).toBe(credential.id);
    expect(assertion.response).toMatchObject({
      signature: expect.any(String),
      authenticatorData: expect.any(String),
      clientDataJSON: expect.any(String),
    });
    // Playwright's API interception does not implement AbortSignal; retain native coverage.
    if (!cdp || !authenticatorId) return;
    await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId, enabled: false });
    const aborted = await page.evaluate(async () => {
      const { getPasskeyAssertion } = await import("../src/shared/lib/passkeys.ts");
      const controller = new AbortController();
      const pending = getPasskeyAssertion(
        JSON.stringify({ challenge: "CQoLDA", rpId: "localhost" }),
        controller.signal,
      );
      controller.abort();
      return pending.then(
        () => "unexpected success",
        (error: unknown) => (error instanceof DOMException ? error.name : "wrong error"),
      );
    });
    expect(aborted).toBe("AbortError");
  } finally {
    if (cdp && authenticatorId) {
      await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId });
      await cdp.detach();
    }
  }
});

test("composes sign-in, protected routing, client details and sign-out on a mobile screen", async ({
  page,
  context,
}) => {
  const api = await installApi(context);
  let eventRequests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/changes/events") eventRequests += 1;
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await openProbe(page);
  await page.evaluate(async (staffId) => {
    const storage = await import("../src/features/employee-training/model/storage.ts");
    const model = await import("../src/features/employee-training/model/progress.ts");
    await storage.saveTrainingProgress(
      {
        ...model.createProgress(staffId),
        guide: { version: 1, completed: false, deferred: true, step: 0 },
      },
      new AbortController().signal,
    );
  }, staffId);
  await page.goto("/clients");
  await expect(page).toHaveURL(/\/sign-in$/);
  await page.getByLabel("Логин", { exact: true }).fill("browser.synthetic");
  await page.getByLabel("Пароль", { exact: true }).fill("synthetic-password");
  await page.getByRole("button", { name: "Показать пароль", exact: true }).click();
  await expect(page.getByLabel("Пароль", { exact: true })).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Скрыть пароль", exact: true }).click();
  await expect(page.getByLabel("Пароль", { exact: true })).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page).toHaveURL(/\/workspace$/);
  await page.getByRole("button", { name: "Открыть меню", exact: true }).click();
  const menu = page.getByRole("dialog", { name: "Меню", exact: true });
  await expect(menu.getByRole("link", { name: "Клиенты" })).not.toHaveAttribute("title");
  await page
    .getByRole("navigation", { name: "Разделы приложения на телефоне", exact: true })
    .getByRole("link", { name: "Клиенты" })
    .click();
  await expect(menu).not.toBeVisible();
  await expect(page.getByRole("button", { name: "Открыть меню", exact: true })).toBeFocused();
  await expect(page.getByRole("heading", { name: "Клиенты", exact: true })).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Поиск по ФИО" });
  await search.fill("Синтетический");
  await expect(page.getByRole("row", { name: /Синтетический Клиент/ })).toBeVisible();
  await page.getByRole("main").evaluate((element) => {
    (element as HTMLElement).style.minHeight = "1600px";
  });
  await page.evaluate(() => window.scrollTo(0, 160));
  const scrollPosition = await page.evaluate(() => window.scrollY);
  expect(scrollPosition).toBeGreaterThan(0);
  await api.waitForEventStream();
  const initialEventRequests = eventRequests;
  await page.clock.install();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.clock.fastForward(120_000);
  const restored = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/auth/staff/restore",
  );
  const identity = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/auth/me",
  );
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
  });
  await Promise.all([restored, identity]);
  expect(eventRequests).toBe(initialEventRequests);
  api.setClientFirstName("Обновлённый");
  api.invalidate();
  await expect(page.getByRole("row", { name: /Синтетический Обновлённый/ })).toBeVisible();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("Синтетический");
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollPosition);
  expect(eventRequests).toBe(initialEventRequests);
  const cardLoaded = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/clients/019a2c63-8c00-7000-8000-000000000002" &&
      response.status() === 200,
  );
  await page.getByRole("row", { name: /Синтетический Обновлённый/ }).click();
  await cardLoaded;
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByRole("status").filter({ hasText: "Обновляем карточку…" })).toHaveCount(
    0,
  );
  await expect(drawer.getByRole("alert").filter({ hasText: "Повторить" })).toHaveCount(0);
  await expect(drawer.getByRole("button", { name: "В архив", exact: true })).toBeDisabled();
  await expect(drawer.getByText("Тестовый контакт")).toBeVisible();
  await expect(drawer.getByRole("link", { name: "synthetic@example.invalid" })).toHaveAttribute(
    "href",
    "mailto:synthetic%40example.invalid",
  );
  const box = await drawer.boundingBox();
  if (!box) throw new Error("Client drawer has no visible bounds");
  // Transformed drawer bounds can differ by a subpixel during CSS interpolation.
  expect(box.width).toBeLessThanOrEqual(390.5);
  await drawer.getByRole("button", { name: "Закрыть", exact: true }).click();
  await page.getByRole("button", { name: "Меню пользователя browser.synthetic" }).click();
  await expect(page.getByRole("menuitem", { name: "Локальные данные" })).toHaveCount(0);
  const accountMenu = page.getByRole("button", { name: "Меню пользователя browser.synthetic" });
  await page.getByRole("menuitem", { name: "Тёмная тема" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-appearance", "dark");
  await accountMenu.click();
  await page.getByRole("menuitem", { name: "Выйти" }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await page.reload();
  await expect(page.getByRole("button", { name: "Войти", exact: true })).toBeVisible();
});

test("redirects loopback HTML navigation while preserving the route and query", async ({
  request,
  baseURL,
}) => {
  const loopback = new URL(baseURL as string);
  loopback.hostname = "127.0.0.1";
  const response = await request.get(`${loopback.origin}/clients?q=synthetic`, {
    headers: { Accept: "text/html" },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(307);
  expect(response.headers().location).toBe(`${baseURL}/clients?q=synthetic`);
  expect(response.headers()["cache-control"]).toBe("no-store");
  const apiResponse = await request.get(`${loopback.origin}/`, {
    headers: { Accept: "application/json" },
    maxRedirects: 0,
  });
  expect(apiResponse.status()).not.toBe(307);
});

async function containsNativeWheelScrollingAtPopupBoundary(page: Page, context: BrowserContext) {
  await installApi(context);
  await openProbe(page);
  await page.evaluate(() => {
    document.body.style.height = "3000px";
    const popup = document.createElement("div");
    popup.setAttribute("data-testid", "scroll-boundary-popup");
    popup.setAttribute("data-popup-scroll-boundary", "");
    popup.style.cssText =
      "position:fixed;top:100px;left:10px;width:200px;height:100px;overflow:auto";
    popup.innerHTML = '<div style="height:600px">Synthetic options</div>';
    document.body.append(popup);
  });
  await page.mouse.move(60, 150);
  await page.mouse.wheel(0, 100);
  const popup = page.getByTestId("scroll-boundary-popup");
  await expect.poll(() => popup.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await popup.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await page.mouse.wheel(0, 300);
  // Two animation frames allow native scrolling to settle without a wall-clock sleep.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
}

async function supportsTouchScrollingInPopup(page: Page, context: BrowserContext) {
  await installApi(context);
  await openProbe(page);
  await page.evaluate(() => {
    document.body.style.height = "3000px";
  });
  await page.getByRole("combobox", { name: "Scroll options" }).tap();
  const list = page.getByRole("option").first().locator("..");
  await expect(list).toHaveCSS("overflow-y", "auto");
  await expect(list).toHaveCSS("overscroll-behavior-y", "contain");
  const scrollPosition = await page.evaluate(() => window.scrollY);

  // Untrusted touch events exercise listeners, not native scrolling. Test layout separately.
  const points = await list.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    for (const type of ["touchstart", "touchmove"]) {
      window.addEventListener(
        type,
        (event) => element.setAttribute(`data-${type}-prevented`, String(event.defaultPrevented)),
        { once: true },
      );
    }
    return { x: bounds.left + bounds.width / 2, startY: bounds.bottom - 20, endY: bounds.top + 20 };
  });
  for (const type of ["touchstart", "touchmove", "touchend"]) {
    const touch = {
      identifier: 1,
      clientX: points.x,
      clientY: type === "touchstart" ? points.startY : points.endY,
    };
    await list.dispatchEvent(type, {
      bubbles: true,
      cancelable: true,
      touches: type === "touchend" ? [] : [touch],
      targetTouches: type === "touchend" ? [] : [touch],
      changedTouches: [touch],
    });
  }
  await expect(list).toHaveAttribute("data-touchstart-prevented", "false");
  await expect(list).toHaveAttribute("data-touchmove-prevented", "false");

  await page.getByRole("option", { name: "Option 40", exact: true }).scrollIntoViewIfNeeded();
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollPosition);
  await page.getByRole("option", { name: "Option 40", exact: true }).tap();
  await expect(page.getByLabel("scroll selection", { exact: true })).toHaveText("39");
  await expect(page.getByRole("combobox", { name: "Scroll options" })).toHaveText("Option 40", {
    useInnerText: true,
  });
}

test("keeps the popup list scrollable and contains background scrolling", async ({
  page,
  context,
  isMobile,
}) => {
  if (isMobile) await supportsTouchScrollingInPopup(page, context);
  else await containsNativeWheelScrollingAtPopupBoundary(page, context);
});
