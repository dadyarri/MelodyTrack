import { type BrowserContext, expect, type Page, test } from "@playwright/test";

const staffId = "019a2c63-8c00-7000-8000-000000000101";
const otherStaffId = "019a2c63-8c00-7000-8000-000000000102";
const requestId = "019a2c63-8c00-7000-8000-000000000103";

type VacationRequestFixture = {
  id: string;
  authorId: string;
  state: "pending" | "approved" | "rejected" | "withdrawn";
  startsAt: string;
  endsAt: string;
  targetVacationId: string | null;
  isDeletion: boolean;
  comment: string;
  decisionComment: string | null;
  resultVacationId: string | null;
  revision: number;
  name?: string;
};

type VacationFixture = {
  id: string;
  subjectType: "staff" | "client";
  subjectId: string;
  startsAt: string;
  endsAt: string;
  comment: string;
  name: string;
  isDeleted: boolean;
  revision: number;
};

async function installApi(
  context: BrowserContext,
  options: {
    role?: "teacher" | "superuser";
    requests?: VacationRequestFixture[];
    vacations?: VacationFixture[];
  } = {},
) {
  const role = options.role ?? "teacher";
  const requests = [...(options.requests ?? [])];
  const submitted: Record<string, unknown>[] = [];
  const pageQueries: URLSearchParams[] = [];
  const vacationPageQueries: URLSearchParams[] = [];
  const requestPage = (url: URL) => {
    const query = url.searchParams;
    pageQueries.push(new URLSearchParams(query));
    const state = query.get("state") ?? "all";
    const needle = (query.get("q") ?? "").toLocaleLowerCase("ru");
    const matches = requests.filter(
      (item) =>
        (state === "all" || item.state === state) &&
        (!needle || (item.name ?? "").toLocaleLowerCase("ru").includes(needle)),
    );
    const sort = query.get("sort") || "startsAt:desc";
    for (const entry of sort.split(",").reverse()) {
      const [key, direction] = entry.split(":");
      matches.sort((left, right) => {
        const a = String(left[key as keyof VacationRequestFixture] ?? "");
        const b = String(right[key as keyof VacationRequestFixture] ?? "");
        const order = a.localeCompare(b, "ru", { numeric: true, sensitivity: "base" });
        return direction === "desc" ? -order : order;
      });
    }
    const pageSize = Number(query.get("pageSize") ?? 20);
    const requestedPage = Number(query.get("page") ?? 1);
    const totalPages = Math.ceil(matches.length / pageSize);
    const page = Math.max(1, Math.min(requestedPage, totalPages || 1));
    return {
      items: matches.slice((page - 1) * pageSize, page * pageSize),
      page,
      pageSize,
      totalCount: matches.length,
      totalPages,
    };
  };
  await context.route("**/api/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (!pathname.startsWith("/api/")) return route.continue();
    const json = (body: unknown) => route.fulfill({ status: 200, json: body });

    if (pathname === "/api/auth/staff/restore")
      return json({
        accessToken: "synthetic-access",
        refreshToken: "synthetic-refresh",
        staffId,
        expiresIn: 300,
      });
    if (pathname === "/api/auth/me")
      return json({
        staffId,
        login: "browser.vacation-test",
        firstName: "Тестовый",
        lastName: "Сотрудник",
        role,
        permissions:
          role === "teacher"
            ? [
                {
                  permission: "ownAbsenceRequests",
                  allowed: true,
                  dataScope: "available",
                  timeScope: "any",
                },
              ]
            : [],
      });
    if (pathname === "/api/changes/events")
      return route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: ": connected\n\n",
      });
    if (pathname === "/api/releases/current")
      return json({ version: "2026.12.1", codename: null, codenameMeaning: null });
    if (pathname === "/api/releases")
      return json({
        currentVersion: "2026.12.1",
        page: 1,
        pageSize: 20,
        totalCount: 0,
        totalPages: 0,
        hasNextPage: false,
        releases: [],
      });
    if (pathname.endsWith("/notifications")) return json([]);
    if (pathname === "/api/vacations/subjects") {
      const id = new URL(request.url()).searchParams.get("id");
      return json({
        items: id ? [{ id, name: "Тестовый сотрудник" }] : [],
        hasMore: false,
      });
    }
    if (pathname === "/api/vacations/page" && request.method() === "GET") {
      const query = new URL(request.url()).searchParams;
      vacationPageQueries.push(new URLSearchParams(query));
      const now = Date.now();
      const matches = (options.vacations ?? []).filter((item) => {
        const state =
          new Date(item.endsAt).getTime() <= now
            ? "completed"
            : new Date(item.startsAt).getTime() <= now
              ? "ongoing"
              : "upcoming";
        return (
          item.subjectType === (query.get("subjectType") ?? "staff") &&
          (!query.get("state") ||
            query.get("state") === "all" ||
            (!item.isDeleted && query.get("state") === state))
        );
      });
      return json({
        items: matches,
        page: 1,
        pageSize: 20,
        totalCount: matches.length,
        totalPages: matches.length ? 1 : 0,
      });
    }
    if (pathname === "/api/vacation-requests/page" && request.method() === "GET")
      return json(requestPage(new URL(request.url())));
    if (pathname === "/api/vacations" && request.method() === "GET") return json([]);
    if (pathname === `/api/vacation-requests/${requestId}/history`)
      return json([
        {
          sequence: 1,
          commandId: "019a2c63-8c00-7000-8000-000000000104",
          actorId: { value: otherStaffId },
          actorName: "Тестовый Согласующий",
          action: "request-rejected",
          at: "2026-12-01T08:00:00Z",
          beforePeriod: null,
          afterPeriod: null,
          comment: null,
          decisionComment: "Синтетическое решение",
        },
      ]);
    if (pathname === "/api/vacation-requests" && request.method() === "GET") return json(requests);
    if (pathname === "/api/vacation-requests" && request.method() === "POST") {
      const command = request.postDataJSON() as Record<string, unknown>;
      submitted.push(command);
      requests.push({
        id: String(command.id),
        authorId: staffId,
        state: "pending",
        startsAt: String(command.startsAt),
        endsAt: String(command.endsAt),
        targetVacationId: (command.targetVacationId as string | null) ?? null,
        isDeletion: Boolean(command.isDeletion),
        comment: String(command.comment),
        decisionComment: null,
        resultVacationId: null,
        revision: 1,
        name: "Тестовый Сотрудник",
      });
      return route.fulfill({ status: 204, body: "" });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  return { submitted, pageQueries, vacationPageQueries };
}

async function openVacations(page: Page) {
  await page.goto("/vacations");
  const deferGuide = page.getByRole("button", { name: "Отложить", exact: true });
  await expect(deferGuide).toBeVisible();
  await deferGuide.click();
  await expect(page.getByRole("heading", { name: "Отпуска", exact: true })).toBeVisible();
}

async function fillPeriod(dialog: ReturnType<Page["getByRole"]>) {
  await dialog.getByRole("button", { name: /^Период отпуска:/ }).click();
  const calendar = dialog.page().getByRole("dialog", { name: "Календарь", exact: true });
  const heading = calendar.locator("[aria-live='polite']");
  const months = [
    "январь",
    "февраль",
    "март",
    "апрель",
    "май",
    "июнь",
    "июль",
    "август",
    "сентябрь",
    "октябрь",
    "ноябрь",
    "декабрь",
  ];
  const shown = ((await heading.textContent()) ?? "").toLowerCase();
  const year = Number(shown.match(/\d{4}/)?.[0]);
  const month = months.findIndex((name) => shown.includes(name));
  expect(Number.isFinite(year) && month >= 0).toBe(true);
  const distance = (2027 - year) * 12 + 6 - month;
  for (let step = 0; step < Math.abs(distance); step++) {
    await calendar
      .getByRole("button", {
        name: distance > 0 ? "Следующий месяц" : "Предыдущий месяц",
        exact: true,
      })
      .click();
  }
  await calendar.getByRole("button", { name: /, 1 июля 2027/ }).click();
  await calendar.getByRole("button", { name: /, 4 июля 2027/ }).click();
  await dialog.getByLabel("Начало отпуска", { exact: true }).fill("09:15");
  await dialog.getByLabel("Начало отпуска", { exact: true }).press("Enter");
  await dialog.getByLabel("Окончание отпуска", { exact: true }).fill("18:30");
  await dialog.getByLabel("Окончание отпуска", { exact: true }).press("Enter");
}

test("submits an own vacation request only with a comment and after preview", async ({
  page,
  context,
}) => {
  const api = await installApi(context);
  await openVacations(page);

  await page.getByRole("button", { name: "Подать заявку" }).click();
  const dialog = page.getByRole("dialog", { name: "Заявка на отпуск" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Предпросмотр" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Добавьте обязательный комментарий.");
  expect(api.submitted).toHaveLength(0);

  await fillPeriod(dialog);
  await dialog.getByLabel("Комментарий (обязательно)").fill("Плановый отпуск, синтетический тест.");
  await dialog.getByRole("button", { name: "Предпросмотр" }).click();
  const preview = dialog.getByRole("region", { name: "Предпросмотр отпуска" });
  await expect(preview).toBeVisible();
  await dialog.getByRole("button", { name: "Отправить заявку" }).click();

  await expect.poll(() => api.submitted.length).toBe(1);
  expect(api.submitted[0]).toMatchObject({ comment: "Плановый отпуск, синтетический тест." });
  await expect(page.getByRole("table")).toContainText("Ожидает");
});

test("keeps a supervisor's staff-period approval disabled until schedule preview exists", async ({
  page,
  context,
}) => {
  const pending: VacationRequestFixture = {
    id: requestId,
    authorId: otherStaffId,
    state: "pending",
    startsAt: "2027-07-01T06:15:00Z",
    endsAt: "2027-07-04T15:30:00Z",
    targetVacationId: null,
    isDeletion: false,
    comment: "Синтетическая заявка на отпуск.",
    decisionComment: null,
    resultVacationId: null,
    revision: 1,
    name: "Тестовый Сотрудник",
  };
  const api = await installApi(context, { role: "superuser", requests: [pending] });
  await openVacations(page);

  await page.getByRole("tab", { name: "Заявки сотрудников", exact: true }).click();
  await page
    .getByRole("table", { name: "Заявки на отпуск", exact: true })
    .getByRole("row")
    .nth(1)
    .click();
  await page.getByRole("button", { name: "Одобрить", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Одобрить заявку" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Предпросмотр" }).click();
  const preview = dialog.getByRole("region", { name: "Предпросмотр отпуска" });
  await expect(preview).toContainText("проверка пересечений с занятиями ещё не подключена");
  await expect(dialog.getByRole("button", { name: "Одобрить" })).toBeDisabled();
  expect(api.submitted).toHaveLength(0);
});

test("fits the vacation editor within each configured viewport", async ({
  page,
  context,
}, testInfo) => {
  await installApi(context);
  await openVacations(page);
  await page.getByRole("button", { name: "Подать заявку" }).click();
  const dialog = page.getByRole("dialog", { name: "Заявка на отпуск" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS("transform", "none");

  const box = await dialog.boundingBox();
  const viewport = page.viewportSize();
  expect(box).not.toBeNull();
  expect(viewport).not.toBeNull();
  if (!box || !viewport) throw new Error("The vacation dialog must have a viewport and bounds.");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  await page.screenshot({ path: testInfo.outputPath("vacation-editor.png") });
});

test("shows the history actor's name without exposing their identifier", async ({
  page,
  context,
}) => {
  await installApi(context);
  await openVacations(page);

  await page.goto(`/vacations?request=${requestId}&view=history`);
  const history = page.getByRole("dialog", { name: "История заявки" });
  await expect(history).toContainText("Автор: Тестовый Согласующий");
  await expect(history).not.toContainText(otherStaffId);
});

test("opens a linked request with review actions and keeps history separate", async ({
  page,
  context,
}) => {
  await installApi(context, {
    role: "superuser",
    requests: [
      {
        id: requestId,
        authorId: otherStaffId,
        state: "pending",
        startsAt: "2027-07-01T06:15:00Z",
        endsAt: "2027-07-04T15:30:00Z",
        targetVacationId: null,
        isDeletion: false,
        comment: "Заявка из уведомления",
        decisionComment: null,
        resultVacationId: null,
        revision: 1,
        name: "Сотрудник",
      },
    ],
  });
  await openVacations(page);

  await page.goto(`/vacations?request=${requestId}`);

  const details = page.getByRole("dialog", { name: "Заявка на отпуск", exact: true });
  await expect(details).toContainText("Заявка из уведомления");
  await expect(details.getByRole("button", { name: "Одобрить", exact: true })).toBeVisible();
  await expect(details.getByRole("button", { name: "Отклонить", exact: true })).toBeVisible();
  await details.getByRole("button", { name: "История", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "История заявки", exact: true })).toBeVisible();
  await expect(details).toHaveCount(0);
});

test("loads sorted pages and searches requests by employee name on the server", async ({
  page,
  context,
}) => {
  const requests: VacationRequestFixture[] = Array.from({ length: 25 }, (_, index) => ({
    id: `019a2c63-8c00-7000-8000-${String(index + 201).padStart(12, "0")}`,
    authorId: staffId,
    state: "pending",
    startsAt: `2027-07-${String(index + 1).padStart(2, "0")}T06:15:00Z`,
    endsAt: `2027-07-${String(index + 1).padStart(2, "0")}T15:30:00Z`,
    targetVacationId: null,
    isDeletion: false,
    comment: `Синтетическая заявка ${String(index + 1).padStart(2, "0")}`,
    name: `Сотрудник ${String(index + 1).padStart(2, "0")}`,
    decisionComment: null,
    resultVacationId: null,
    revision: 1,
  }));
  const api = await installApi(context, { requests });
  await openVacations(page);
  const collection = page.getByRole("region", { name: "Заявки на отпуск", exact: true });
  const table = collection.getByRole("table");

  await expect(table.getByRole("row")).toHaveCount(21);
  await expect(table.getByRole("row").nth(1)).toContainText("Сотрудник 25");
  await expect(table).not.toContainText("Синтетическая заявка");
  await table.getByRole("row").nth(1).click();
  const details = page.getByRole("dialog", { name: "Заявка на отпуск", exact: true });
  await expect(details).toContainText("Синтетическая заявка 25");
  await details.getByRole("button", { name: "Закрыть", exact: true }).click();
  await collection.getByRole("button", { name: "Страница 2", exact: true }).click();
  await expect(table.getByRole("row")).toHaveCount(6);
  await expect(table.getByRole("row").nth(1)).toContainText("Сотрудник 05");

  await expect
    .poll(() =>
      api.pageQueries.some(
        (query) => query.get("page") === "2" && query.get("sort") === "startsAt:desc",
      ),
    )
    .toBe(true);
  await collection.getByRole("button", { name: "Сортировка: Период" }).click();
  await collection.getByRole("button", { name: "Сортировка: Период" }).click();
  await expect(table.getByRole("row").nth(1)).toContainText("Сотрудник 01");
  await expect
    .poll(() => api.pageQueries.some((query) => query.get("sort") === "startsAt:asc"))
    .toBe(true);
  await collection.getByRole("searchbox").fill("Сотрудник 25");
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table).toContainText("Сотрудник 25");
  await expect(collection.getByText("1–1 из 1", { exact: true })).toBeVisible();
  await expect
    .poll(() => api.pageQueries.some((query) => query.get("q") === "Сотрудник 25"))
    .toBe(true);
});

test("opens client vacations without choosing a client and filters their date status on the server", async ({
  page,
  context,
}) => {
  const base = {
    subjectType: "client" as const,
    subjectId: "019a2c63-8c00-7000-8000-000000000301",
    comment: "Синтетический комментарий",
    isDeleted: false,
    revision: 1,
  };
  const api = await installApi(context, {
    role: "superuser",
    vacations: [
      {
        ...base,
        id: "019a2c63-8c00-7000-8000-000000000302",
        name: "Клиент Предстоящий",
        startsAt: "2099-01-01T09:00:00Z",
        endsAt: "2099-01-02T09:00:00Z",
      },
      {
        ...base,
        id: "019a2c63-8c00-7000-8000-000000000303",
        name: "Клиент Завершенный",
        startsAt: "2000-01-01T09:00:00Z",
        endsAt: "2000-01-02T09:00:00Z",
      },
    ],
  });
  await openVacations(page);
  await expect(page.getByRole("tab", { selected: true })).toHaveText("Заявки сотрудников");
  await page.getByRole("tab", { name: "Отпуска клиентов", exact: true }).click();
  const collection = page.getByRole("region", { name: "Отпуска", exact: true });
  await expect(collection.getByRole("table")).toContainText("Клиент Предстоящий");
  await expect(collection.getByRole("table")).toContainText("Клиент Завершенный");
  await expect(collection.getByRole("combobox", { name: "Клиент", exact: true })).toHaveCount(0);
  await expect(collection.getByRole("searchbox")).toHaveAttribute("placeholder", "Поиск по ФИО");
  await collection.getByRole("combobox", { name: "Статус отпусков", exact: true }).click();
  await page.getByRole("option", { name: "Предстоит", exact: true }).click();
  await expect(collection.getByRole("table")).toContainText("Клиент Предстоящий");
  await expect(collection.getByRole("table")).not.toContainText("Клиент Завершенный");
  await expect
    .poll(() =>
      api.vacationPageQueries.some(
        (query) =>
          query.get("subjectType") === "client" &&
          query.get("state") === "upcoming" &&
          !query.has("clientId"),
      ),
    )
    .toBe(true);
});
