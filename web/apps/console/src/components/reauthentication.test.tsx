import {
  type AuthMethods,
  type LinkedIdentity,
  type MemberAuthMethods,
  type Passkey,
  removeMyPasskey,
} from "@flagnetic/api";
import { useMutation } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { unwrap } from "@/lib/errors";
import { wasReauthenticating } from "@/lib/reauthentication";
import { type FakeAnswer, fakeServer, problem, reply, type Route } from "@/test/fake-server";
import { passkey, requestOptions, stubAuthenticator } from "@/test/passkeys";
import { renderWithProviders, signedInClient } from "@/test/render";

import { useReauthentication } from "./reauthentication";

const okta: LinkedIdentity = {
  id: "id-okta",
  provider: "okta",
  provider_name: "Okta",
  kind: "oidc",
  provider_enabled: true,
  subject: "00u7",
  linked_at: "2026-10-21T10:00:00Z",
};

/** An action that needs a recent sign-in, as a screen runs it. */
function Sensitive() {
  const { confirmed, dialog } = useReauthentication();
  const action = useMutation({
    mutationFn: () =>
      confirmed(
        () => unwrap(removeMyPasskey({ path: { passkey: "p9" } })),
        "/settings/sign-in-methods?add_passkey=true",
      ),
  });
  return (
    <>
      <button onClick={() => action.mutate()}>Do it</button>
      <p>{action.status}</p>
      {dialog}
    </>
  );
}

type Held = {
  passkeys?: Passkey[];
  password?: boolean;
  identities?: LinkedIdentity[];
  methods?: Partial<AuthMethods>;
  routes?: Partial<Record<Route, FakeAnswer | ((request: Request) => FakeAnswer)>>;
};

/** The server of a member whose sign-in is stale until they re-authenticate. */
function staleMember({ passkeys = [], password = true, identities = [], methods, routes }: Held) {
  let fresh = false;
  return fakeServer({
    "DELETE /me/passkeys/p9": () =>
      fresh ? { status: 204 } : problem(403, "reauthentication_required"),
    "GET /me/passkeys": reply({ items: passkeys }),
    "GET /me/identities": reply<MemberAuthMethods>({ password: { set: password }, identities }),
    "GET /auth/methods": reply({
      local_login_enabled: true,
      password_reset_available: false,
      providers: [],
      ...methods,
    }),
    "POST /me/reauthenticate/options": reply(requestOptions),
    "POST /me/reauthenticate": () => {
      fresh = true;
      return { status: 204 };
    },
    ...routes,
  });
}

async function attempt() {
  const user = userEvent.setup();
  renderWithProviders(<Sensitive />, signedInClient());
  await user.click(screen.getByRole("button", { name: "Do it" }));
  const dialog = await screen.findByRole("dialog", { name: "Confirm it is you" });
  return { user, dialog };
}

beforeEach(() => window.sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe("an action that needs a recent sign-in", () => {
  it("resumes once the member confirmed with a passkey, which is asked of one who holds it", async () => {
    const { get } = stubAuthenticator();
    const server = staleMember({ passkeys: [passkey("p1", "MacBook Pro")] });
    const { user, dialog } = await attempt();

    expect(within(dialog).queryByLabelText("Password")).not.toBeInTheDocument();
    expect(dialog).toHaveTextContent("your password alone is not enough here");
    await user.click(within(dialog).getByRole("button", { name: "Confirm with a passkey" }));

    expect(await screen.findByText("success")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(get).toHaveBeenCalledOnce();
    const proof = server.requests.find((request) => request.url.endsWith("/me/reauthenticate"));
    expect(await proof!.json()).toMatchObject({ credential: { id: "AQID", type: "public-key" } });
  });

  it("resumes once a member without a passkey gave their password", async () => {
    const server = staleMember({});
    const { user, dialog } = await attempt();

    expect(
      within(dialog).queryByRole("button", { name: "Confirm with a passkey" }),
    ).not.toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Password"), "correct horse{Enter}");

    expect(await screen.findByText("success")).toBeInTheDocument();
    const proof = server.requests.find((request) => request.url.endsWith("/me/reauthenticate"));
    expect(await proof!.json()).toEqual({ password: "correct horse" });
  });

  it("resumes with the password while passkeys are switched off", async () => {
    staleMember({ routes: { "GET /me/passkeys": problem(403, "experimental_feature_disabled") } });
    const { user, dialog } = await attempt();

    await user.type(within(dialog).getByLabelText("Password"), "correct horse{Enter}");
    expect(await screen.findByText("success")).toBeInTheDocument();
  });

  it("says under the field that the password is wrong, and asks for one that is missing", async () => {
    staleMember({
      routes: {
        "POST /me/reauthenticate": problem(422, "invalid_credentials", {
          errors: [{ pointer: "/password", code: "invalid_credentials", detail: "wrong" }],
        }),
      },
    });
    const { user, dialog } = await attempt();

    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
    expect(await within(dialog).findByText("Enter your password.")).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Password"), "wrong");
    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));

    expect(await within(dialog).findByText("That is not your current password.")).toBeVisible();
    expect(screen.getByText("pending")).toBeInTheDocument();
  });

  it("turns to the passkey when the member got one since the dialog opened", async () => {
    let passkeys: Passkey[] = [];
    staleMember({
      routes: {
        "GET /me/passkeys": () => reply({ items: passkeys }),
        "POST /me/reauthenticate": () => {
          passkeys = [passkey("p1", "iPhone")];
          return problem(401, "second_factor_required");
        },
      },
    });
    const { user, dialog } = await attempt();

    await user.type(within(dialog).getByLabelText("Password"), "correct horse{Enter}");

    expect(
      await within(dialog).findByRole("button", { name: "Confirm with a passkey" }),
    ).toBeInTheDocument();
    expect(within(dialog).queryByLabelText("Password")).not.toBeInTheDocument();
  });

  it("turns to the password when passkeys were switched off since the dialog opened", async () => {
    const off = problem(403, "experimental_feature_disabled", { feature: "passkeys" });
    let on = true;
    staleMember({
      routes: {
        "GET /me/passkeys": () => (on ? reply({ items: [passkey("p1", "iPhone")] }) : off),
        "POST /me/reauthenticate/options": () => {
          on = false;
          return off;
        },
      },
    });
    const { user, dialog } = await attempt();

    await user.click(within(dialog).getByRole("button", { name: "Confirm with a passkey" }));

    await user.type(await within(dialog).findByLabelText("Password"), "correct horse{Enter}");
    expect(await screen.findByText("success")).toBeInTheDocument();
  });

  it("explains a prompt the member closed, and lets them try again", async () => {
    const { get } = stubAuthenticator();
    get.mockRejectedValueOnce(new DOMException("no", "NotAllowedError"));
    staleMember({ passkeys: [passkey("p1", "MacBook Pro")] });
    const { user, dialog } = await attempt();

    await user.click(within(dialog).getByRole("button", { name: "Confirm with a passkey" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "The passkey was not confirmed",
    );
    await user.click(within(dialog).getByRole("button", { name: "Confirm with a passkey" }));

    expect(await screen.findByText("success")).toBeInTheDocument();
  });

  it("says that the passkey, not a password, could not be verified", async () => {
    stubAuthenticator();
    staleMember({
      passkeys: [passkey("p1", "MacBook Pro")],
      routes: {
        "POST /me/reauthenticate": problem(422, "invalid_credentials", {
          errors: [{ pointer: "/credential", code: "invalid_credentials", detail: "wrong" }],
        }),
      },
    });
    const { user, dialog } = await attempt();

    await user.click(within(dialog).getByRole("button", { name: "Confirm with a passkey" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "The passkey could not be verified. Start again.",
    );
  });

  it("offers the providers the member linked, coming back to what they were doing", async () => {
    staleMember({
      identities: [
        okta,
        { ...okta, id: "id-old", provider: "old", provider_name: "Old", provider_enabled: false },
      ],
    });
    const { user, dialog } = await attempt();

    const link = within(dialog).getByRole("link", { name: "Continue with Okta" });
    expect(link).toHaveAttribute(
      "href",
      "/sso/okta/start?intent=reauthenticate&return_to=%2Fsettings%2Fsign-in-methods%3Fadd_passkey%3Dtrue",
    );
    // One at a disabled provider confirms nothing.
    expect(within(dialog).queryByRole("link", { name: "Continue with Old" })).toBeNull();

    link.addEventListener("click", (event) => event.preventDefault());
    await user.click(link);
    expect(wasReauthenticating()).toBe(true);
  });

  it("offers only the provider an email's domain is enforced to", async () => {
    const server = staleMember({
      passkeys: [passkey("p1", "MacBook Pro")],
      identities: [okta, { ...okta, id: "id-gh", provider: "github", provider_name: "GitHub" }],
      methods: {
        enforced_provider: { slug: "okta", display_name: "Okta", kind: "oidc", icon: "okta" },
      },
    });
    const { dialog } = await attempt();

    expect(
      within(dialog)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Continue with Okta"]);
    expect(within(dialog).queryByRole("button", { name: "Confirm with a passkey" })).toBeNull();
    // Only the domain of the address travels in the query.
    const asked = server.requests.find((request) => request.url.includes("/auth/methods"));
    expect(new URL(asked!.url).searchParams.get("email")).toBe("@example.com");
  });

  it("says to sign in again when nothing here can confirm the member", async () => {
    staleMember({ methods: { local_login_enabled: false } });
    const { dialog } = await attempt();

    expect(dialog).toHaveTextContent("Sign out and sign in again");
    expect(within(dialog).queryByLabelText("Password")).not.toBeInTheDocument();
  });

  it("leaves the action undone when the member cancels, and asks again the next time", async () => {
    const server = staleMember({});
    const { user, dialog } = await attempt();

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByText("error")).toBeInTheDocument();
    expect(server.requests.filter((r) => r.method === "DELETE")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Do it" }));
    expect(await screen.findByRole("dialog", { name: "Confirm it is you" })).toBeInTheDocument();
  });
});
