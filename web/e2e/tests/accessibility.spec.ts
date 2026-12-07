import { readFileSync } from "node:fs";

import {
  createAuthProvider,
  createChangeRequest,
  createEnvironment,
  createExperiment,
  createProject,
  createInstanceWebhook,
  createSegment,
  createSink,
  createWebhook,
  issuePasswordReset,
  listProjectAuditEntries,
} from "@flagnetic/api";
import { expect, type Page, test } from "@playwright/test";

import { seriousViolations, useTheme } from "../support/axe";
import {
  managementClient,
  must,
  pathOf,
  seedInvitation,
  seedMember,
  signIn,
} from "../support/console";
import { seedFlag, stringFlag } from "../support/flags";
import {
  contentWidth,
  misalignedFields,
  overlappingControls,
  sidewaysOverflow,
} from "../support/layout";
import { answerAsOverANetwork, follow, unsteadiness } from "../support/steadiness";

/**
 * The accessibility sweep: axe on every routed screen in light and dark
 * with no serious or critical violation, no screen scrolling sideways from
 * 390 px up, no control covered by another at any width from 390 px up,
 * fields side by side that line up, and content that stops at 1600 px on a
 * wide screen. Every screen opens whole, without placeholders and without
 * moving once painted. The dialogs that create something are opened and
 * checked too, since no address leads to most of them. It runs over a
 * stress seed: long names and keys, many environments and tags, a long
 * webhook URL and a long change request title. Each screen is checked
 * softly, so one run lists every failure instead of the first.
 */

/** Names and keys at the limits the API accepts, so a screen is laid out for the worst case. */
const longName = "A very long name that a person typed once and nobody ever shortened ".repeat(3);
const longKey = (prefix: string) => `${prefix}-${"long-key-".repeat(8)}`.slice(0, 64);
const longUrl = `https://hooks.example.com/${"a-long-path-segment/".repeat(12)}flagnetic`;
const longTitle =
  "Switch the sweep flag on for every customer in every region once the long review is over";

/**
 * What the sweep's screens are about: a project, an invited member, their
 * invitation's path and an audit entry of the project, whose flag is
 * {@link sweepFlag}.
 */
type Seeded = {
  project: string;
  member: string;
  invitation: string;
  passwordReset: string;
  auditEntry: string;
  changeRequest: string;
  webhook: string;
  sink: string;
  instanceWebhook: string;
  authProvider: string;
};

/** The key of the flag the sweep creates in its project. */
const sweepFlag = "sweep_flag";

/** The key of the segment the sweep creates in its project. */
const sweepSegment = "sweep_segment";

/** The key of the experiment the sweep creates on its flag. */
const sweepExperiment = "sweep_experiment";

/** The key of the environment every project starts with, whose page the sweep opens. */
const sweepEnvironment = "staging";

/** A screen to visit: the route of the console it is, and its address. */
type Route = { name: string; route: string; path: (seeded: Seeded) => string };

/** Screens a visitor reaches before signing in. */
const signedOut: Route[] = [
  { name: "sign-in", route: "/sign-in", path: () => "/sign-in" },
  { name: "invitation", route: "/invitations/$secret", path: (s) => s.invitation },
  {
    name: "invitation (unknown secret)",
    route: "/invitations/$secret",
    path: () => "/invitations/not-a-secret",
  },
  { name: "forgotten password", route: "/forgot-password", path: () => "/forgot-password" },
  { name: "password reset", route: "/password-reset/$secret", path: (s) => s.passwordReset },
  {
    name: "password reset (unknown secret)",
    route: "/password-reset/$secret",
    path: () => "/password-reset/not-a-secret",
  },
];

const signedIn: Route[] = [
  { name: "projects", route: "/", path: () => "/" },
  {
    name: "personal settings: profile",
    route: "/settings/profile",
    path: () => "/settings/profile",
  },
  { name: "personal settings: tokens", route: "/settings/tokens", path: () => "/settings/tokens" },
  {
    name: "personal settings: sign-in methods",
    route: "/settings/sign-in-methods",
    path: () => "/settings/sign-in-methods",
  },
  {
    name: "personal settings: sessions",
    route: "/settings/sessions",
    path: () => "/settings/sessions",
  },
  { name: "instance members", route: "/admin/members", path: () => "/admin/members" },
  ...["sessions", "api-tokens", "sign-in-methods"].map((tab) => ({
    name: `instance member: ${tab}`,
    route: `/admin/members/$member/${tab}`,
    path: (s: Seeded) => `/admin/members/${s.member}/${tab}`,
  })),
  { name: "instance projects", route: "/admin/projects", path: () => "/admin/projects" },
  {
    name: "instance auth settings",
    route: "/admin/auth-settings",
    path: () => "/admin/auth-settings",
  },
  {
    name: "instance auth providers",
    route: "/admin/auth-providers",
    path: () => "/admin/auth-providers",
  },
  {
    name: "instance auth provider",
    route: "/admin/auth-providers/$provider",
    path: (s: Seeded) => `/admin/auth-providers/${s.authProvider}`,
  },
  {
    name: "instance SCIM tokens",
    route: "/admin/scim-tokens",
    path: () => "/admin/scim-tokens",
  },
  { name: "instance mail", route: "/admin/mail", path: () => "/admin/mail" },
  {
    name: "instance experimental features",
    route: "/admin/experimental-features",
    path: () => "/admin/experimental-features",
  },
  { name: "instance audit log", route: "/admin/audit", path: () => "/admin/audit" },
  { name: "instance webhooks", route: "/admin/webhooks", path: () => "/admin/webhooks" },
  ...["settings", "deliveries"].map((tab) => ({
    name: `instance webhook: ${tab}`,
    route: `/admin/webhooks/$webhook/${tab}`,
    path: (s: Seeded) => `/admin/webhooks/${s.instanceWebhook}/${tab}`,
  })),
  {
    name: "instance audit entry",
    route: "/admin/audit/$entry",
    path: (s) => `/admin/audit/${s.auditEntry}?project_key=${s.project}`,
  },
  { name: "overview", route: "/projects/$project", path: (s) => `/projects/${s.project}` },
  ...[
    "flags",
    "flags/-/new",
    "experiments",
    "experiments/-/new",
    "stale-flags",
    "segments",
    "segments/-/new",
    "change-requests",
    "environments",
    "unit-types",
    "attributes/declared",
    "attributes/discovered",
    "members",
    "tokens",
    "settings",
    "webhooks",
    "sinks",
    "audit",
    "event-volume",
    "import-export",
    "import-export/firebase",
  ].map((screen) => ({
    name: `project ${screen}`,
    route: `/projects/$project/${screen}`,
    path: (s: Seeded) => `/projects/${s.project}/${screen}`,
  })),
  ...["targeting", "environments", "evaluations", "history", "settings"].map((tab) => ({
    name: `project flag: ${tab}`,
    route: `/projects/$project/flags/$flag/${tab}`,
    path: (s: Seeded) => `/projects/${s.project}/flags/${sweepFlag}/${tab}`,
  })),
  {
    name: "project flag: targeting with the tester",
    route: "/projects/$project/flags/$flag/targeting",
    path: (s) => `/projects/${s.project}/flags/${sweepFlag}/targeting?tester=true`,
  },
  {
    name: "project flag: evaluations as a table",
    route: "/projects/$project/flags/$flag/evaluations",
    path: (s) => `/projects/${s.project}/flags/${sweepFlag}/evaluations?view=table`,
  },
  ...["flags", "experiments", "sdks", "sdk-keys", "settings"].map((tab) => ({
    name: `project environment: ${tab}`,
    route: `/projects/$project/environments/$environment/${tab}`,
    path: (s: Seeded) => `/projects/${s.project}/environments/${sweepEnvironment}/${tab}`,
  })),
  ...["overview", "results", "settings", "history"].map((tab) => ({
    name: `project experiment: ${tab}`,
    route: `/projects/$project/experiments/$experiment/${tab}`,
    path: (s: Seeded) => `/projects/${s.project}/experiments/${sweepExperiment}/${tab}`,
  })),
  {
    name: "project change requests: awaiting my decision",
    route: "/projects/$project/change-requests",
    path: (s) => `/projects/${s.project}/change-requests?tab=awaiting`,
  },
  {
    name: "project change request",
    route: "/projects/$project/change-requests/$changeRequest",
    path: (s) => `/projects/${s.project}/change-requests/${s.changeRequest}`,
  },
  ...["definition", "used-by", "history"].map((tab) => ({
    name: `project segment: ${tab}`,
    route: `/projects/$project/segments/$segment/${tab}`,
    path: (s: Seeded) => `/projects/${s.project}/segments/${sweepSegment}/${tab}`,
  })),
  ...["settings", "deliveries"].map((tab) => ({
    name: `project webhook: ${tab}`,
    route: `/projects/$project/webhooks/$webhook/${tab}`,
    path: (s: Seeded) => `/projects/${s.project}/webhooks/${s.webhook}/${tab}`,
  })),
  {
    name: "project sinks: new sink",
    route: "/projects/$project/sinks",
    path: (s) => `/projects/${s.project}/sinks?create=true`,
  },
  ...["settings", "dead-letters", "replay", "gaps"].map((tab) => ({
    name: `project sink: ${tab}`,
    route: `/projects/$project/sinks/$sink/${tab}`,
    path: (s: Seeded) => `/projects/${s.project}/sinks/${s.sink}/${tab}`,
  })),
  {
    name: "project audit entry",
    route: "/projects/$project/audit/$entry",
    path: (s) => `/projects/${s.project}/audit/${s.auditEntry}`,
  },
  { name: "not found", route: "/$", path: () => "/no-such-screen" },
];

/** The dialogs that create something: the screen each opens from and the button that opens it. */
const dialogs: { path: (seeded: Seeded) => string; button: string }[] = [
  { path: () => "/", button: "New project" },
  { path: () => "/settings/tokens", button: "New API token" },
  { path: () => "/settings/sign-in-methods", button: "Add a passkey" },
  { path: () => "/admin/members", button: "Invite member" },
  { path: () => "/admin/auth-providers", button: "New provider" },
  { path: () => "/admin/scim-tokens", button: "New SCIM token" },
  { path: () => "/admin/webhooks", button: "New webhook" },
  ...(
    [
      ["flags", "New flag"],
      ["experiments", "New experiment"],
      ["segments", "New segment"],
      ["environments", "New environment"],
      ["unit-types", "New unit type"],
      ["attributes/declared", "New attribute"],
      ["members", "Grant a role"],
      ["members", "Invite by email"],
      ["tokens", "New project token"],
      ["webhooks", "New webhook"],
      ["sinks", "New sink"],
      [`environments/${sweepEnvironment}/sdk-keys`, "New SDK key"],
      [`flags/${sweepFlag}/targeting`, "Add override"],
    ] as const
  ).map(([screen, button]) => ({
    path: (s: Seeded) => `/projects/${s.project}/${screen}`,
    button,
  })),
];

/**
 * Routes of the console that are no screen of their own: the instance's
 * layout, which only frames its screens, the personal settings, which
 * open on the profile, a project's attributes, which open on the declared
 * ones, a flag's page, which opens on its targeting, an experiment's page,
 * which opens on its overview, a segment's page,
 * which opens on its definition, a member's page,
 * which opens on their sessions, a webhook's and a sink's pages, which open
 * on their settings, an environment's page, which opens on its flags, and
 * the address of a new sink, which opens the sinks with the create dialog.
 */
const notScreens = [
  "/admin",
  "/settings",
  "/projects/$project/attributes",
  "/projects/$project/flags/$flag",
  "/projects/$project/experiments/$experiment",
  "/projects/$project/segments/$segment",
  "/admin/members/$member",
  "/admin/webhooks/$webhook",
  "/projects/$project/webhooks/$webhook",
  "/projects/$project/environments/$environment",
  "/projects/$project/sinks/$sink",
  "/projects/$project/sinks/new",
];

/**
 * Every address the console's router can navigate to, read from its
 * generated route tree, so a screen added without a place in the sweep
 * fails it.
 */
function routedPaths(): string[] {
  const tree = readFileSync(
    new URL("../../apps/console/src/routeTree.gen.ts", import.meta.url),
    "utf8",
  );
  const to = /^\s*to:\n((?:\s*\| '[^']*'\n)+)/m.exec(tree)?.[1];
  if (!to) throw new Error("the route tree lists no navigable route");
  return [...to.matchAll(/'([^']*)'/g)].map((match) => match[1]!);
}

/**
 * A project, an invited member and an active one with a password reset of
 * the sweep's own, so no other spec's changes show.
 */
async function seed(): Promise<Seeded> {
  const project = longKey(`sweep-${Date.now().toString(36)}`);
  must(
    `seeding ${project}`,
    await createProject({
      client: managementClient(),
      body: { key: project, name: longName.slice(0, 200) },
    }),
  );
  for (const n of [1, 2, 3, 4, 5, 6]) {
    must(
      `creating environment ${n}`,
      await createEnvironment({
        client: managementClient(),
        path: { project },
        body: { key: longKey(`env${n}`), name: `${n} ${longName}`.slice(0, 200) },
      }),
    );
  }
  const invited = await seedInvitation("sweep", longName.slice(0, 200));
  const active = await seedMember(
    "sweep-reset",
    longName.slice(0, 200),
    "harness-sweep-reset-6172",
  );
  const reset = must(
    "issuing a password reset",
    await issuePasswordReset({ client: managementClient(), path: { member: active.id } }),
  );
  await seedFlag(
    project,
    stringFlag(sweepFlag, {
      name: longName.slice(0, 200),
      tags: Array.from({ length: 30 }, (_, n) => `a-fairly-long-tag-${n}`),
    }),
  );
  await seedFlag(
    project,
    stringFlag(`flag_${"long_key_".repeat(13)}end`, { name: longName.slice(0, 200) }),
  );
  must(
    `creating ${sweepSegment}`,
    await createSegment({
      client: managementClient(),
      path: { project },
      body: {
        key: sweepSegment,
        name: "Sweep segment",
        conditions: [{ kind: "attribute", attribute: "country", op: "in", value: ["NL", "DE"] }],
      },
    }),
  );
  must(
    `creating ${sweepExperiment}`,
    await createExperiment({
      client: managementClient(),
      path: { project },
      body: {
        key: sweepExperiment,
        name: "Sweep experiment",
        hypothesis: "The treatment converts better.",
        flag: sweepFlag,
        unit_type: "user",
        variations: [
          { variation: "control", weight: 5000 },
          { variation: "treatment", weight: 5000 },
        ],
        expected_end_at: "2027-01-31",
      },
    }),
  );
  const changeRequest = must(
    `proposing a change to ${sweepFlag}`,
    await createChangeRequest({
      client: managementClient(),
      path: { project },
      body: {
        kind: "flag_configuration",
        flag: sweepFlag,
        environment: "production",
        title: longTitle,
        description: "So the sweep sees a change request open for review.",
        proposed: { on: true, off_variation: "control", fallthrough: "treatment" },
        open: true,
      },
    }),
  );
  // Disabled, so nothing is ever posted to them and no delivery fails.
  const webhook = must(
    `creating a webhook in ${project}`,
    await createWebhook({
      client: managementClient(),
      path: { project },
      body: {
        name: "Sweep webhook",
        url: longUrl,
        events: ["flag.kill_switch"],
        enabled: false,
      },
    }),
  );
  // Disabled, so nothing is ever delivered to it.
  const sink = must(
    `creating a sink in ${project}`,
    await createSink({
      client: managementClient(),
      path: { project },
      body: {
        name: "Sweep sink",
        kind: "webhook",
        webhook: { url: longUrl },
      },
    }),
  );
  const instanceWebhook = must(
    "creating an instance webhook",
    await createInstanceWebhook({
      client: managementClient(),
      body: {
        name: "Sweep instance webhook",
        url: longUrl,
        events: ["audit.entry"],
        enabled: false,
      },
    }),
  );
  // Disabled, so the sign-in page of every spec after this one is as it was.
  const authProvider = `sweep-${Date.now().toString(36)}-idp`;
  must(
    "adding an auth provider",
    await createAuthProvider({
      client: managementClient(),
      body: {
        slug: authProvider,
        kind: "oidc",
        display_name: "Sweep provider",
        enabled: false,
        domains: ["sweep.test"],
        issuer: "https://login.sweep.test",
        client_id: "flagnetic",
        client_secret: "unused",
      },
    }),
  );
  const audit = must(
    `listing the audit log of ${project}`,
    await listProjectAuditEntries({ client: managementClient(), path: { project } }),
  );
  const auditEntry = audit.items[0]?.id;
  if (!auditEntry) throw new Error(`${project} has no audit entry`);
  return {
    project,
    member: invited.id,
    invitation: pathOf(invited.link),
    passwordReset: pathOf(reset.url),
    auditEntry,
    changeRequest: changeRequest.id,
    webhook: webhook.id,
    sink: sink.id,
    instanceWebhook: instanceWebhook.id,
    authProvider,
  };
}

/** A screen has loaded once its heading is up and no skeleton remains. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByRole("heading").first()).toBeVisible();
  await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0);
}

/**
 * Visits every screen, signed out and then signed in as the instance
 * admin, and checks each once it has settled.
 */
async function walk(page: Page, seeded: Seeded, check: (route: Route) => Promise<void>) {
  const visit = async (route: Route) => {
    await test.step(route.name, async () => {
      await page.goto(route.path(seeded));
      await settled(page);
      await check(route);
    });
  };
  for (const route of signedOut) await visit(route);
  await signIn(page);
  for (const route of signedIn) await visit(route);
}

test.describe("accessibility", () => {
  test.describe.configure({ timeout: 180_000 });

  let seeded: Seeded;
  test.beforeAll(async () => {
    seeded = await seed();
  });

  test("the sweep visits every routed screen", () => {
    const visited = new Set([...signedOut, ...signedIn].map((route) => route.route));
    const missing = routedPaths().filter(
      (path) => !visited.has(path) && !notScreens.includes(path),
    );
    expect(missing, "routed screens the sweep does not visit").toEqual([]);
  });

  for (const theme of ["light", "dark"] as const) {
    test(`every routed screen in ${theme} has no serious or critical violation`, async ({
      page,
    }) => {
      await useTheme(page, theme);
      await walk(page, seeded, async (route) => {
        expect.soft(await seriousViolations(page), `${route.name} (${theme})`).toEqual([]);
      });
    });
  }

  for (const width of [390, 768, 1024, 1440, 1920]) {
    test(`nothing scrolls sideways at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: width < 768 ? 844 : 1024 });
      await walk(page, seeded, async (route) => {
        const overflow = await sidewaysOverflow(page);
        expect
          .soft(overflow, `${route.name} scrolls sideways by ${overflow}px at ${width} px`)
          .toBeLessThanOrEqual(0);
      });
    });
  }

  for (const width of [1440, 1024, 768, 390]) {
    test(`no control covers another at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
      await walk(page, seeded, async (route) => {
        expect.soft(await overlappingControls(page), `${route.name} at ${width} px`).toEqual([]);
      });
    });
  }

  for (const width of [1440, 768]) {
    test(`fields side by side line up at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1024 });
      await walk(page, seeded, async (route) => {
        expect.soft(await misalignedFields(page), `${route.name} at ${width} px`).toEqual([]);
      });
    });
  }

  for (const width of [1440, 768, 390]) {
    test(`every create dialog is laid out and starts on its first field at ${width} px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: width < 768 ? 844 : 1024 });
      await signIn(page);
      for (const { path, button } of dialogs) {
        const name = `${button} on ${path(seeded)} at ${width} px`;
        await test.step(name, async () => {
          await page.goto(path(seeded));
          await settled(page);
          await page.getByRole("button", { name: button, exact: true }).first().click();
          const dialog = page.getByRole("dialog");
          await expect(dialog).toBeVisible();
          await expect(dialog.locator('[data-slot="skeleton"]')).toHaveCount(0);
          // For its first frame a modal dialog takes no pointer events, as the
          // page under it, and a press would land on the overlay.
          await expect(dialog).toHaveCSS("pointer-events", "auto");
          await expect.soft(dialog.getByRole("button", { name: "Close" }), name).not.toBeFocused();
          expect.soft(await misalignedFields(page), name).toEqual([]);
          expect.soft(await overlappingControls(page), name).toEqual([]);
          expect.soft(await sidewaysOverflow(page), name).toBeLessThanOrEqual(0);
        });
      }
    });
  }

  test("every screen opens whole, without placeholders or jumps", async ({ page }) => {
    // Each screen is opened from another one and watched until it is quiet.
    test.setTimeout(360_000);
    await page.setViewportSize({ width: 1440, height: 1024 });
    await signIn(page);
    await answerAsOverANetwork(page);
    for (const route of signedIn) {
      await test.step(route.name, async () => {
        const path = route.path(seeded);
        // From another screen of the same project or of none, which reads
        // little, so the screen's own reads are the ones it waits for. It
        // shares no crumb with the screen: one that makes room for the next
        // crumb is the breadcrumb at work, not a jump.
        const exchange = `/projects/${seeded.project}/import-export`;
        const start = path.startsWith(exchange)
          ? `/projects/${seeded.project}/settings`
          : path.startsWith("/projects/")
            ? exchange
            : "/settings/profile";
        await page.goto(path === start ? "/" : start);
        await settled(page);
        await page.waitForLoadState("networkidle");
        const found = await unsteadiness(
          page,
          () => follow(page, path),
          async () => {
            await page.waitForTimeout(150);
            await settled(page);
            // Half a second without a request, which also covers a late move.
            await page.waitForLoadState("networkidle");
          },
        );
        expect.soft(found, route.name).toEqual([]);
      });
    }
  });

  test("every create dialog opens whole, without placeholders or jumps", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1024 });
    await signIn(page);
    await answerAsOverANetwork(page);
    for (const { path, button } of dialogs) {
      const name = `${button} on ${path(seeded)}`;
      await test.step(name, async () => {
        await page.goto(path(seeded));
        await settled(page);
        // What the screen under the dialog still reads is not the dialog's.
        await page.waitForLoadState("networkidle");
        const opener = page.getByRole("button", { name: button, exact: true }).first();
        const found = await unsteadiness(
          page,
          () => opener.click(),
          async () => {
            await expect(page.getByRole("dialog")).toBeVisible();
            await page.waitForTimeout(600);
            await settled(page);
          },
        );
        expect.soft(found, name).toEqual([]);
      });
    }
  });

  test("content stops at 1600 px on a 1920 px screen", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await walk(page, seeded, async (route) => {
      const width = await contentWidth(page);
      expect.soft(width, `${route.name} is ${width}px wide`).toBeLessThanOrEqual(1600);
    });
  });
});
