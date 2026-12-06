import {
  createAuthProvider,
  createChangeRequest,
  createExperiment,
  createGrant,
  createSink,
  createWebhook,
  getExperiment,
} from "@flagnetic/api";
import { expect, test } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/axe";
import {
  type Credentials,
  managementClient,
  must,
  protectProduction,
  seedMember,
  seedProject,
  signIn,
  type SignInWords,
  submitSignIn,
  unprotectProduction,
} from "../support/console";
import {
  choose,
  environmentPicker,
  flagTab,
  seedFlag,
  stringFlag,
  writeConfiguration,
} from "../support/flags";
import { admin } from "../support/instance";
import { runningExperimentInProduction } from "../support/experiments";
import { readKeycloak } from "../support/keycloak";
import { configureSmtp, removeSmtp } from "../support/mailpit";
import { sdkRequest, seedSdkKey } from "../support/sdk";
import { documentWithFlagToggled } from "../support/transfer";

/**
 * A member who never chose a language, in a browser that asks for Russian:
 * the console follows the browser from the sign-in page on, and every
 * string, server refusal and list it builds reads in Russian.
 */
test.use({ locale: "ru-RU" });

const password = "harness-birch-samovar-4417";

/** The sign-in page as it reads in Russian. */
const russian: SignInWords = {
  email: "Почта",
  password: "Пароль",
  submit: "Войти",
  next: "Продолжить",
};

test.describe("the console in Russian", () => {
  test.describe.configure({ mode: "serial" });

  let olga: Credentials & { id: string; name: string };
  let anna: Credentials & { id: string; name: string };
  let project: string;
  test.beforeAll(async () => {
    olga = await seedMember("olga", "Ольга Ладыженская", password);
    anna = await seedMember("anna", "Анна Берёзова", password);
    project = await seedProject("tula");
    must(
      `granting maintainer in ${project}`,
      await createGrant({
        client: managementClient(),
        path: { project },
        body: { member: anna.id, role: "maintainer" },
      }),
    );
    must(
      `granting viewer in ${project}`,
      await createGrant({
        client: managementClient(),
        path: { project },
        body: { member: olga.id, role: "viewer" },
      }),
    );
  });

  test("signs in, refusing a wrong password in Russian first", async ({ page }) => {
    await page.goto("/sign-in");
    await expect(page.locator("html")).toHaveAttribute("lang", "ru");
    await expect(page.getByRole("heading", { name: "Войти", level: 1 })).toBeVisible();
    await expectNoSeriousViolations(page, "the sign-in page in Russian");

    await submitSignIn(page, { email: olga.email, password: "not-the-password-at-all" }, russian);
    await expect(page.getByRole("alert")).toHaveText("Неверный адрес почты или пароль.");
    await expect(page).toHaveURL(/\/sign-in/);

    await signIn(page, olga, russian);
    await expect(page.locator("html")).toHaveAttribute("lang", "ru");
  });

  test("reads the shell in Russian, with the reason a viewer's action is disabled", async ({
    page,
  }) => {
    await signIn(page, olga, russian);
    await page.goto(`/projects/${project}/environments`);

    await expect(page.getByRole("heading", { name: "Окружения", level: 1 })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "ru");
    const screens = page.getByRole("navigation", { name: "Проект" });
    await expect(screens.getByRole("link", { name: "Окружения" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(screens).toContainText("Активность");
    await expect(page.getByRole("button", { name: olga.name, exact: true })).toBeVisible();

    // The roles holding the permission are joined as Russian joins a list.
    const create = page.getByRole("button", { name: "Новое окружение" });
    await expect(create).toHaveAttribute("aria-disabled", "true");
    await expect(create).toHaveAccessibleDescription(
      "Нужно право управлять окружениями, оно есть у ролей Владелец и Мейнтейнер.",
    );
    await expectNoSeriousViolations(page, "the project shell in Russian");

    // The sidebar's settings group, open by itself on one of its screens.
    await page.goto(`/projects/${project}/members`);
    const settings = page.getByRole("navigation", { name: "Настройки", exact: true });
    await expect(settings.getByRole("button", { name: "Настройки", exact: true })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(settings.getByRole("link", { name: "Участники" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(page.getByRole("navigation", { name: "Навигационная цепочка" })).toContainText(
      "Настройки проекта",
    );
  });

  test("saves a form and translates the server's refusal of another", async ({ page }) => {
    await signIn(page, olga, russian);
    await page.goto("/settings/profile");
    await expect(page.getByRole("heading", { name: "Личные настройки", level: 1 })).toBeVisible();

    await page.getByLabel("Отображаемое имя").fill("Ольга Александровна");
    await page.getByRole("button", { name: "Сохранить" }).click();
    // The toast is checked with the page once it has faded in: halfway, its
    // text is paler than it will be.
    const saved = page.locator("[data-sonner-toast]").filter({ hasText: "Профиль сохранён." });
    await expect(saved).toHaveCSS("opacity", "1");
    await expect(
      page.getByRole("button", { name: "Ольга Александровна", exact: true }),
    ).toBeVisible();

    // The server refuses by code and points at the field; the console
    // writes the message in Russian on that field.
    await page.goto("/settings/sign-in-methods");
    const current = page.getByLabel("Текущий пароль");
    await current.fill("not-the-password-at-all");
    await page.getByLabel("Новый пароль", { exact: true }).fill(`${password}-new`);
    await page.getByLabel("Повторите новый пароль").fill(`${password}-new`);
    await page.getByRole("button", { name: "Сменить пароль" }).click();
    await expect(page.getByText("Это не ваш текущий пароль.")).toBeVisible();
    await expect(current).toHaveAttribute("aria-invalid", "true");
    await expectNoSeriousViolations(page, "the sign-in methods with a refusal in Russian");
  });

  test("reads a flag's page in Russian, with its rule, its history and why a viewer cannot edit it", async ({
    page,
  }) => {
    await seedFlag(project, stringFlag("promo_banner", { name: "Промобаннер" }));
    await writeConfiguration(project, "promo_banner", "development", () => ({
      rules: [
        {
          description: "Россия",
          conditions: [{ kind: "attribute", attribute: "country", op: "eq", value: "RU" }],
          serve: { kind: "variation", variation: "treatment" },
        },
      ],
    }));
    await signIn(page, olga, russian);
    await page.goto(`/projects/${project}/flags/promo_banner?environment=development`);

    await expect(page.getByRole("heading", { name: "Промобаннер", level: 1 })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "ru");
    await expect(page.getByRole("combobox", { name: "Вариант для остальных" })).toBeDisabled();
    await expect(page.getByRole("region", { name: "Правило 1", exact: true })).toBeVisible();
    await expectNoSeriousViolations(page, "the flag's page in Russian");

    await flagTab(page, "Настройки").click();
    const definition = page.getByRole("region", { name: "Определение" });
    await expect(definition.getByRole("status")).toContainText("Нужно право изменять флаги");
    await expect(definition.getByRole("button", { name: "Сохранить определение" })).toBeDisabled();

    await flagTab(page, "История").click();
    await expect(flagTab(page, "История")).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("table", { name: "История флага" })).toContainText(
      "Конфигурация изменена",
    );
    await expectNoSeriousViolations(page, "the flag's history in Russian");
  });

  test("reads an environment's SDK keys and SDKs in Russian, with the reason a viewer cannot create a key", async ({
    page,
  }) => {
    await seedSdkKey(project, "staging", { kind: "server", name: "бэкенд" });
    await seedSdkKey(project, "staging", { kind: "client", name: "витрина" });
    await signIn(page, olga, russian);
    await page.goto(`/projects/${project}/environments/staging/sdk-keys`);

    await expect(page.getByRole("heading", { name: "staging", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "Скачать ruleset" })).toBeVisible();
    const tabs = page.getByRole("navigation", { name: "Окружение" });
    await expect(tabs.getByRole("link", { name: "SDK-ключи", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    const keys = page.getByRole("table", { name: "SDK-ключи" });
    for (const header of ["Название", "Вид", "ID ключа", "Статус", "Разрешённые источники"]) {
      await expect(keys.getByRole("columnheader", { name: header })).toBeVisible();
    }
    await expect(keys.getByRole("row", { name: /бэкенд/ })).toContainText("Серверный");
    await expect(keys.getByRole("row", { name: /витрина/ })).toContainText("Клиентский");
    await expect(keys.getByRole("row", { name: /бэкенд/ })).toContainText("Действует");
    const create = page.getByRole("button", { name: "Новый SDK-ключ" });
    await expect(create).toHaveAttribute("aria-disabled", "true");
    await expect(create).toHaveAccessibleDescription(/Нужно право управлять SDK-ключами/);
    await expectNoSeriousViolations(page, "the SDK keys tab in Russian");

    await tabs.getByRole("link", { name: "SDK", exact: true }).click();
    await expect(
      page.getByText("Пока ни один SDK не обращался к этому окружению.", { exact: false }),
    ).toBeVisible();
    await expectNoSeriousViolations(page, "the SDKs tab in Russian");
  });

  test("reads the protection switch in Russian, disabled for a viewer with the reason", async ({
    page,
  }) => {
    await signIn(page, olga, russian);
    await page.goto(`/projects/${project}/environments/production/settings`);

    await expect(page.getByRole("switch", { name: "Защищено" })).toBeDisabled();
    await expect(page.getByText(/Нужно право защищать окружения/)).toBeVisible();
    await expectNoSeriousViolations(page, "the protection switch in Russian");
  });

  test("reads the kill switch of a protected environment in Russian, asking for the key", async ({
    page,
  }) => {
    const flag = "oplata_v2";
    await seedFlag(project, stringFlag(flag));
    await unprotectProduction(project);
    await writeConfiguration(project, flag, "production", () => ({ on: true }));
    await protectProduction(project);

    await signIn(page, anna, russian);
    await page.goto(`/projects/${project}/flags/${flag}?environment=production`);
    await expect(environmentPicker(page)).toHaveAccessibleName(/Production\s*Защищено/);
    await page.getByRole("button", { name: "Kill switch" }).click();
    const dialog = page.getByRole("dialog", {
      name: `Kill switch: ${flag} в окружении Production`,
    });
    await dialog.getByLabel("Причина").fill("Платежи не проходят у провайдера");
    const confirm = dialog.getByRole("button", { name: "Выключить" });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel(`Введите ${flag} для подтверждения`).fill(flag);
    await expect(confirm).toBeEnabled();
    await expectNoSeriousViolations(page, "the kill switch of a protected environment in Russian");
  });

  test("reads the keys dialogs in Russian", async ({ page }) => {
    await signIn(page, anna, russian);
    await page.goto(`/projects/${project}/environments/staging/sdk-keys`);

    await page.getByRole("button", { name: "Новый SDK-ключ" }).click();
    const create = page.getByRole("dialog", { name: "Новый SDK-ключ" });
    await expect(create).toBeVisible();
    await expectNoSeriousViolations(page, "the new SDK key dialog in Russian");
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: /^Действия: бэкенд \(/ }).click();
    await page.getByRole("menuitem", { name: /^Ротировать ключ бэкенд/ }).click();
    await expect(page.getByRole("dialog", { name: "Ротировать ключ бэкенд" })).toBeVisible();
    await expectNoSeriousViolations(page, "the rotate dialog in Russian");
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: /^Действия: витрина \(/ }).click();
    await page.getByRole("menuitem", { name: /^Отозвать ключ витрина/ }).click();
    await expect(page.getByRole("dialog", { name: "Отозвать ключ витрина" })).toBeVisible();
    await expectNoSeriousViolations(page, "the revoke dialog in Russian");
  });

  test("reads the Discovered attributes in Russian, declare and dismiss included", async ({
    page,
  }) => {
    const client = await seedSdkKey(project, "staging", { kind: "client", name: "приложение" });
    const body = (attributes: Record<string, unknown>) => ({
      body: { context: { units: { user: "u-1" }, attributes } },
    });
    await sdkRequest(client, "/evaluate", body({ plan: "pro", level: 3 }));
    await sdkRequest(client, "/evaluate", body({ plan: "free", level: "gold" }));

    await signIn(page, anna, russian);
    await page.goto(`/projects/${project}/attributes`);
    await page.getByRole("link", { name: /^Обнаруженные/ }).click();
    const level = page.getByRole("row", { name: /^level/ });
    await expect(async () => {
      await page.reload();
      await expect(level).toContainText("Строка", { timeout: 1_000 });
    }).toPass({ timeout: 20_000, intervals: [1_000] });
    await expect(level).toContainText("Число, Строка");
    await expectNoSeriousViolations(page, "the Discovered tab in Russian");

    await page.getByRole("button", { name: "Объявить level" }).click();
    await expect(page.getByRole("dialog", { name: "Объявить level" })).toBeVisible();
    await expectNoSeriousViolations(page, "the declare dialog in Russian");
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Скрыть plan" }).click();
    await expect(page.getByRole("dialog", { name: "Скрыть plan" })).toBeVisible();
    await expectNoSeriousViolations(page, "the dismiss dialog in Russian");
  });

  test("reads the change requests awaiting a decision and one change request in Russian", async ({
    page,
  }) => {
    await seedFlag(project, stringFlag("checkout_banner"));
    const proposed = must(
      "proposing a change to checkout_banner",
      await createChangeRequest({
        client: managementClient(),
        path: { project },
        body: {
          kind: "flag_configuration",
          flag: "checkout_banner",
          environment: "production",
          title: "Включить баннер",
          proposed: { on: true, off_variation: "control", fallthrough: "treatment" },
          open: true,
        },
      }),
    );

    await signIn(page, anna, russian);
    await page.goto(`/projects/${project}/change-requests?tab=awaiting`);
    await expect(
      page.getByRole("heading", { name: "Запросы на изменение", level: 1 }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("group", { name: "Представление" })
        .getByRole("button", { name: "Ждут моего решения" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      page
        .getByRole("navigation", { name: "Проект" })
        .getByText("1 запрос на изменение ждёт вашего решения"),
    ).toBeAttached();
    await expectNoSeriousViolations(page, "the change requests in Russian");

    await page.goto(`/projects/${project}/change-requests/${proposed.id}`);
    await expect(page.getByRole("heading", { name: "Включить баннер", level: 1 })).toBeVisible();
    await expect(page.getByText("Открыт", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Отклонить", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Отклонить запрос на изменение" })).toBeVisible();
    await expectNoSeriousViolations(page, "the reject dialog in Russian");
  });

  test("proposes a change to a protected environment in Russian", async ({ page }) => {
    await seedFlag(project, stringFlag("checkout_promo"));
    await signIn(page, anna, russian);
    await page.goto(`/projects/${project}/flags/checkout_promo?environment=production`);
    await expect(
      page.getByText(/Окружение защищено, поэтому изменения проходят через запрос на изменение/),
    ).toBeVisible();

    await choose(page, "Вариант для остальных", "treatment");
    await page.getByRole("button", { name: "Предложить", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Предложить изменение" });
    await expect(dialog.getByLabel("Время применения")).toBeVisible();
    await expectNoSeriousViolations(page, "the propose dialog in Russian");
    await dialog.getByRole("button", { name: "Предложить", exact: true }).click();
    await expect(dialog.getByText("Введите заголовок.")).toBeVisible();
  });

  test("reads the experiments, an experiment's page and its start and stop dialogs in Russian", async ({
    page,
  }) => {
    const own = await seedProject("tula-exp");
    must(
      `granting viewer in ${own}`,
      await createGrant({
        client: managementClient(),
        path: { project: own },
        body: { member: olga.id, role: "viewer" },
      }),
    );
    await seedFlag(own, stringFlag("checkout_cta"));
    must(
      "creating cta_copy",
      await createExperiment({
        client: managementClient(),
        path: { project: own },
        body: {
          key: "cta_copy",
          name: "Текст кнопки",
          hypothesis: "Короткий текст повышает конверсию.",
          flag: "checkout_cta",
          unit_type: "user",
          variations: [
            { variation: "control", weight: 5000 },
            { variation: "treatment", weight: 5000 },
          ],
          expected_end_at: "2027-01-31",
        },
      }),
    );
    await writeConfiguration(own, "checkout_cta", "development", () => ({
      rules: [
        {
          description: "Бета-тестеры",
          conditions: [],
          serve: { kind: "experiment", experiment: "cta_copy" },
        },
      ],
    }));

    // A viewer is told in Russian which roles may create experiments.
    await signIn(page, olga, russian);
    await page.goto(`/projects/${own}/experiments`);
    await expect(page.getByRole("heading", { name: "Эксперименты", level: 1 })).toBeVisible();
    await expect(
      page.getByRole("row").filter({ has: page.getByText("cta_copy", { exact: true }) }),
    ).toContainText("Черновик");
    await expect(page.getByRole("button", { name: "Новый эксперимент" }).first()).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    // The views and the facets in the toolbar read in Russian.
    await expect(page.getByRole("button", { name: "Требует внимания" })).toBeVisible();
    await page.getByRole("button", { name: "Статус" }).click();
    await expect(
      page.getByRole("group", { name: "Статус" }).getByRole("checkbox", { name: "Черновик" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expectNoSeriousViolations(page, "the experiments in Russian");

    // The admin starts and stops it through dialogs that name what changes.
    await page.context().clearCookies();
    await signIn(page, admin, russian);
    await page.goto(`/projects/${own}/experiments/cta_copy`);
    await expect(page.getByRole("heading", { name: "Текст кнопки", level: 1 })).toBeVisible();
    await expect(page.getByText("Короткий текст повышает конверсию.")).toBeVisible();
    // The Overview lists the environment holding the rule; its cards, the
    // tabs and the "more" menu read in Russian too.
    await expect(
      page
        .getByRole("table", { name: "Окружения с правилом" })
        .getByRole("row", { name: /Development/ }),
    ).toContainText("Правило 1");
    await expect(
      page
        .getByRole("navigation", { name: "Эксперимент" })
        .getByRole("link", { name: "Результаты" }),
    ).toBeVisible();
    await expect(page.getByRole("region", { name: "Назначение" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Другие действия" })).toBeVisible();
    await expectNoSeriousViolations(page, "a draft experiment in Russian");

    await page.getByRole("button", { name: "Запустить", exact: true }).click();
    const start = page.getByRole("dialog", { name: "Запустить cta_copy" });
    await expect(start.getByRole("list", { name: "Изменяемые окружения" })).toContainText(
      "Development",
    );
    await expectNoSeriousViolations(page, "the start dialog in Russian");
    await start.getByRole("button", { name: "Запустить эксперимент" }).click();
    // A toast is checked once it has faded in: halfway, its text is paler.
    const started = page.locator("[data-sonner-toast]").filter({ hasText: "запущен." });
    await expect(started).toHaveCSS("opacity", "1");
    await expect(
      page
        .locator("span")
        .filter({ hasText: /^Запущен$/ })
        .first(),
    ).toBeVisible();

    await page.getByRole("button", { name: "Остановить", exact: true }).click();
    const stop = page.getByRole("dialog", { name: "Остановить cta_copy" });
    await choose(page, "Победивший вариант", "treatment");
    await expect(stop.getByRole("list", { name: "Переписываемые правила" })).toContainText(
      "treatment",
    );
    await expectNoSeriousViolations(page, "the stop dialog in Russian");
    await stop.getByRole("button", { name: "Остановить эксперимент" }).click();
    await expect(
      page.locator("[data-sonner-toast]").filter({ hasText: "Эксперимент cta_copy остановлен." }),
    ).toBeVisible();
    expect(
      must(
        "reading cta_copy",
        await getExperiment({
          client: managementClient(),
          path: { project: own, experiment: "cta_copy" },
        }),
      ).status,
    ).toBe("stopped");
  });

  test("reads the stale flags, a flag's evaluations and the event volume in Russian", async ({
    page,
  }) => {
    const own = await seedProject("tula-stale");
    await seedFlag(
      own,
      stringFlag("old_cleanup", {
        lifetime: "temporary",
        expected_removal_at: `${new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10)}T00:00:00Z`,
      }),
    );
    await signIn(page, admin, russian);

    await page.goto(`/projects/${own}/flags?view=stale`);
    await expect(
      page
        .getByRole("group", { name: "Представление" })
        .getByRole("button", { name: "Устаревшие" }),
    ).toHaveAttribute("aria-pressed", "true");
    const row = page
      .getByRole("row")
      .filter({ has: page.getByText("old_cleanup", { exact: true }) });
    await expect(row.getByText("Устаревший", { exact: true })).toHaveAccessibleDescription(
      "Причины устаревания: Пора удалить",
    );
    await page.getByRole("button", { name: /^Причины устаревания($|\W)/ }).click();
    await page.getByRole("checkbox", { name: "Rollout завершён", exact: true }).check();
    await page.keyboard.press("Escape");
    await expect(page.getByText("Нет флагов, подходящих под эти фильтры.")).toBeVisible();
    // The checked box settles; axe reads it once it has.
    await page.waitForFunction(() => document.getAnimations().length === 0);
    await expectNoSeriousViolations(page, "the stale flags in Russian");

    await page.goto(`/projects/${own}/flags/old_cleanup/evaluations?environment=staging`);
    const evaluations = page.getByRole("region", { name: "По данным SDK · Staging" });
    await expect(evaluations.getByText(/Последнее вычисление в SDK:/)).toContainText("Никогда");
    await expect(
      evaluations.getByText(
        "За эти дни ни один SDK не сообщил о вычислении флага в этом окружении.",
      ),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^Период:/ })).toBeVisible();
    await expectNoSeriousViolations(page, "a flag's evaluations in Russian");

    await page.goto(`/projects/${own}/event-volume`);
    await expect(page.getByRole("heading", { name: "Объём событий", level: 1 })).toBeVisible();
    await expect(page.getByRole("list", { name: "Легенда" })).toContainText("Сводки вычислений");
    await expect(page.getByText("За эти дни ни одно событие не потеряно.")).toBeVisible();
    await expectNoSeriousViolations(page, "the event volume in Russian");
  });

  test("proposes an experiment's stop and reads its change request in Russian", async ({
    page,
  }) => {
    const stopping = await seedProject("tula-stop");
    must(
      `granting maintainer in ${stopping}`,
      await createGrant({
        client: managementClient(),
        path: { project: stopping },
        body: { member: anna.id, role: "maintainer" },
      }),
    );
    await runningExperimentInProduction(stopping);

    await signIn(page, anna, russian);
    await page.goto(`/projects/${stopping}/experiments/cta_copy`);
    await page.getByRole("button", { name: "Остановить", exact: true }).click();
    const stop = page.getByRole("dialog", { name: "Остановить cta_copy" });
    await stop.getByLabel(/Убрать: его правила удаляются/).check();
    await stop.getByRole("button", { name: "Остановить эксперимент" }).click();
    const dialog = page.getByRole("dialog", { name: "Предложить изменение" });
    await expect(dialog.getByText(/защищено, поэтому изменить его напрямую нельзя/)).toBeVisible();
    await expectNoSeriousViolations(page, "the propose dialog of an experiment in Russian");
    await dialog.getByLabel("Заголовок").fill("Остановить эксперимент");
    await dialog.getByRole("button", { name: "Предложить", exact: true }).click();

    await expect(page).toHaveURL(/\/change-requests\/[0-9a-f-]{36}$/);
    await expect(
      page
        .locator("[data-sonner-toast]")
        .filter({ hasText: "Запрос на изменение открыт на проверку." }),
    ).toHaveCSS("opacity", "1");
    await expect(
      page.getByText("Останавливает эксперимент и удаляет правила, которые его отдают."),
    ).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Переписываемые правила" }).getByRole("listitem"),
    ).toHaveText(["Production, правило эксперимента 1: удаляется"]);
    await expectNoSeriousViolations(page, "an experiment change request in Russian");

    await page.goto(`/projects/${stopping}/change-requests`);
    await page.getByRole("button", { name: "Расписание", exact: true }).click();
    await expect(page.getByRole("radiogroup", { name: "Расписание", exact: true })).toBeVisible();
    await expectNoSeriousViolations(
      page,
      "the change requests with the schedule filter in Russian",
    );
  });

  test("reads the webhooks, their form and their delivery log in Russian", async ({ page }) => {
    const created = must(
      "creating a webhook",
      await createWebhook({
        client: managementClient(),
        path: { project },
        body: {
          name: "Чат релизов",
          url: "https://hooks.example.com/flagnetic",
          events: ["flag.kill_switch"],
          enabled: false,
        },
      }),
    );
    await signIn(page, anna, russian);
    await page.goto(`/projects/${project}/webhooks`);

    await expect(page.getByRole("heading", { name: "Вебхуки", level: 1 })).toBeVisible();
    const row = page
      .getByRole("table", { name: "Вебхуки" })
      .getByRole("row", { name: /Чат релизов/ });
    await expect(row).toContainText("Отключён");
    await expect(row).toContainText("1 тип событий");
    await expectNoSeriousViolations(page, "the webhooks list in Russian");

    await page.getByRole("button", { name: "Новый вебхук" }).click();
    const dialog = page.getByRole("dialog", { name: "Новый вебхук" });
    await expect(dialog.getByLabel("URL")).toBeVisible();
    await expect(dialog.getByRole("checkbox", { name: /^Все события/ })).toBeVisible();
    await expect(dialog.getByRole("checkbox", { name: /flag\.kill_switch/ })).toBeVisible();
    await expectNoSeriousViolations(page, "the new webhook dialog in Russian");
    await dialog.getByRole("button", { name: "Создать вебхук" }).click();
    await expect(dialog.getByText("Выберите хотя бы один тип событий.")).toBeVisible();
    await dialog.getByRole("button", { name: "Отмена" }).click();

    await page.goto(`/projects/${project}/webhooks/${created.id}/deliveries`);
    await expect(page.getByRole("heading", { name: "Чат релизов", level: 1 })).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Вебхук" }).getByRole("link", { name: "Доставки" }),
    ).toHaveAttribute("aria-current", "page");
    await expect(page.getByText("Этому вебхуку пока ничего не отправлялось.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Отправить тест" })).toBeDisabled();
    await expectNoSeriousViolations(page, "a webhook's delivery log in Russian");
  });
  test("reads the sinks, their form and a sink's settings in Russian", async ({ page }) => {
    const created = must(
      "creating a sink",
      await createSink({
        client: managementClient(),
        path: { project },
        body: {
          name: "Хранилище аналитики",
          kind: "clickhouse",
          clickhouse: {
            url: "https://clickhouse.example.com:8443",
            database: "analytics",
            username: "writer",
            password: "warehouse-password",
          },
        },
      }),
    );
    await signIn(page, anna, russian);
    await page.goto(`/projects/${project}/sinks`);

    await expect(page.getByRole("heading", { name: "Приёмники", level: 1 })).toBeVisible();
    const row = page
      .getByRole("table", { name: "Приёмники" })
      .getByRole("row", { name: /Хранилище аналитики/ });
    await expect(row).toContainText("ClickHouse");
    await expect(row).toContainText("Отключён");
    await expect(row).toContainText("Никогда");
    await expectNoSeriousViolations(page, "the sinks list in Russian");

    await page.getByRole("button", { name: "Новый приёмник" }).first().click();
    await expect(page.getByRole("dialog", { name: "Новый приёмник" })).toBeVisible();
    await expect(page.getByRole("radio", { name: /Объектное хранилище/ })).toBeVisible();
    await expect(page.getByLabel("Размер пакета")).toHaveAttribute("placeholder", "5000");
    await page.getByRole("button", { name: "Создать приёмник" }).click();
    await expect(page.getByText("Введите название.")).toBeVisible();
    await expectNoSeriousViolations(page, "the new sink form in Russian");

    await page.goto(`/projects/${project}/sinks/${created.id}/settings`);
    await expect(
      page.getByRole("heading", { name: "Хранилище аналитики", level: 1 }),
    ).toBeVisible();
    await expect(page.getByLabel("Пароль")).toHaveAttribute("placeholder", "***");
    await expect(page.getByText("Вид приёмника задаётся при создании")).toBeVisible();
    await expectNoSeriousViolations(page, "a sink's settings in Russian");
    const tabs = page.getByRole("navigation", { name: "Приёмник" });
    for (const [tab, empty] of [
      ["Недоставленные пакеты", "Недоставленных пакетов нет."],
      ["Пропуски", "События не терялись."],
    ]) {
      await tabs.getByRole("link", { name: tab! }).click();
      await expect(page.getByText(empty!)).toBeVisible();
      await expectNoSeriousViolations(page, `a sink's ${tab} tab in Russian`);
    }
    await tabs.getByRole("link", { name: "Повторить" }).click();
    await expect(page.getByRole("button", { name: "Повторить…" })).toBeVisible();
    await expectNoSeriousViolations(page, "a sink's replay tab in Russian");
    await tabs.getByRole("link", { name: "Настройки" }).click();
    await expect(page.getByRole("heading", { name: "Состояние" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Проверить соединение" })).toBeVisible();
    await page.getByRole("button", { name: "Включить", exact: true }).click();
    const enable = page.getByRole("dialog", { name: `Включить Хранилище аналитики` });
    await expect(enable.getByRole("button", { name: "Включить приёмник" })).toBeVisible();
    await expectNoSeriousViolations(page, "the enable dialog in Russian");
  });
  test("reads the audit download and the project deletion in Russian", async ({ page }) => {
    const doomed = await seedProject("tver");
    await signIn(page, admin, russian);
    await page.goto(`/projects/${doomed}/audit`);
    await page.getByRole("button", { name: "Скачать", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Скачать JSON Lines" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Скачать CSV" })).toBeVisible();
    await page.keyboard.press("Escape");
    // The facets are the toolbar's, applied at once, with no Apply button.
    await page.getByRole("button", { name: "Действие", exact: true }).click();
    await page
      .getByRole("group", { name: "Действие", exact: true })
      .getByRole("checkbox", { name: "Проект создан", exact: true })
      .check();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/action=project\.created/);
    await page.getByRole("button", { name: /^Даты:/ }).click();
    await page.getByRole("menuitemradio", { name: "Свой период…" }).click();
    await page.getByLabel("С", { exact: true }).fill("2020-01-01");
    await page.getByLabel("С", { exact: true }).press("Enter");
    await expect(page).toHaveURL(/from=2020-01-01/);
    await expect(page.getByRole("button", { name: "Сбросить фильтры" })).toBeVisible();
    await expectNoSeriousViolations(page, "the audit log with its download in Russian");

    await page.goto(`/projects/${doomed}/settings`);
    const zone = page.getByRole("region", { name: "Опасная зона" });
    await expect(zone).toContainText("Удалить этот проект");
    await zone.getByRole("button", { name: "Удалить проект" }).click();
    const dialog = page.getByRole("dialog", { name: `Удалить ${doomed}` });
    await expect(dialog.getByRole("button", { name: "Скачать CSV" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Удалить проект" })).toBeDisabled();
    await expectNoSeriousViolations(page, "the project deletion dialog in Russian");
  });

  test("reads the import review and a project that moved in Russian", async ({ page }) => {
    const imported = await seedProject("kaluga");
    await seedFlag(imported, stringFlag("checkout_redesign"));
    await signIn(page, admin, russian);
    await page.goto(`/projects/${imported}/import-export`);
    await expect(page.getByRole("heading", { name: "Импорт и экспорт", level: 1 })).toBeVisible();

    await page
      .getByLabel("Документ проекта")
      .setInputFiles(await documentWithFlagToggled(imported, "checkout_redesign", "production"));
    await page.getByRole("button", { name: "Проверить, что изменится" }).click();
    const flags = page
      .getByRole("table", { name: "Что изменит импорт" })
      .getByRole("row", { name: /^Флаги/ });
    await expect(flags.getByRole("list", { name: "Изменения в checkout_redesign" })).toContainText(
      "/configurations/production/on",
    );
    await expect(page.getByText(/Без запроса на изменение: .*Production/)).toBeVisible();
    await expectNoSeriousViolations(page, "the import review in Russian");

    await seedFlag(imported, stringFlag("another_flag"));
    await page.getByRole("button", { name: "Применить" }).click();
    await expect(page.getByRole("alert")).toContainText("Проект изменился после проверки");
  });

  test("reads the auth providers, their form and the sign-in errors in Russian", async ({
    page,
  }) => {
    must(
      "adding a provider",
      await createAuthProvider({
        client: managementClient(),
        body: {
          slug: "acme-ru",
          kind: "oidc",
          display_name: "Акме",
          enabled: false,
          domains: ["acme-ru.test"],
          issuer: "https://login.acme-ru.test",
          client_id: "flagnetic",
          client_secret: "unused",
        },
      }),
    );
    await signIn(page, admin, russian);
    await page.goto("/admin/auth-providers");

    await expect(page.getByRole("heading", { name: "Провайдеры входа", level: 1 })).toBeVisible();
    const row = page
      .getByRole("table", { name: "Провайдеры входа" })
      .getByRole("row", { name: /Акме/ });
    await expect(row).toContainText("Отключён");
    await expect(row).toContainText("OpenID Connect");
    await expectNoSeriousViolations(page, "the auth providers in Russian");

    await page.getByRole("button", { name: "Новый провайдер" }).click();
    const dialog = page.getByRole("dialog", { name: "Новый провайдер входа" });
    await dialog.getByRole("button", { name: "Добавить провайдера" }).click();
    await expect(dialog.getByText("Введите слаг.")).toBeVisible();
    await expect(dialog.getByText("Введите хотя бы один почтовый домен.")).toBeVisible();
    await expectNoSeriousViolations(page, "the new auth provider dialog in Russian");
    await dialog.getByRole("button", { name: "Отмена" }).click();

    await page.goto("/admin/auth-providers/acme-ru");
    await expect(page.getByRole("heading", { name: "Акме", level: 1 })).toBeVisible();
    await expect(page.getByText(/Провайдер отключён/)).toBeVisible();
    await expect(page.getByText("/sso/acme-ru/callback")).toBeVisible();
    await expectNoSeriousViolations(page, "an auth provider's page in Russian");
  });

  test("reads a SAML provider's page, its form and its certificate rotation in Russian", async ({
    page,
  }) => {
    must(
      "adding a SAML provider",
      await createAuthProvider({
        client: managementClient(),
        body: {
          slug: "keycloak-ru",
          kind: "saml",
          display_name: "Кейклок",
          enabled: false,
          domains: ["keycloak-ru.test"],
          idp_metadata_url: readKeycloak().metadataURL,
        },
      }),
    );
    await signIn(page, admin, russian);

    await page.goto("/admin/auth-providers");
    await page.getByRole("button", { name: "Новый провайдер" }).click();
    const dialog = page.getByRole("dialog", { name: "Новый провайдер входа" });
    await dialog.getByRole("radio", { name: "SAML" }).check();
    await dialog.getByRole("button", { name: "Добавить провайдера" }).click();
    await expect(
      dialog.getByText("Введите URL метаданных провайдера идентификации."),
    ).toBeVisible();
    await expectNoSeriousViolations(page, "the new SAML provider dialog in Russian");
    await dialog.getByRole("button", { name: "Отмена" }).click();

    await page.goto("/admin/auth-providers/keycloak-ru");
    await expect(page.getByRole("heading", { name: "Кейклок", level: 1 })).toBeVisible();
    await expect(page.getByText("/sso/keycloak-ru/acs")).toBeVisible();
    await expect(
      page.getByText(/отдаёт метаданные SP, только пока провайдер включён/),
    ).toBeVisible();
    await expect(page.getByRole("region", { name: "Провайдер идентификации" })).toContainText(
      "Метаданные по URL перечитываются каждый день.",
    );
    await expect(page.getByLabel("URL метаданных", { exact: true })).toHaveValue(
      readKeycloak().metadataURL,
    );
    await expectNoSeriousViolations(page, "a SAML provider's page in Russian");

    await page.getByRole("button", { name: "Начать ротацию сертификата" }).click();
    const start = page.getByRole("dialog", { name: "Начать ротацию сертификата" });
    await start.getByRole("button", { name: "Создать следующий сертификат" }).click();
    // A toast is checked once it has faded in: halfway, its text is paler.
    const generated = page.locator("[data-sonner-toast]").filter({ hasText: "Кейклок создан." });
    await expect(generated).toHaveCSS("opacity", "1");
    await expect(
      page.getByRole("list", { name: "Сертификаты SP" }).getByRole("listitem"),
    ).toHaveCount(2);
    await expect(
      page.getByRole("list", { name: "Сертификаты SP" }).getByRole("listitem").nth(1),
    ).toContainText("Следующий");
    // The provider is disabled, so the notice says to enable it first.
    await expect(page.getByText(/Ротация начата/)).toContainText("Провайдер отключён");
    await page.getByRole("button", { name: "Завершить ротацию" }).click();
    const complete = page.getByRole("dialog", { name: "Завершить ротацию сертификата" });
    await expect(complete).toContainText("старый ключ уничтожается");
    await expectNoSeriousViolations(page, "the completion of a certificate rotation in Russian");
  });

  test("reads the mail settings, a failed test mail and the removal in Russian", async ({
    page,
  }) => {
    // A wrong password: the test mail fails at authentication.
    await configureSmtp("not-the-relay-password");
    try {
      await signIn(page, admin, russian);
      await page.goto("/admin/mail");

      await expect(page.getByRole("heading", { name: "Почта", level: 1 })).toBeVisible();
      await expect(page.getByText(/Пароль хранится и больше не показывается/)).toBeVisible();
      await page.getByRole("button", { name: "Отправить тестовое письмо" }).click();
      await expect(page.getByRole("alert")).toHaveText(
        "SMTP-сервер недоступен или не принял тестовое письмо. Проверьте настройки; причину называет журнал инстанса.",
      );
      await expectNoSeriousViolations(page, "the mail settings in Russian");

      await page.getByRole("button", { name: "Удалить", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Удалить SMTP-сервер" });
      await expect(dialog).toContainText("Инстанс перестанет отправлять почту");
      await dialog.getByRole("button", { name: "Удалить SMTP-сервер" }).click();
      await expect(page.getByText(/SMTP-сервер не настроен/)).toBeVisible();
    } finally {
      await removeSmtp();
    }
  });

  test("invites to a project and reads the invitation page in Russian", async ({
    page,
    browser,
  }) => {
    const email = `vera-${Date.now().toString(36)}@flagnetic.test`;
    const name = "Вера Фигнер";
    await signIn(page, admin, russian);
    await page.goto(`/projects/${project}/members`);
    await page.getByRole("button", { name: "Пригласить по почте" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Пригласить в проект" });
    await dialog.getByLabel("Почта").fill(email);
    await dialog.getByLabel("Отображаемое имя").fill(name);
    await dialog.getByRole("combobox", { name: "Роль" }).click();
    await page.getByRole("option", { name: "Наблюдатель", exact: true }).click();
    await dialog.getByRole("button", { name: "Пригласить", exact: true }).click();

    const reveal = page.getByRole("dialog", { name: `Участник ${name} приглашён` });
    const link = (await reveal.locator("code").textContent()) ?? "";
    await reveal.getByLabel("Значение сохранено в надёжном месте").check();
    await reveal.getByRole("button", { name: "Закрыть" }).click();
    const invited = page.getByRole("table", { name: "Участники, приглашённые в проект" });
    await expect(invited.getByRole("row", { name: new RegExp(name) })).toContainText("Наблюдатель");
    await expectNoSeriousViolations(page, "the invited members in Russian");

    const context = await browser.newContext({ locale: "ru-RU" });
    const invitee = await context.newPage();
    await invitee.goto(new URL(link).pathname);
    await expect(invitee.getByRole("heading", { name: "Примите приглашение" })).toBeVisible();
    await expect(
      invitee.getByText(
        `${admin.name} приглашает вас в проект Project tula с ролью «Наблюдатель».`,
        {
          exact: false,
        },
      ),
    ).toBeVisible();
    await context.close();
  });

  test("explains a failed single sign-on on the sign-in page in Russian", async ({ page }) => {
    await page.goto("/sign-in?error=member_not_found");

    await expect(page.getByRole("alert")).toHaveText(
      "В этом инстансе нет участника, соответствующего этому аккаунту. Попросите администратора инстанса пригласить вас.",
    );
    await expectNoSeriousViolations(page, "the sign-in page with an error in Russian");
  });
});
