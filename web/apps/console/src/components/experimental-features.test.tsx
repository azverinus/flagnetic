import type { ExperimentalFeature, Me } from "@flagnetic/api";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { meQuery, myPasskeysQuery } from "@/lib/queries";
import { fakeServer, problem, reply } from "@/test/fake-server";
import { activateForTests, renderRoute, renderWithRouter, signedInClient } from "@/test/render";

import { ExperimentalFeaturesScreen } from "./experimental-features";

type Changes = Partial<Record<ExperimentalFeature["feature"], Partial<ExperimentalFeature>>>;

function features(changes: Changes = {}): ExperimentalFeature[] {
  return (["passkeys", "github", "google", "yandex", "oauth2"] as const).map((feature) => ({
    feature,
    enabled: false,
    members: 0,
    members_without_other_way_in: 0,
    ...changes[feature],
  }));
}

/** The instance with the features as given, whose switches answer as the server's do. */
function instance(changes: Changes = {}, routes: Parameters<typeof fakeServer>[0] = {}) {
  let items = features(changes);
  const me = () => items.filter((each) => each.enabled).map((each) => each.feature);
  const client = signedInClient("ada", { experimental_features: me() });
  const { member, ...rest } = client.getQueryData<Me>(meQuery.queryKey)!;
  const known = { ...rest, member: { ...member!, instance_admin: true } };
  client.setQueryData<Me>(meQuery.queryKey, known);
  const put = (name: ExperimentalFeature["feature"]) => async (request: Request) => {
    const { enabled } = (await request.json()) as { enabled: boolean };
    items = items.map((each) => (each.feature === name ? { ...each, enabled } : each));
    return reply(items.find((each) => each.feature === name));
  };
  const server = fakeServer({
    "GET /me": () => reply<Me>({ ...known, experimental_features: me() }),
    "GET /instance/experimental-features": () => reply({ items }),
    "PUT /instance/experimental-features/passkeys": put("passkeys"),
    "PUT /instance/experimental-features/github": put("github"),
    ...routes,
  });
  return {
    ...server,
    client,
    change: (next: Changes) => (items = features(next)),
    switched: () => server.requests.filter((request) => request.method === "PUT"),
  };
}

async function open(client = signedInClient(), switchingOff?: "passkeys") {
  await renderWithRouter(
    () => <ExperimentalFeaturesScreen switchingOff={switchingOff} />,
    "/",
    client,
  );
  return userEvent.setup();
}

const theSwitch = (name: string) => screen.findByRole("switch", { name });
const held = { passkeys: { enabled: true, members: 3, members_without_other_way_in: 1 } };

describe("the experimental features", () => {
  beforeEach(() => {
    activateForTests("en");
    vi.spyOn(toast, "success");
  });
  afterEach(() => vi.restoreAllMocks());

  it("lists every feature with what it gives and whether it is on", async () => {
    const { client } = instance({ google: { enabled: true } });
    await open(client);
    expect(await theSwitch("Passkeys")).not.toBeChecked();
    const switches = screen.getAllByRole("switch");
    expect(switches.map((each) => each.getAttribute("aria-checked"))).toEqual([
      "false",
      "false",
      "true",
      "false",
      "false",
    ]);
    for (const [name, gives] of [
      ["Passkeys", /fingerprint/],
      ["GitHub", /organization or team/],
      ["Google", /Google Workspace/],
      ["Yandex ID", /Yandex account/],
      ["OAuth 2.0", /not OpenID Connect/],
    ] as const) {
      expect(screen.getByRole("switch", { name })).toHaveAccessibleDescription(gives);
    }
  });

  it("switches one on without asking, and the tab follows at once", async () => {
    const { client, switched } = instance();
    // Read while they were off, when the instance answered that it has none.
    client.setQueryData(myPasskeysQuery.queryKey, null);
    const user = await open(client);
    await user.click(await theSwitch("Passkeys"));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Passkeys are on."));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(await theSwitch("Passkeys")).toBeChecked();
    expect(await switched()[0]!.json()).toEqual({ enabled: true });
    expect(client.getQueryData<Me>(meQuery.queryKey)?.experimental_features).toEqual(["passkeys"]);
    expect(client.getQueryData(myPasskeysQuery.queryKey)).toBeUndefined();
  });

  it("opens a page shown before the switch only once what it shows is read again", async () => {
    let answer = () => {};
    const answered = new Promise<void>((done) => (answer = done));
    const { client } = instance(
      {},
      {
        "GET /me/passkeys": async () => {
          await answered;
          return reply({ items: [] });
        },
        "GET /me/identities": () => reply({ items: [] }),
        "GET /auth/methods": () => reply({ local_login: true, providers: [] }),
      },
    );
    const { router } = await renderRoute("/settings/sign-in-methods", client);
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: "Password" });
    await act(() => router.navigate({ to: "/admin/experimental-features" }));
    await user.click(await theSwitch("Passkeys"));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    let arrived: Promise<void> | undefined;
    act(() => {
      arrived = router.navigate({ to: "/settings/sign-in-methods" });
    });
    await act(() => new Promise((done) => setTimeout(done, 100)));
    expect(screen.getByRole("switch", { name: "Passkeys" })).toBeVisible();
    answer();
    await act(() => arrived!);
    expect(await screen.findByRole("heading", { name: /^Passkeys/ })).toBeVisible();
  });

  it("says why passkeys cannot be switched on without an address", async () => {
    const { client } = instance(
      {},
      { "PUT /instance/experimental-features/passkeys": problem(422, "base_url_required") },
    );
    const user = await open(client);
    await user.click(await theSwitch("Passkeys"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/FLAGNETIC_BASE_URL/);
    expect(alert).not.toHaveTextContent(/identity provider/);
    expect(await theSwitch("Passkeys")).not.toBeChecked();
  });

  it("asks before switching passkeys off, with who uses them by now", async () => {
    const { client, change, switched } = instance({ passkeys: { enabled: true } });
    const user = await open(client);
    const passkeys = await theSwitch("Passkeys");
    change(held);
    await user.click(passkeys);

    const dialog = await screen.findByRole("dialog", { name: "Switch passkeys off" });
    expect(dialog).toHaveTextContent("3 members hold a passkey.");
    expect(dialog).toHaveTextContent("A password alone signs members in again");
    expect(within(dialog).getByText("1 member is left without a way in")).toBeVisible();
    expect(switched()).toHaveLength(0);

    await user.click(within(dialog).getByRole("button", { name: "Switch off" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Passkeys are off."));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(await theSwitch("Passkeys")).not.toBeChecked();
    expect(client.getQueryData<Me>(meQuery.queryKey)?.experimental_features).toEqual([]);
  });

  it("leaves a feature on when the member cancels", async () => {
    const { client, switched } = instance({ passkeys: { enabled: true } });
    const user = await open(client);
    await user.click(await theSwitch("Passkeys"));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("No member holds a passkey.");
    expect(dialog).not.toHaveTextContent("without a way in");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(await theSwitch("Passkeys")).toBeChecked();
    expect(switched()).toHaveLength(0);
  });

  it("asks nothing about a feature somebody else has switched off meanwhile", async () => {
    const { client, change } = instance(held);
    const user = await open(client);
    const passkeys = await theSwitch("Passkeys");
    change({});
    await user.click(passkeys);
    await waitFor(() => expect(passkeys).not.toBeChecked());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("asks about one feature at a time, whatever is clicked while its counts are read", async () => {
    const on = { ...held, github: { enabled: true } };
    let slow = false;
    let answer = () => {};
    const { client, switched } = instance(on, {
      "GET /instance/experimental-features": () =>
        slow
          ? new Promise((resolve) => (answer = () => resolve(reply({ items: features(on) }))))
          : reply({ items: features(on) }),
      "PUT /instance/experimental-features/google": reply({ ...features()[2]!, enabled: true }),
    });
    const user = await open(client);
    const passkeys = await theSwitch("Passkeys");
    slow = true;
    await user.click(passkeys);
    await user.click(screen.getByRole("switch", { name: "GitHub" }));
    await user.click(screen.getByRole("switch", { name: "Google" }));
    answer();
    expect(await screen.findByRole("dialog", { name: "Switch passkeys off" })).toBeVisible();
    expect(switched()).toHaveLength(0);
  });

  it("keeps what the switch answered when slow counts from before it arrive later", async () => {
    let slow = false;
    let answer = () => {};
    const { client } = instance(held, {
      "GET /instance/experimental-features": () =>
        slow
          ? new Promise((resolve) => (answer = () => resolve(reply({ items: features(held) }))))
          : reply({ items: features(held) }),
    });
    const user = await open(client);
    const passkeys = await theSwitch("Passkeys");
    slow = true;
    await user.click(passkeys);
    const dialog = await screen.findByRole("dialog", {}, { timeout: 3_000 });
    await user.click(within(dialog).getByRole("button", { name: "Switch off" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Passkeys are off."));
    answer();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await theSwitch("Passkeys")).not.toBeChecked();
  });

  it("still warns of who is left out while a failed switch can be tried again", async () => {
    const { client } = instance(held, {
      "PUT /instance/experimental-features/passkeys": problem(500, "internal"),
    });
    const user = await open(client);
    await user.click(await theSwitch("Passkeys"));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Switch off" }));
    expect(await within(dialog).findByRole("alert")).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Switch off" })).toBeEnabled();
    expect(within(dialog).getByText("1 member is left without a way in")).toBeVisible();
  });

  it("names the provider whose sign-in is switched off", async () => {
    const { client } = instance({ github: { enabled: true, members: 1 } });
    const user = await open(client);
    await user.click(await theSwitch("GitHub"));
    const dialog = await screen.findByRole("dialog", {
      name: "Switch sign-in through GitHub off",
    });
    expect(dialog).toHaveTextContent("1 member signs in through GitHub");
    expect(dialog).not.toHaveTextContent(/passkey/);
    await user.click(within(dialog).getByRole("button", { name: "Switch off" }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Sign-in through GitHub is off."),
    );
  });

  it.each([
    ["identity_required", {}, /you would be locked out/, /Nothing else you hold signs you in/],
    ["provider_in_use", { used_by: ["only way in"] }, /depends on it/, /Local login is off/],
    ["provider_in_use", { used_by: ["enforced domains"] }, /depends on it/, /An enforced domain/],
  ])("explains %s in the dialog", async (code, extra, title, text) => {
    const { client } = instance(
      { github: { enabled: true, members: 2, members_without_other_way_in: 2 } },
      { "PUT /instance/experimental-features/github": problem(409, code, extra) },
    );
    const user = await open(client);
    await user.click(await theSwitch("GitHub"));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Switch off" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(title);
    expect(alert).toHaveTextContent(text);
    // It says one thing to do, not two.
    expect(within(alert).getAllByText(/first|First/)).toHaveLength(1);
    expect(within(dialog).getByRole("button", { name: "Switch off" })).toBeDisabled();
    expect(await screen.findByRole("switch", { name: "GitHub", hidden: true })).toBeChecked();
  });

  it("confirms who the member is before passkeys go off, then goes on", async () => {
    let fresh = false;
    const { client } = instance(held, {
      "GET /me/passkeys": reply({ items: [] }),
      "GET /me/identities": reply({ password: { set: true }, identities: [] }),
      "GET /auth/methods": reply({
        local_login_enabled: true,
        password_reset_available: false,
        providers: [],
      }),
      "POST /me/reauthenticate": () => {
        fresh = true;
        return { status: 204 };
      },
      "PUT /instance/experimental-features/passkeys": () =>
        fresh
          ? reply({ ...features()[0]!, members: 3 })
          : problem(403, "reauthentication_required"),
    });
    const user = await open(client);
    await user.click(await theSwitch("Passkeys"));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Switch off" }),
    );
    const confirming = await screen.findByRole("dialog", { name: "Confirm it is you" });
    expect(confirming).toHaveTextContent(/a password alone signs members in again/);
    expect(confirming).not.toHaveTextContent(/Adding or removing a passkey/);
    await user.type(within(confirming).getByLabelText("Password"), "correct-horse");
    await user.click(within(confirming).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Passkeys are off."));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("opens the question again after a provider confirmed the member, and answers nothing", async () => {
    const { client, switched } = instance(held);
    await open(client, "passkeys");
    expect(await screen.findByRole("dialog", { name: "Switch passkeys off" })).toBeVisible();
    expect(switched()).toHaveLength(0);
  });

  it("offers to read the features again when they could not be read", async () => {
    let up = false;
    const { client } = instance(
      {},
      {
        "GET /instance/experimental-features": () =>
          up ? reply({ items: features() }) : problem(500, "internal"),
      },
    );
    const user = await open(client);
    const again = await screen.findByRole("button", { name: "Try again" });
    up = true;
    await user.click(again);
    expect(await theSwitch("Passkeys")).toBeInTheDocument();
  });
});
