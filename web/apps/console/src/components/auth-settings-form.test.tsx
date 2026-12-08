import type { AuthSettings, ExperimentalFeatureName } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { meQuery } from "@/lib/queries";
import { fakeServer, problem } from "@/test/fake-server";
import { passkey } from "@/test/passkeys";
import { renderRoute, renderWithRouter, signedInClient } from "@/test/render";

import { AuthSettingsForm } from "./auth-settings-form";

const fresh = {
  session_idle_timeout_seconds: 86_400,
  session_absolute_timeout_seconds: 2_592_000,
  token_max_lifetime_seconds: 31_536_000,
  token_expiry_required: false,
  password_min_length: 12,
  self_service_password_reset: true,
  local_login_enabled: true,
  passkey_sign_in_enabled: true,
  passkey_required: "off" as const,
  sso_enforced_domains: [],
};

/** What is sent while passkeys are switched off: nothing about them. */
function withoutPasskeys(settings: AuthSettings) {
  const { passkey_sign_in_enabled: _, passkey_required: __, ...others } = settings;
  return others;
}

/** Who is signed in, which the form reads again after a save. */
const me = (experimental_features: ExperimentalFeatureName[]) => ({
  "GET /me": {
    status: 200,
    body: signedInClient("ada", { experimental_features }).getQueryData(meQuery.queryKey),
  },
});

/** Renders the form for an instance admin, passkeys switched off unless told otherwise. */
const renderForm = (settings: AuthSettings = fresh, { passkeys = false } = {}) =>
  renderWithRouter(
    () => <AuthSettingsForm settings={settings} />,
    "/",
    signedInClient("ada", { experimental_features: passkeys ? ["passkeys"] : [] }),
  );

const provider = (slug: string, name: string, domains: string[], enabled = true) => ({
  id: `id-${slug}`,
  slug,
  kind: "oidc",
  display_name: name,
  enabled,
  domains,
  link_by_email: false,
  auto_provision: false,
  required_groups: [],
  version: 1,
});
/** The provider list the enforced-domains rows read, with no provider in it. */
const noProviders = {
  ...me([]),
  "GET /instance/auth-providers": { status: 200, body: { items: [] } },
};

const providers = {
  ...me([]),
  "GET /instance/auth-providers": {
    status: 200,
    body: {
      items: [
        provider("acme", "Acme SSO", ["acme.example", "shared.example"]),
        provider("globex", "Globex", ["shared.example"]),
        provider("dormant", "Dormant", ["dormant.example"], false),
      ],
    },
  },
};

/** The saves the form sent: it also reads the providers. */
const puts = (server: { requests: Request[] }) => server.requests.filter((r) => r.method === "PUT");

async function retype(label: string, value: string) {
  const user = userEvent.setup();
  const field = screen.getByLabelText(label);
  await user.clear(field);
  await user.type(field, value);
  return user;
}

describe("the auth settings form", () => {
  it("shows each duration in the unit that holds it whole", async () => {
    fakeServer(noProviders);
    await renderForm();

    expect(screen.getByLabelText("Session idle timeout")).toHaveValue("1");
    expect(
      screen.getByRole("combobox", { name: "Unit of the session idle timeout" }),
    ).toHaveTextContent("day");
    expect(screen.getByLabelText("Session absolute timeout")).toHaveValue("30");
    expect(
      screen.getByRole("combobox", { name: "Unit of the session absolute timeout" }),
    ).toHaveTextContent("days");
    expect(screen.getByLabelText("Password minimum length")).toHaveValue("12");
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument();
  });

  it("groups the settings in four cards with one Save after them", async () => {
    fakeServer(noProviders);
    await renderForm();

    const cards = ["Sessions", "API tokens", "Passwords", "Sign-in"].map((name) =>
      screen.getByRole("region", { name }),
    );
    const [sessions, tokens, passwords, signIn] = cards;
    expect(within(sessions!).getByLabelText("Session idle timeout")).toBeInTheDocument();
    expect(within(sessions!).getByLabelText("Session absolute timeout")).toBeInTheDocument();
    expect(within(tokens!).getByLabelText("Maximum token lifetime")).toBeInTheDocument();
    expect(within(tokens!).getByRole("switch", { name: "Token expiry required" })).toBeVisible();
    expect(within(passwords!).getByLabelText("Password minimum length")).toBeInTheDocument();
    expect(
      within(passwords!).getByRole("switch", { name: "Self-service password reset" }),
    ).toBeVisible();
    expect(within(signIn!).getByRole("switch", { name: "Local login" })).toBeVisible();
    expect(
      await within(signIn!).findByRole("button", { name: "Add enforced domain" }),
    ).toBeVisible();
    // One Save for the whole page, after the last card.
    const [save, ...others] = screen.getAllByRole("button", { name: "Save" });
    expect(others).toHaveLength(0);
    for (const card of cards) expect(card).not.toContainElement(save!);
    expect(signIn!.compareDocumentPosition(save!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("sends every setting in seconds, and is clean again once saved", async () => {
    const saved = { ...fresh, session_idle_timeout_seconds: 7_200, password_min_length: 16 };
    const server = fakeServer({
      ...noProviders,
      "PUT /instance/auth-settings": { status: 200, body: saved },
    });
    await renderForm();

    await retype("Session idle timeout", "7200");
    const user = await retype("Password minimum length", "16");
    expect(screen.getByRole("region", { name: "Unsaved changes" })).toBeVisible();
    await user.click(screen.getByLabelText("Unit of the session idle timeout"));
    await user.click(await screen.findByRole("option", { name: "seconds" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(puts(server)).toHaveLength(1));
    expect(await puts(server)[0]!.json()).toEqual(withoutPasskeys(saved));
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument(),
    );
    expect(screen.getByLabelText("Session idle timeout")).toHaveValue("2");
  });

  it("puts every edit back on discard", async () => {
    fakeServer(noProviders);
    await renderForm();

    const user = await retype("Password minimum length", "20");
    await user.click(screen.getByRole("button", { name: "Discard" }));

    expect(screen.getByLabelText("Password minimum length")).toHaveValue("12");
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument();
  });

  it("refuses an idle timeout longer than the absolute one before asking the server", async () => {
    const server = fakeServer(noProviders);
    await renderForm();

    const user = await retype("Session idle timeout", "31");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(
      await screen.findByText("The idle timeout cannot be longer than the absolute timeout."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Session idle timeout")).toHaveAttribute("aria-invalid", "true");
    expect(puts(server)).toHaveLength(0);
  });

  it("says the server's refusal of a field under it, a duration's bounds as spans", async () => {
    fakeServer({
      ...providers,
      "PUT /instance/auth-settings": problem(422, "invalid_auth_settings", {
        errors: [
          {
            pointer: "/token_max_lifetime_seconds",
            code: "out_of_range",
            detail: "",
            params: { min: 60, max: 315_360_000 },
          },
        ],
      }),
    });
    await renderForm();

    const user = await retype("Maximum token lifetime", "400");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(
      await screen.findByText("Enter a duration from 1 minute to 3,650 days."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Maximum token lifetime")).toHaveAttribute("aria-invalid", "true");
    expect(
      screen.getByRole("combobox", { name: "Unit of the maximum token lifetime" }),
    ).toHaveAccessibleDescription(/Enter a duration from 1 minute to 3,650 days\./);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // The field is being corrected: the server's word on what it held goes.
    await retype("Maximum token lifetime", "300");
    expect(
      screen.queryByText("Enter a duration from 1 minute to 3,650 days."),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText("Maximum token lifetime")).not.toHaveAttribute(
      "aria-invalid",
      "true",
    );
  });

  it("switches self-service password reset off, saying it also takes an SMTP server", async () => {
    const saved = { ...fresh, self_service_password_reset: false };
    const server = fakeServer({
      ...noProviders,
      "PUT /instance/auth-settings": { status: 200, body: saved },
    });
    await renderForm();

    const toggle = screen.getByRole("switch", { name: "Self-service password reset" });
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAccessibleDescription(/password reset by mail/);
    const disclosure = screen
      .getByText(/only while an SMTP server is configured/)
      .closest("details")!;
    expect(disclosure).not.toHaveAttribute("open");
    const user = userEvent.setup();
    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(puts(server)).toHaveLength(1));
    expect(await puts(server)[0]!.json()).toEqual(withoutPasskeys(saved));
  });

  describe("local login", () => {
    it("names the command that restores it, and the way in needed to switch it off", async () => {
      fakeServer(providers);
      await renderForm();

      const toggle = screen.getByRole("switch", { name: "Local login" });
      expect(toggle).toBeChecked();
      const disclosure = screen.getByText(/flagnetic admin unlock/).closest("details")!;
      expect(disclosure).not.toHaveAttribute("open");
      expect(disclosure).toHaveTextContent(/unless you can sign in through one yourself/);
    });

    it("switches local login off", async () => {
      const saved = { ...fresh, local_login_enabled: false };
      const server = fakeServer({
        ...providers,
        "PUT /instance/auth-settings": { status: 200, body: saved },
      });
      await renderForm();

      const user = userEvent.setup();
      await user.click(screen.getByRole("switch", { name: "Local login" }));
      await user.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() => expect(server.requests.some((r) => r.method === "PUT")).toBe(true));
      const put = server.requests.find((r) => r.method === "PUT")!;
      expect(await put.json()).toEqual(withoutPasskeys(saved));
    });

    it("explains that the admin needs another way in of their own to switch it off", async () => {
      fakeServer({
        ...providers,
        "PUT /instance/auth-settings": problem(422, "identity_required"),
      });
      await renderForm();

      const user = userEvent.setup();
      await user.click(screen.getByRole("switch", { name: "Local login" }));
      await user.click(screen.getByRole("button", { name: "Save" }));

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "without local login you need another way to sign in that they leave open",
      );
      expect(screen.queryByText(/passkey/i)).not.toBeInTheDocument();
    });
  });

  describe("enforced domains", () => {
    it("says when none is enforced", async () => {
      fakeServer(providers);
      await renderForm();

      expect(await screen.findByText("No domain is enforced.")).toBeVisible();
      expect(screen.getByRole("button", { name: "Add enforced domain" })).toBeEnabled();
    });

    it("enforces a domain to a provider that vouches for it, offering no other", async () => {
      const row = { domain: "shared.example", provider: "globex" };
      const saved = { ...fresh, sso_enforced_domains: [row] };
      const server = fakeServer({
        ...providers,
        "PUT /instance/auth-settings": { status: 200, body: saved },
      });
      await renderForm();

      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Add enforced domain" }));
      await user.click(screen.getByRole("combobox", { name: "Domain 1" }));
      // Only the domains of enabled providers are offered.
      expect(screen.queryByRole("option", { name: "dormant.example" })).not.toBeInTheDocument();
      await user.click(await screen.findByRole("option", { name: "shared.example" }));
      await user.click(screen.getByRole("combobox", { name: "Provider 1" }));
      expect(await screen.findAllByRole("option")).toHaveLength(2);
      await user.click(screen.getByRole("option", { name: "Globex" }));
      await user.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() => expect(server.requests.some((r) => r.method === "PUT")).toBe(true));
      expect(await server.requests.find((r) => r.method === "PUT")!.json()).toEqual(
        withoutPasskeys(saved),
      );
    });

    it("offers only the providers that vouch for the domain chosen", async () => {
      fakeServer(providers);
      await renderForm();

      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Add enforced domain" }));
      await user.click(screen.getByRole("combobox", { name: "Domain 1" }));
      await user.click(await screen.findByRole("option", { name: "acme.example" }));
      await user.click(screen.getByRole("combobox", { name: "Provider 1" }));
      expect(await screen.findAllByRole("option")).toHaveLength(1);
      expect(screen.getByRole("option", { name: "Acme SSO" })).toBeVisible();
    });

    it("asks for the domain and the provider of a row before sending anything", async () => {
      const server = fakeServer(providers);
      await renderForm();

      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Add enforced domain" }));
      await user.click(screen.getByRole("button", { name: "Save" }));

      expect(await screen.findByText("Choose a domain.")).toBeVisible();
      expect(screen.getByText("Choose a provider.")).toBeVisible();
      expect(server.requests.some((r) => r.method === "PUT")).toBe(false);
    });

    it("lists the rows already enforced and removes one", async () => {
      const enforced = {
        ...fresh,
        sso_enforced_domains: [
          { domain: "acme.example", provider: "acme" },
          { domain: "shared.example", provider: "globex" },
        ],
      };
      const server = fakeServer({
        ...providers,
        "PUT /instance/auth-settings": {
          status: 200,
          body: { ...enforced, sso_enforced_domains: [enforced.sso_enforced_domains[1]] },
        },
      });
      await renderForm(enforced);

      expect(await screen.findByRole("combobox", { name: "Domain 1" })).toHaveTextContent(
        "acme.example",
      );
      expect(screen.getByRole("combobox", { name: "Provider 2" })).toHaveTextContent("Globex");
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "Remove enforced domain 1" }));
      await user.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() => expect(server.requests.some((r) => r.method === "PUT")).toBe(true));
      const sent = (await server.requests.find((r) => r.method === "PUT")!.json()) as {
        sso_enforced_domains: unknown;
      };
      expect(sent.sso_enforced_domains).toEqual([{ domain: "shared.example", provider: "globex" }]);
    });

    it("explains why the provider of a saved row was refused", async () => {
      const enforced = {
        ...fresh,
        sso_enforced_domains: [{ domain: "shared.example", provider: "acme" }],
      };
      fakeServer({
        ...providers,
        "PUT /instance/auth-settings": problem(422, "invalid_auth_settings", {
          errors: [
            { pointer: "/sso_enforced_domains/0/provider", code: "provider_disabled", detail: "" },
          ],
        }),
      });
      await renderForm(enforced);

      const user = userEvent.setup();
      // Changing the provider makes the form dirty so it can be saved.
      await user.click(await screen.findByRole("combobox", { name: "Provider 1" }));
      await user.click(await screen.findByRole("option", { name: "Globex" }));
      await user.click(screen.getByRole("button", { name: "Save" }));

      expect(
        await screen.findByText("This provider is disabled: enable it first, or choose another."),
      ).toBeVisible();
      expect(screen.getByRole("combobox", { name: "Provider 1" })).toHaveAttribute(
        "aria-invalid",
        "true",
      );
    });
  });

  describe("passkeys", () => {
    const on = me(["passkeys"]);
    const held = {
      ...on,
      "GET /me/passkeys": { status: 200, body: { items: [passkey("p1", "Phone")] } },
    };
    const none = { ...on, "GET /me/passkeys": { status: 200, body: { items: [] } } };
    const unavailable = { ...on, "GET /me/passkeys": problem(409, "passkeys_unavailable") };
    const card = () => screen.getByRole("region", { name: "Passkeys" });
    const requirement = (name: RegExp) => within(card()).getByRole("radio", { name });

    it("have a card marked experimental, with who must confirm a password", async () => {
      fakeServer({ ...noProviders, ...held });
      await renderForm({ ...fresh, passkey_required: "instance_admins" }, { passkeys: true });

      expect(within(card()).getByText("Experimental")).toBeVisible();
      expect(within(card()).getByRole("switch", { name: "Passkey sign-in" })).toBeChecked();
      expect(
        within(card()).getByRole("group", { name: "Require a passkey with the password" }),
      ).toBeVisible();
      // A password confirmed with a passkey opened a session that stays.
      expect(
        within(card()).getByText(/ends the sessions opened with a passkey alone/),
      ).toBeInTheDocument();
      expect(within(card()).getAllByRole("radio")).toHaveLength(3);
      expect(requirement(/^Instance admins/)).toBeChecked();
      expect(screen.getByText(/leaves auth providers and passkeys/)).toBeInTheDocument();
      expect(await screen.findByText(/No password, no passkey/)).toBeInTheDocument();
    });

    it("are not spoken of while switched off, and saving leaves them as stored", async () => {
      const stored = { ...fresh, passkey_required: "everyone" as const };
      const server = fakeServer({
        ...noProviders,
        "PUT /instance/auth-settings": {
          status: 200,
          body: { ...stored, password_min_length: 16 },
        },
      });
      await renderForm(stored);

      expect(screen.queryByText(/passkey/i)).not.toBeInTheDocument();
      const user = await retype("Password minimum length", "16");
      await user.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() => expect(puts(server)).toHaveLength(1));
      expect(await puts(server)[0]!.json()).toEqual(
        withoutPasskeys({ ...fresh, password_min_length: 16 }),
      );
    });

    it("are saved with the other settings", async () => {
      const saved = {
        ...fresh,
        passkey_sign_in_enabled: false,
        passkey_required: "everyone" as const,
      };
      const server = fakeServer({
        ...noProviders,
        ...held,
        "PUT /instance/auth-settings": { status: 200, body: saved },
      });
      await renderForm(fresh, { passkeys: true });

      const user = userEvent.setup();
      await user.click(within(card()).getByRole("switch", { name: "Passkey sign-in" }));
      await user.click(requirement(/^Everyone/));
      await user.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() => expect(puts(server)).toHaveLength(1));
      expect(await puts(server)[0]!.json()).toEqual(saved);
    });

    it("cannot be required by an admin without one, who is shown where to add it", async () => {
      fakeServer({
        ...noProviders,
        ...none,
        "PUT /instance/auth-settings": problem(422, "passkey_required_for_caller"),
      });
      await renderForm(fresh, { passkeys: true });

      const user = userEvent.setup();
      await user.click(requirement(/^Instance admins/));
      await user.click(screen.getByRole("button", { name: "Save" }));

      // One alert, in the card and not above Save.
      const alert = await screen.findByRole("alert");
      expect(card()).toContainElement(alert);
      expect(alert).toHaveTextContent("Not saved: you hold no passkey yourself");
      // Whoever is covered without a passkey adds one at their next password: nobody is locked out.
      expect(alert).toHaveTextContent("The requirement would cover you too.");
      // In a tab of its own, so that what was chosen here is still there to save.
      const link = within(alert).getByRole("link", { name: /^Add a passkey/ });
      expect(link).toHaveAttribute("href", "/settings/sign-in-methods");
      expect(link).toHaveAttribute("target", "_blank");
      expect(requirement(/^Instance admins/)).toBeChecked();

      await user.click(requirement(/^Off/));
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("cannot be set on an instance without an address for them, which is said", async () => {
      fakeServer({ ...noProviders, ...unavailable });
      await renderForm(fresh, { passkeys: true });

      const notice = await screen.findByRole("region", { name: "Passkeys are unavailable" });
      expect(notice).toHaveTextContent("FLAGNETIC_BASE_URL");
      expect(within(card()).getByRole("switch", { name: "Passkey sign-in" })).toBeDisabled();
      for (const radio of within(card()).getAllByRole("radio")) expect(radio).toBeDisabled();
    });

    it("can stop being required there, since nobody could meet it", async () => {
      const server = fakeServer({
        ...noProviders,
        ...unavailable,
        "PUT /instance/auth-settings": { status: 200, body: fresh },
      });
      await renderForm({ ...fresh, passkey_required: "everyone" }, { passkeys: true });

      await screen.findByRole("region", { name: "Passkeys are unavailable" });
      expect(requirement(/^Everyone/)).toBeChecked();
      expect(requirement(/^Instance admins/)).toBeDisabled();
      const user = userEvent.setup();
      await user.click(requirement(/^Off/));
      await user.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() => expect(puts(server)).toHaveLength(1));
      expect(await puts(server)[0]!.json()).toEqual(fresh);
    });

    it("say what the instance lacks when it lost its address meanwhile", async () => {
      fakeServer({
        ...noProviders,
        ...held,
        "PUT /instance/auth-settings": problem(422, "base_url_required"),
      });
      await renderForm(fresh, { passkeys: true });

      const user = userEvent.setup();
      await user.click(requirement(/^Everyone/));
      await user.click(screen.getByRole("button", { name: "Save" }));

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Not saved: nobody could add a passkey");
      expect(alert).toHaveTextContent("FLAGNETIC_BASE_URL");
    });

    it("go from the form when they were switched off meanwhile, and the rest can be saved", async () => {
      const answers = [
        problem(403, "experimental_feature_disabled", { feature: "passkeys" }),
        { status: 200, body: { ...fresh, password_min_length: 16 } },
      ];
      const server = fakeServer({
        ...held,
        ...noProviders,
        "PUT /instance/auth-settings": () => answers.shift()!,
      });
      // Still on as far as this tab knows, and asked about again only on purpose.
      const client = signedInClient();
      client.setQueryDefaults(meQuery.queryKey, { staleTime: Infinity });
      await renderWithRouter(() => <AuthSettingsForm settings={fresh} />, "/", client);

      const user = await retype("Password minimum length", "16");
      await user.click(requirement(/^Everyone/));
      await user.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() =>
        expect(screen.queryByRole("region", { name: "Passkeys" })).not.toBeInTheDocument(),
      );
      expect(screen.getByRole("alert")).toHaveTextContent("passkeys are switched off now");
      await user.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() => expect(puts(server)).toHaveLength(2));
      expect(await puts(server)[1]!.json()).toEqual(
        withoutPasskeys({ ...fresh, password_min_length: 16 }),
      );
    });
  });
});

describe("the auth settings page", () => {
  it("opens with whether the instance can have passkeys already known", async () => {
    fakeServer({
      ...noProviders,
      "GET /instance/auth-settings": { status: 200, body: fresh },
      "GET /me/passkeys": problem(409, "passkeys_unavailable"),
    });
    const client = signedInClient();
    client.setQueryData(
      meQuery.queryKey,
      (me) => me && { ...me, member: me.member && { ...me.member, instance_admin: true } },
    );
    await renderRoute("/admin/auth-settings", client);

    expect(screen.getByRole("region", { name: "Passkeys are unavailable" })).toBeVisible();
  });
});
