import type { LinkedIdentity } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { rememberReauthenticating, wasReauthenticating } from "@/lib/reauthentication";
import { fakeServer, problem } from "@/test/fake-server";
import { renderWithProviders, signedInClient } from "@/test/render";

import { SignInMethods } from "./sign-in-methods";

function identity(slug: string, name: string, extra: Partial<LinkedIdentity> = {}): LinkedIdentity {
  return {
    id: `id-${slug}`,
    provider: slug,
    provider_name: name,
    kind: "oidc",
    provider_enabled: true,
    subject: `subject-${slug}`,
    linked_at: "2026-10-21T10:00:00Z",
    ...extra,
  };
}

const acme = { slug: "acme", display_name: "Acme SSO", kind: "oidc", icon: "okta" };
const globex = { slug: "globex", display_name: "Globex", kind: "saml", icon: "building" };

const authMethods = {
  status: 200,
  body: { local_login_enabled: true, password_reset_available: false, providers: [acme, globex] },
};

const noPasskeys = { status: 200, body: { items: [] } };

function rows() {
  return within(screen.getByRole("table", { name: "The identities you linked", hidden: true }))
    .getAllByRole("row", { hidden: true })
    .slice(1);
}

describe("the sign-in methods", () => {
  it("mark passkeys as experimental", async () => {
    fakeServer({
      "GET /me/identities": { status: 200, body: { password: { set: false }, identities: [] } },
      "GET /me/passkeys": noPasskeys,
      "GET /auth/methods": authMethods,
    });
    renderWithProviders(<SignInMethods />, signedInClient());
    expect(await screen.findByRole("heading", { name: "Passkeys" })).toBeInTheDocument();
    expect(screen.getByText("Experimental")).toBeInTheDocument();
    expect(await screen.findByText(/you sign in with a passkey or/)).toBeInTheDocument();
  });

  it("speak of no passkey while the instance has them switched off, nor ask for them", async () => {
    let set = false;
    fakeServer({
      "GET /me/identities": () => ({
        status: 200,
        body: { password: { set }, identities: [identity("acme", "Acme SSO")] },
      }),
      "GET /auth/methods": authMethods,
    });
    const off = () => signedInClient("ada", { experimental_features: [] });
    const without = renderWithProviders(<SignInMethods />, off());
    expect(
      await screen.findByText(
        "You have no password, so you sign in through a provider you linked. To set a password, ask an instance admin for a password reset link.",
      ),
    ).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/passkey|experimental/i);
    without.unmount();

    set = true;
    renderWithProviders(<SignInMethods />, off());
    await userEvent.click(await screen.findByRole("button", { name: "Remove password" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "You will sign in through the providers you linked.",
    );
    expect(document.body).not.toHaveTextContent(/passkey/i);
  });

  it("shows when the password was set and lists each identity with its provider and last sign-in", async () => {
    fakeServer({
      "GET /me/identities": {
        status: 200,
        body: {
          password: { set: true, set_at: "2026-10-01T09:00:00Z" },
          identities: [
            identity("acme", "Acme SSO", { last_sign_in_at: "2026-10-22T08:00:00Z" }),
            identity("globex", "Globex", {
              kind: "saml",
              provider_enabled: false,
            }),
          ],
        },
      },
      "GET /me/passkeys": noPasskeys,
      "GET /auth/methods": authMethods,
    });
    renderWithProviders(<SignInMethods />, signedInClient());

    expect(await screen.findByText(/Your password was set on/)).toBeInTheDocument();
    await waitFor(() => expect(rows()).toHaveLength(2));
    const [first, second] = rows();
    expect(first).toHaveTextContent("Acme SSO");
    expect(first).toHaveTextContent("OpenID Connect");
    expect(first).toHaveTextContent("subject-acme");
    expect(first).not.toHaveTextContent("Never");
    expect(first).not.toHaveTextContent("Provider disabled");
    expect(second).toHaveTextContent("SAML");
    expect(second).toHaveTextContent("Never");
    expect(second).toHaveTextContent("Provider disabled");
  });

  it("explains a member with no password and offers no form to change it", async () => {
    fakeServer({
      "GET /me/identities": {
        status: 200,
        body: { password: { set: false }, identities: [identity("acme", "Acme SSO")] },
      },
      "GET /me/passkeys": noPasskeys,
      "GET /auth/methods": authMethods,
    });
    renderWithProviders(<SignInMethods />, signedInClient());

    // The server mails no password reset to a member who holds no password, so
    // the forgotten-password page is no way to set one.
    expect(
      await screen.findByText(
        "You have no password, so you sign in with a passkey or through a provider you linked. To set a password, ask an instance admin for a password reset link.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Current password")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove password" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Changing it signs out/)).not.toBeInTheDocument();
  });

  it("removes the password after saying what it ends, then shows there is none", async () => {
    let password: { set: boolean; set_at?: string } = {
      set: true,
      set_at: "2026-10-01T09:00:00Z",
    };
    const server = fakeServer({
      "GET /me/identities": () => ({
        status: 200,
        body: { password, identities: [identity("acme", "Acme SSO")] },
      }),
      "GET /me/passkeys": noPasskeys,
      "GET /auth/methods": authMethods,
      "DELETE /me/password": () => {
        password = { set: false };
        return { status: 204 };
      },
    });
    renderWithProviders(<SignInMethods />, signedInClient());
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Remove password" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove your password" });
    expect(dialog).toHaveTextContent(
      "You will sign in with your passkeys and through the providers you linked",
    );
    await user.click(within(dialog).getByRole("button", { name: "Remove password" }));

    expect(await screen.findByText(/You have no password/)).toBeInTheDocument();
    expect(server.requests.some((request) => request.method === "DELETE")).toBe(true);
  });

  it("shows the new date once the password is changed", async () => {
    let setAt = "2026-10-01T09:00:00Z";
    fakeServer({
      "GET /me/identities": () => ({
        status: 200,
        body: { password: { set: true, set_at: setAt }, identities: [] },
      }),
      "GET /me/passkeys": noPasskeys,
      "GET /auth/methods": authMethods,
      "POST /me/password": () => {
        setAt = "2027-03-15T09:00:00Z";
        return { status: 204 };
      },
    });
    renderWithProviders(<SignInMethods />, signedInClient());
    const user = userEvent.setup();

    expect(await screen.findByText(/Your password was set on/)).toHaveTextContent("2026");
    await user.type(screen.getByLabelText("Current password"), "old password here");
    await user.type(screen.getByLabelText("New password"), "a new long password");
    await user.type(screen.getByLabelText("Confirm the new password"), "a new long password");
    await user.click(screen.getByRole("button", { name: "Change password" }));

    await waitFor(() =>
      expect(screen.getByText(/Your password was set on/)).toHaveTextContent("2027"),
    );
  });

  it("explains that the last way in cannot be removed, keeping the password", async () => {
    fakeServer({
      "GET /me/identities": {
        status: 200,
        body: { password: { set: true, set_at: "2026-10-01T09:00:00Z" }, identities: [] },
      },
      "GET /me/passkeys": noPasskeys,
      "GET /auth/methods": authMethods,
      "DELETE /me/password": problem(409, "last_auth_method"),
    });
    renderWithProviders(<SignInMethods />, signedInClient());
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Remove password" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove your password" });
    await user.click(within(dialog).getByRole("button", { name: "Remove password" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "That is the only usable way to sign in left",
    );
    expect(screen.getByLabelText("Current password")).toBeInTheDocument();
  });

  it("unlinks an identity after saying what it means", async () => {
    let identities = [identity("acme", "Acme SSO"), identity("globex", "Globex", { kind: "saml" })];
    const server = fakeServer({
      "GET /me/identities": () => ({
        status: 200,
        body: { password: { set: true, set_at: "2026-10-01T09:00:00Z" }, identities },
      }),
      "GET /me/passkeys": noPasskeys,
      "GET /auth/methods": authMethods,
      "DELETE /me/identities/id-acme": () => {
        identities = identities.filter((i) => i.provider !== "acme");
        return { status: 204 };
      },
    });
    renderWithProviders(<SignInMethods />, signedInClient());
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Unlink Acme SSO" }));
    const dialog = await screen.findByRole("dialog", { name: "Unlink Acme SSO" });
    expect(dialog).toHaveTextContent("You will no longer be able to sign in through Acme SSO");
    await user.click(within(dialog).getByRole("button", { name: "Unlink" }));

    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).toHaveTextContent("Globex");
    expect(server.requests.some((request) => request.method === "DELETE")).toBe(true);
  });

  it.each([
    ["last_auth_method", "That is the only usable way to sign in left"],
    ["provider_enforced", "signs in through this provider only"],
    ["member_provisioned", "The provider manages this member"],
  ])("explains the refusal %s and keeps the identity", async (code, sentence) => {
    fakeServer({
      "GET /me/identities": {
        status: 200,
        body: { password: { set: false }, identities: [identity("acme", "Acme SSO")] },
      },
      "GET /me/passkeys": noPasskeys,
      "GET /auth/methods": authMethods,
      "DELETE /me/identities/id-acme": problem(409, code),
    });
    renderWithProviders(<SignInMethods />, signedInClient());
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Unlink Acme SSO" }));
    const dialog = await screen.findByRole("dialog", { name: "Unlink Acme SSO" });
    await user.click(within(dialog).getByRole("button", { name: "Unlink" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(sentence);
    expect(rows()).toHaveLength(1);
  });

  it("offers only the enabled providers not linked yet, and sends the browser to the start address", async () => {
    const navigate = vi.fn();
    const server = fakeServer({
      "GET /me/identities": {
        status: 200,
        body: { password: { set: true }, identities: [identity("acme", "Acme SSO")] },
      },
      "GET /me/passkeys": noPasskeys,
      "GET /auth/methods": authMethods,
      "POST /me/identities/globex/link": {
        status: 200,
        body: { start_url: "/sso/globex/start?attempt=1" },
      },
    });
    renderWithProviders(<SignInMethods navigate={navigate} />, signedInClient());
    const user = userEvent.setup();

    const list = await screen.findByRole("list", { name: "Providers you can link" });
    expect(within(list).queryByRole("button", { name: "Link Acme SSO" })).toBeNull();
    // The button carries the icon chosen for the provider, its name its text alone.
    const globexButton = within(list).getByRole("button", { name: "Link Globex" });
    expect(globexButton.querySelector('svg[data-icon="building"]')).not.toBeNull();
    // A re-authentication given up by going back to the page must not word a failed linking.
    rememberReauthenticating();
    await user.click(globexButton);

    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/sso/globex/start?attempt=1"));
    expect(wasReauthenticating()).toBe(false);
    const post = server.requests.find((request) => request.method === "POST");
    expect(await post!.json()).toEqual({ return_to: "/settings/sign-in-methods" });
  });

  it("explains a provider that cannot be reached", async () => {
    fakeServer({
      "GET /me/identities": {
        status: 200,
        body: { password: { set: true }, identities: [] },
      },
      "GET /me/passkeys": noPasskeys,
      "GET /auth/methods": authMethods,
      "POST /me/identities/acme/link": problem(502, "provider_unreachable"),
    });
    renderWithProviders(<SignInMethods navigate={() => {}} />, signedInClient());
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Link Acme SSO" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The identity provider could not be reached",
    );
  });

  it("says when no provider is enabled, and when every one is linked", async () => {
    fakeServer({
      "GET /me/identities": {
        status: 200,
        body: { password: { set: true }, identities: [] },
      },
      "GET /me/passkeys": noPasskeys,
      "GET /auth/methods": {
        status: 200,
        body: { local_login_enabled: true, password_reset_available: false, providers: [] },
      },
    });
    const none = renderWithProviders(<SignInMethods />, signedInClient());
    expect(await screen.findByText("No provider is enabled on this instance.")).toBeVisible();
    none.unmount();

    fakeServer({
      "GET /me/identities": {
        status: 200,
        body: {
          password: { set: true },
          identities: [identity("acme", "Acme SSO"), identity("globex", "Globex")],
        },
      },
      "GET /me/passkeys": noPasskeys,
      "GET /auth/methods": authMethods,
    });
    renderWithProviders(<SignInMethods />, signedInClient());
    expect(await screen.findByText("You have linked every enabled provider.")).toBeVisible();
  });

  it.each([
    ["identity_linked", "already linked to another member"],
    ["attempt_mismatch", "started in another browser"],
  ])("explains the error %s a failed linking returned with", async (code, sentence) => {
    fakeServer({
      "GET /me/identities": { status: 200, body: { password: { set: true }, identities: [] } },
      "GET /me/passkeys": noPasskeys,
      "GET /auth/methods": authMethods,
    });
    renderWithProviders(<SignInMethods error={code} />, signedInClient());

    expect(await screen.findByRole("alert")).toHaveTextContent(sentence);
  });

  it("words the error of a failed re-authentication as one, also after a reload, until the page opens without it", async () => {
    const routes = {
      "GET /me/identities": { status: 200, body: { password: { set: true }, identities: [] } },
      "GET /me/passkeys": noPasskeys,
      "GET /auth/methods": authMethods,
    };
    fakeServer(routes);
    rememberReauthenticating();
    const back = renderWithProviders(<SignInMethods error="idp_error" />, signedInClient());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The identity provider refused to confirm it is you or did not answer in full, so nothing was changed",
    );
    back.unmount();

    const reloaded = renderWithProviders(<SignInMethods error="idp_error" />, signedInClient());
    expect(await screen.findByRole("alert")).toHaveTextContent("nothing was changed");
    reloaded.unmount();

    renderWithProviders(<SignInMethods />, signedInClient());
    expect(await screen.findByText(/You have no passkey yet/)).toBeInTheDocument();
    expect(wasReauthenticating()).toBe(false);
  });

  it("names the provider whose required groups refused a linking", async () => {
    fakeServer({
      "GET /me/identities": { status: 200, body: { password: { set: true }, identities: [] } },
      "GET /me/passkeys": noPasskeys,
      "GET /auth/methods": authMethods,
    });
    renderWithProviders(
      <SignInMethods error="group_not_allowed" errorProvider="acme" />,
      signedInClient(),
    );

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Your Acme SSO account is not in a group",
      ),
    );
  });

  it("puts removing the password beside changing it, the change last", async () => {
    fakeServer({
      "GET /me/identities": {
        status: 200,
        body: { password: { set: true, set_at: "2026-10-01T09:00:00Z" }, identities: [] },
      },
      "GET /me/passkeys": noPasskeys,
      "GET /auth/methods": authMethods,
    });
    renderWithProviders(<SignInMethods />, signedInClient());

    const change = await screen.findByRole("button", { name: "Change password" });
    const remove = screen.getByRole("button", { name: "Remove password" });
    expect(change.parentElement).toBe(remove.parentElement);
    expect(remove.compareDocumentPosition(change) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Removing opens its confirmation rather than submitting the form around it.
    await userEvent.click(remove);
    expect(await screen.findByRole("dialog", { name: "Remove your password" })).toBeVisible();
    expect(screen.queryByText("Enter your current password.")).not.toBeInTheDocument();
  });
});
