import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fakeServer, problem } from "@/test/fake-server";
import { requestOptions, stubAuthenticator } from "@/test/passkeys";
import { renderWithProviders, renderWithRouter } from "@/test/render";

import { SignInForm, SignInLead } from "./sign-in-form";

const methods = { status: 200, body: { local_login_enabled: true, providers: [] } };
const me = {
  member: {
    id: "0192f0c4-0000-7000-8000-000000000001",
    email: "ada@example.com",
    display_name: "Ada",
    status: "active",
    instance_admin: false,
    locale: null,
  },
  credential: { method: "session" },
  client_ip: "127.0.0.1",
};

async function signIn(email: string, password: string) {
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Email"), email);
  await user.type(screen.getByLabelText("Password"), password);
  await user.click(screen.getByRole("button", { name: "Sign in" }));
}

describe("the sign-in form", () => {
  it("signs in with email and password as JSON, handing over the caller", async () => {
    const server = fakeServer({
      "GET /auth/methods": methods,
      "POST /auth/sign-in": { status: 200, body: me },
    });
    const onSignedIn = vi.fn();
    renderWithProviders(<SignInForm onSignedIn={onSignedIn} />);

    await signIn("ada@example.com", "correct horse battery");

    await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
    expect(onSignedIn.mock.calls[0]![0]).toMatchObject({ member: { email: "ada@example.com" } });
    const sent = server.requests.find((r) => r.url.endsWith("/auth/sign-in"))!;
    expect(sent.headers.get("Content-Type")).toBe("application/json");
    expect(await sent.json()).toEqual({
      email: "ada@example.com",
      password: "correct horse battery",
    });
  });

  it("asks for what is missing before sending anything", async () => {
    const server = fakeServer({ "GET /auth/methods": methods });
    renderWithProviders(<SignInForm onSignedIn={vi.fn()} />);

    await userEvent.setup().click(await screen.findByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("Enter your email.")).toBeInTheDocument();
    expect(screen.getByText("Enter your password.")).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveAttribute("aria-invalid", "true");
    expect(server.requests.some((r) => r.url.endsWith("/auth/sign-in"))).toBe(false);
  });

  it.each([
    [problem(401, "invalid_credentials"), "The email or the password is not right."],
    [
      problem(429, "locked", { retry_after: 120 }),
      "Too many failed attempts for this email. Try again in 2 minutes.",
    ],
    [
      problem(429, "rate_limited", { retry_after: 600 }),
      "Too many sign-in attempts from your network. Try again in 10 minutes.",
    ],
    [problem(503, "busy"), "The server is busy checking other passwords. Try again in a moment."],
  ])("explains the refusal %#", async (answer, message) => {
    fakeServer({ "GET /auth/methods": methods, "POST /auth/sign-in": answer });
    renderWithProviders(<SignInForm onSignedIn={vi.fn()} />);

    await signIn("ada@example.com", "a password");

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
  });

  it("says the session ended when the member was sent here for that", () => {
    fakeServer({ "GET /auth/methods": methods });
    renderWithProviders(<SignInForm ended onSignedIn={vi.fn()} />);

    expect(screen.getByRole("status")).toHaveTextContent(
      "Your session has ended. Sign in again to continue.",
    );
  });

  it("says so when no way in is enabled", async () => {
    fakeServer({
      "GET /auth/methods": { status: 200, body: { local_login_enabled: false, providers: [] } },
    });
    renderWithProviders(<SignInForm onSignedIn={vi.fn()} />);

    expect(
      await screen.findByText("No way to sign in is enabled on this instance. Ask its operator."),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
  });

  describe("with auth providers", () => {
    const providers = [
      { slug: "acme", display_name: "Acme SSO", kind: "oidc", icon: "okta" },
      { slug: "globex", display_name: "Globex", kind: "saml", icon: "shield" },
    ];
    const withProviders = {
      status: 200,
      body: { local_login_enabled: true, password_reset_available: true, providers },
    };
    const lookup = (answer: Record<string, unknown>) => (request: Request) => {
      const email = new URL(request.url).searchParams.get("email");
      return email === null
        ? withProviders
        : { status: 200, body: { ...withProviders.body, ...answer } };
    };

    it("offers a way in per enabled provider, keeping where the member was going", async () => {
      fakeServer({ "GET /auth/methods": withProviders });
      renderWithProviders(<SignInForm returnTo="/projects/checkout?tab=a" onSignedIn={vi.fn()} />);

      const acme = await screen.findByRole("link", { name: "Sign in with Acme SSO" });
      expect(acme).toHaveAttribute(
        "href",
        "/sso/acme/start?return_to=%2Fprojects%2Fcheckout%3Ftab%3Da",
      );
      expect(acme.querySelector("svg")).toHaveAttribute("data-icon", "okta");
      expect(screen.getByRole("link", { name: "Sign in with Globex" })).toHaveAttribute(
        "href",
        expect.stringMatching(/^\/sso\/globex\/start/),
      );
      expect(
        screen.getByRole("link", { name: "Sign in with Globex" }).querySelector("svg"),
      ).toHaveAttribute("data-icon", "shield");
    });

    it("asks for the email first, and for the password only once it is known to need one", async () => {
      const server = fakeServer({
        "GET /auth/methods": lookup({}),
        "POST /auth/sign-in": { status: 200, body: me },
      });
      const onSignedIn = vi.fn();
      await renderWithRouter(() => <SignInForm onSignedIn={onSignedIn} />);

      expect(await screen.findByLabelText("Email")).toBeVisible();
      expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
      const user = userEvent.setup();
      await user.type(screen.getByLabelText("Email"), "ada@example.com");
      await user.click(screen.getByRole("button", { name: "Continue" }));

      expect(await screen.findByLabelText("Password")).toBeVisible();
      expect(screen.getByLabelText("Email")).toHaveAttribute("readonly");
      const asked = server.requests.find((r) => new URL(r.url).searchParams.has("email"))!;
      // Only the domain is asked about: the address would reach a proxy's access log.
      expect(new URL(asked.url).searchParams.get("email")).toBe("@example.com");
      expect(asked.url).not.toContain("ada");

      await user.type(screen.getByLabelText("Password"), "correct horse battery");
      await user.click(screen.getByRole("button", { name: "Sign in" }));
      await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
    });

    it("sends none of what was typed when it has no domain", async () => {
      const server = fakeServer({ "GET /auth/methods": lookup({}) });
      await renderWithRouter(() => <SignInForm onSignedIn={vi.fn()} />);

      const user = userEvent.setup();
      await user.type(await screen.findByLabelText("Email"), "ada");
      await user.click(screen.getByRole("button", { name: "Continue" }));

      await waitFor(() =>
        expect(server.requests.some((r) => new URL(r.url).searchParams.has("email"))).toBe(true),
      );
      const asked = server.requests.find((r) => new URL(r.url).searchParams.has("email"))!;
      expect(new URL(asked.url).searchParams.get("email")).toBe("@");
    });

    it("asks for the email before sending anything", async () => {
      const server = fakeServer({ "GET /auth/methods": withProviders });
      renderWithProviders(<SignInForm onSignedIn={vi.fn()} />);

      await userEvent.setup().click(await screen.findByRole("button", { name: "Continue" }));

      expect(await screen.findByText("Enter your email.")).toBeVisible();
      expect(server.requests.some((r) => new URL(r.url).searchParams.has("email"))).toBe(false);
    });

    it("sends an email in an enforced domain to its provider, keeping where the member was going", async () => {
      fakeServer({
        "GET /auth/methods": lookup({
          enforced_provider: providers[1],
          password_reset_available: false,
        }),
      });
      const redirect = vi.fn();
      renderWithProviders(
        <SignInForm returnTo="/projects/checkout" onRedirect={redirect} onSignedIn={vi.fn()} />,
      );

      const user = userEvent.setup();
      await user.type(await screen.findByLabelText("Email"), "ada@globex.example");
      await user.click(screen.getByRole("button", { name: "Continue" }));

      await waitFor(() =>
        expect(redirect).toHaveBeenCalledWith("/sso/globex/start?return_to=%2Fprojects%2Fcheckout"),
      );
      expect(await screen.findByRole("status")).toHaveTextContent("Taking you to Globex");
      expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
    });

    it("asks for the email again when the browser comes back from the provider", async () => {
      fakeServer({ "GET /auth/methods": lookup({ enforced_provider: providers[1] }) });
      renderWithProviders(<SignInForm onRedirect={vi.fn()} onSignedIn={vi.fn()} />);

      const user = userEvent.setup();
      await user.type(await screen.findByLabelText("Email"), "ada@globex.example");
      await user.click(screen.getByRole("button", { name: "Continue" }));
      expect(await screen.findByRole("status")).toHaveTextContent("Taking you to Globex");

      // The page restored from the back-forward cache, as it was left.
      const restored = new Event("pageshow");
      Object.defineProperty(restored, "persisted", { value: true });
      window.dispatchEvent(restored);

      expect(await screen.findByRole("button", { name: "Continue" })).toBeVisible();
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Sign in with Globex" })).toBeVisible();
    });

    it("goes back to the email to try another", async () => {
      fakeServer({ "GET /auth/methods": lookup({}) });
      await renderWithRouter(() => <SignInForm onSignedIn={vi.fn()} />);

      const user = userEvent.setup();
      await user.type(await screen.findByLabelText("Email"), "ada@example.com");
      await user.click(screen.getByRole("button", { name: "Continue" }));
      await user.type(await screen.findByLabelText("Password"), "half typed");
      await user.click(screen.getByRole("button", { name: "Use another email" }));

      expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
      expect(screen.getByLabelText("Email")).not.toHaveAttribute("readonly");
      expect(screen.getByLabelText("Email")).toHaveFocus();
    });

    it("offers the forgotten-password page by what the email's domain allows", async () => {
      fakeServer({
        "GET /auth/methods": lookup({ password_reset_available: false }),
      });
      await renderWithRouter(() => <SignInForm onSignedIn={vi.fn()} />);

      const user = userEvent.setup();
      await user.type(await screen.findByLabelText("Email"), "ada@example.com");
      await user.click(screen.getByRole("button", { name: "Continue" }));

      expect(await screen.findByLabelText("Password")).toBeVisible();
      expect(screen.queryByRole("link", { name: "Forgot your password?" })).not.toBeInTheDocument();
    });

    it("says so when the instance could not say where the email signs in", async () => {
      fakeServer({
        "GET /auth/methods": (request) =>
          new URL(request.url).searchParams.has("email") ? problem(503, "busy") : withProviders,
      });
      renderWithProviders(<SignInForm onSignedIn={vi.fn()} />);

      const user = userEvent.setup();
      await user.type(await screen.findByLabelText("Email"), "ada@example.com");
      await user.click(screen.getByRole("button", { name: "Continue" }));

      expect(await screen.findByRole("alert")).toHaveTextContent("busy");
      expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
    });

    it("names the provider when the server refuses the password of an enforced email", async () => {
      fakeServer({
        "GET /auth/methods": lookup({}),
        "POST /auth/sign-in": problem(403, "sso_required", { provider: "globex" }),
      });
      await renderWithRouter(() => <SignInForm returnTo="/x" onSignedIn={vi.fn()} />);

      const user = userEvent.setup();
      await user.type(await screen.findByLabelText("Email"), "ada@globex.example");
      await user.click(screen.getByRole("button", { name: "Continue" }));
      await user.type(await screen.findByLabelText("Password"), "a password");
      await user.click(screen.getByRole("button", { name: "Sign in" }));

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Your email address signs in through Globex only",
      );
      expect(screen.getAllByRole("link", { name: "Sign in with Globex" })[0]).toHaveAttribute(
        "href",
        "/sso/globex/start?return_to=%2Fx",
      );
    });

    it("offers only the providers when local login is off", async () => {
      fakeServer({
        "GET /auth/methods": { status: 200, body: { local_login_enabled: false, providers } },
      });
      renderWithProviders(<SignInForm onSignedIn={vi.fn()} />);

      expect(await screen.findByRole("link", { name: "Sign in with Acme SSO" })).toBeVisible();
      expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
      expect(screen.queryByLabelText("Email")).not.toBeInTheDocument();
      expect(screen.queryByText(/No way to sign in/)).not.toBeInTheDocument();
    });

    it.each([
      ["member_not_found", "No member of this instance matches that account."],
      ["attempt_mismatch", "That sign-in was started in another browser or window"],
      ["sso_failed", "Signing in through the identity provider failed."],
    ])("explains the error %s the provider sent the member back with", async (code, message) => {
      fakeServer({ "GET /auth/methods": withProviders });
      renderWithProviders(<SignInForm error={code} onSignedIn={vi.fn()} />);

      expect(await screen.findByRole("alert")).toHaveTextContent(message);
    });

    it("names the provider an enforced email must use", async () => {
      fakeServer({ "GET /auth/methods": withProviders });
      renderWithProviders(
        <SignInForm error="sso_required" errorProvider="acme" onSignedIn={vi.fn()} />,
      );

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Your email address signs in through Acme SSO only. Use its button.",
      );
    });
  });

  it("explains a password refused because local login was switched off meanwhile", async () => {
    fakeServer({
      "GET /auth/methods": methods,
      "POST /auth/sign-in": problem(403, "local_login_disabled"),
    });
    renderWithProviders(<SignInForm onSignedIn={vi.fn()} />);

    await signIn("ada@example.com", "a password");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This instance signs nobody in with a password. Sign in through your identity provider instead.",
    );
  });

  it.each([
    ["second_factor_required", "second_factor"],
    ["passkey_enrolment_required", "enrol"],
  ])("goes on to the passkey a right password owes (%s), refusing nothing", async (code, owed) => {
    fakeServer({
      "GET /auth/methods": methods,
      "POST /auth/sign-in": problem(401, code),
    });
    const onPasskeyOwed = vi.fn();
    const onSignedIn = vi.fn();
    renderWithProviders(<SignInForm onPasskeyOwed={onPasskeyOwed} onSignedIn={onSignedIn} />);

    await signIn("ada@example.com", "correct horse battery");

    await waitFor(() => expect(onPasskeyOwed).toHaveBeenCalledExactlyOnceWith(owed));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it("says that a sign-in waiting for its passkey was cancelled", async () => {
    fakeServer({ "GET /auth/methods": methods });
    renderWithProviders(<SignInForm error="sign_in_expired" onSignedIn={() => {}} />);

    expect(await screen.findByRole("status")).toHaveTextContent(
      /That sign-in was cancelled.*Sign in again\./,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(await screen.findByLabelText("Email")).toBeVisible();
  });

  it("says that passwords were switched off while a sign-in waited for its passkey", async () => {
    fakeServer({ "GET /auth/methods": methods });
    renderWithProviders(<SignInForm error="local_login_disabled" onSignedIn={() => {}} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This instance signs nobody in with a password.",
    );
  });

  describe("a forgotten password", () => {
    it("offers the forgotten-password page when the instance mails resets", async () => {
      fakeServer({
        "GET /auth/methods": {
          status: 200,
          body: { local_login_enabled: true, password_reset_available: true, providers: [] },
        },
      });
      await renderWithRouter(() => <SignInForm onSignedIn={vi.fn()} />);

      expect(await screen.findByRole("link", { name: "Forgot your password?" })).toHaveAttribute(
        "href",
        "/forgot-password",
      );
    });

    it("offers nothing that would lead to a dead end when it mails none", async () => {
      fakeServer({
        "GET /auth/methods": {
          status: 200,
          body: { local_login_enabled: true, password_reset_available: false, providers: [] },
        },
      });
      await renderWithRouter(() => <SignInForm onSignedIn={vi.fn()} />);

      expect(await screen.findByLabelText("Password")).toBeVisible();
      expect(screen.queryByRole("link", { name: "Forgot your password?" })).not.toBeInTheDocument();
    });
  });
});

describe("signing in with a passkey", () => {
  const github = { slug: "github", display_name: "GitHub", kind: "oauth2", icon: "github" };
  const offered = (extra: Record<string, unknown> = {}) => ({
    status: 200,
    body: {
      local_login_enabled: true,
      password_reset_available: false,
      passkey_sign_in_available: true,
      providers: [github],
      ...extra,
    },
  });
  const button = () => screen.findByRole("button", { name: "Sign in with a passkey" });
  const begun = (server: ReturnType<typeof fakeServer>) =>
    server.requests.filter((r) => r.url.endsWith("/auth/passkey/options"));

  afterEach(() => vi.unstubAllGlobals());

  it("comes first after the email, before the providers, where the instance takes one", async () => {
    fakeServer({ "GET /auth/methods": offered() });
    renderWithProviders(<SignInForm onSignedIn={vi.fn()} />);

    const passkey = await button();
    const follows = (before: HTMLElement, after: HTMLElement) =>
      before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING;
    expect(follows(screen.getByRole("button", { name: "Continue" }), passkey)).toBeTruthy();
    expect(
      follows(passkey, screen.getByRole("link", { name: "Sign in with GitHub" })),
    ).toBeTruthy();
  });

  it("is not offered where the instance takes none", async () => {
    fakeServer({ "GET /auth/methods": offered({ passkey_sign_in_available: false }) });
    renderWithProviders(<SignInForm onSignedIn={vi.fn()} />);

    expect(await screen.findByLabelText("Email")).toHaveAttribute("autocomplete", "username");
    expect(screen.queryByRole("button", { name: "Sign in with a passkey" })).toBeNull();
  });

  it("is the way in on its own when the instance has no other", async () => {
    stubAuthenticator();
    fakeServer({
      "GET /auth/methods": offered({ local_login_enabled: false, providers: [] }),
      "POST /auth/passkey/options": { status: 200, body: requestOptions },
      "POST /auth/passkey/sign-in": problem(401, "invalid_credentials"),
    });
    renderWithProviders(<SignInForm onSignedIn={vi.fn()} />);

    await userEvent.setup().click(await button());

    expect(await screen.findByRole("alert")).toHaveTextContent("That passkey was not accepted.");
    expect(screen.queryByLabelText("Email")).toBeNull();
  });

  it("signs in the person the passkey belongs to, sending no more of a typed email than its domain", async () => {
    stubAuthenticator();
    const server = fakeServer({
      "GET /auth/methods": offered(),
      "POST /auth/passkey/options": { status: 200, body: requestOptions },
      "POST /auth/passkey/sign-in": { status: 200, body: me },
    });
    const onSignedIn = vi.fn();
    renderWithProviders(<SignInForm onSignedIn={onSignedIn} />);
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText("Email"), "ada@example.com");
    await user.click(await button());

    await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
    expect(onSignedIn.mock.calls[0]![0]).toMatchObject({ member: { email: "ada@example.com" } });
    expect(await begun(server)[0]!.json()).toEqual({ email: "@example.com" });
    const finished = server.requests.find((r) => r.url.endsWith("/auth/passkey/sign-in"))!;
    expect(await finished.json()).toMatchObject({ credential: { id: "AQID", type: "public-key" } });
  });

  it("goes back to the form without a word when the person closes the browser's window", async () => {
    const device = stubAuthenticator();
    device.get.mockRejectedValueOnce(new DOMException("closed", "NotAllowedError"));
    const server = fakeServer({
      "GET /auth/methods": offered(),
      "POST /auth/passkey/options": { status: 200, body: requestOptions },
    });
    renderWithProviders(<SignInForm onSignedIn={vi.fn()} />);

    const passkey = await button();
    await userEvent.setup().click(passkey);

    await waitFor(() => expect(device.get).toHaveBeenCalled());
    await waitFor(() => expect(passkey).toBeEnabled());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(begun(server)).toHaveLength(1);
  });

  it("says why the browser cannot use one", async () => {
    vi.stubGlobal("PublicKeyCredential", undefined);
    fakeServer({
      "GET /auth/methods": offered(),
      "POST /auth/passkey/options": { status: 200, body: requestOptions },
    });
    renderWithProviders(<SignInForm onSignedIn={vi.fn()} />);

    await userEvent.setup().click(await button());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This browser cannot use passkeys here.",
    );
  });

  it.each([
    [problem(401, "invalid_credentials"), "That passkey was not accepted."],
    [problem(403, "member_deactivated"), "You are deactivated here. Ask an instance admin"],
    [
      problem(403, "sso_required", { provider: "github" }),
      "Your email address signs in through GitHub only. Use its button.",
    ],
    [
      problem(429, "rate_limited", { retry_after: 600 }),
      "Too many sign-in attempts from your network. Try again in 10 minutes.",
    ],
  ])("explains the refusal %#", async (answer, message) => {
    stubAuthenticator();
    fakeServer({
      "GET /auth/methods": offered(),
      "POST /auth/passkey/options": { status: 200, body: requestOptions },
      "POST /auth/passkey/sign-in": answer,
    });
    renderWithProviders(<SignInForm onSignedIn={vi.fn()} />);

    await userEvent.setup().click(await button());

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
  });

  it.each([
    problem(403, "experimental_feature_disabled"),
    problem(403, "passkey_sign_in_disabled"),
    problem(409, "passkeys_unavailable"),
  ])("is no longer offered once the instance stopped taking one %#", async (answer) => {
    let available = true;
    stubAuthenticator();
    fakeServer({
      "GET /auth/methods": () => offered({ passkey_sign_in_available: available }),
      "POST /auth/passkey/options": () => {
        available = false;
        return answer;
      },
    });
    renderWithProviders(<SignInForm onSignedIn={vi.fn()} />);

    const passkey = await button();
    await userEvent.setup().click(passkey);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This instance signs nobody in with a passkey alone. Sign in another way instead.",
    );
    await waitFor(() => expect(passkey).not.toBeInTheDocument());
  });

  it("forgets how it ended once another way in is tried", async () => {
    stubAuthenticator();
    fakeServer({
      "GET /auth/methods": offered({ providers: [] }),
      "POST /auth/passkey/options": { status: 200, body: requestOptions },
      "POST /auth/passkey/sign-in": problem(401, "invalid_credentials"),
      "POST /auth/sign-in": problem(401, "invalid_credentials"),
    });
    renderWithProviders(<SignInForm onSignedIn={vi.fn()} />);
    const user = userEvent.setup();

    await user.click(await button());
    expect(await screen.findByText(/That passkey was not accepted/)).toBeVisible();
    await signIn("ada@example.com", "a password");
    expect(await screen.findByText("The email or the password is not right.")).toBeVisible();
    expect(screen.getAllByRole("alert")).toHaveLength(1);

    await user.click(await button());
    expect(await screen.findByText(/That passkey was not accepted/)).toBeVisible();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  describe("among the suggestions of the email", () => {
    it("signs in the person who chooses one, with no button pressed", async () => {
      const device = stubAuthenticator({ autofill: true });
      const server = fakeServer({
        "GET /auth/methods": offered(),
        "POST /auth/passkey/options": { status: 200, body: requestOptions },
        "POST /auth/passkey/sign-in": { status: 200, body: me },
      });
      const onSignedIn = vi.fn();
      renderWithProviders(<SignInForm onSignedIn={onSignedIn} />);

      expect(await screen.findByLabelText("Email")).toHaveAttribute(
        "autocomplete",
        "username webauthn",
      );
      await waitFor(() => expect(device.suggests()).toBe(true));
      expect(await begun(server)[0]!.json()).toEqual({});
      device.choose();

      await waitFor(() => expect(onSignedIn).toHaveBeenCalledOnce());
      expect(begun(server)).toHaveLength(1);
    });

    it("says why the one chosen was refused, not how the password before it ended", async () => {
      const device = stubAuthenticator({ autofill: true });
      fakeServer({
        "GET /auth/methods": offered({ providers: [] }),
        "POST /auth/sign-in": problem(401, "invalid_credentials"),
        "POST /auth/passkey/options": { status: 200, body: requestOptions },
        "POST /auth/passkey/sign-in": problem(403, "member_deactivated"),
      });
      renderWithProviders(<SignInForm onSignedIn={vi.fn()} />);
      await signIn("ada@example.com", "a password");
      expect(await screen.findByText("The email or the password is not right.")).toBeVisible();

      await waitFor(() => expect(device.suggests()).toBe(true));
      device.choose();

      expect(await screen.findByText(/You are deactivated here/)).toBeVisible();
      expect(screen.getAllByRole("alert")).toHaveLength(1);
    });

    it("gives way to the button, and comes back when its window is closed", async () => {
      const device = stubAuthenticator({ autofill: true });
      const server = fakeServer({
        "GET /auth/methods": offered(),
        "POST /auth/passkey/options": { status: 200, body: requestOptions },
      });
      renderWithProviders(<SignInForm onSignedIn={vi.fn()} />);
      const passkey = await button();
      await waitFor(() => expect(device.suggests()).toBe(true));

      let suggestedMeanwhile: boolean | undefined;
      device.get.mockImplementationOnce(async () => {
        suggestedMeanwhile = device.suggests();
        throw new DOMException("closed", "NotAllowedError");
      });
      await userEvent.setup().click(passkey);

      await waitFor(() => expect(begun(server)).toHaveLength(3));
      expect(suggestedMeanwhile).toBe(false);
      await waitFor(() => expect(device.suggests()).toBe(true));
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("ends once the email is settled", async () => {
      const device = stubAuthenticator({ autofill: true });
      fakeServer({
        "GET /auth/methods": offered(),
        "POST /auth/passkey/options": { status: 200, body: requestOptions },
      });
      const onStep = vi.fn();
      renderWithProviders(<SignInForm onStep={onStep} onSignedIn={vi.fn()} />);
      const user = userEvent.setup();
      await waitFor(() => expect(device.suggests()).toBe(true));

      await user.type(await screen.findByLabelText("Email"), "ada@example.com");
      await user.click(screen.getByRole("button", { name: "Continue" }));
      await screen.findByLabelText("Password");
      expect(onStep).toHaveBeenLastCalledWith("password");
      expect(device.suggests()).toBe(false);

      await user.click(screen.getByRole("button", { name: "Use another email" }));
      expect(onStep).toHaveBeenLastCalledWith("email");
      await waitFor(() => expect(device.suggests()).toBe(true));
    });

    it("is silent while the server gives no options", async () => {
      stubAuthenticator({ autofill: true });
      const server = fakeServer({
        "GET /auth/methods": offered(),
        "POST /auth/passkey/options": problem(503, "busy"),
      });
      renderWithProviders(<SignInForm onSignedIn={vi.fn()} />);

      await button();
      await waitFor(() => expect(begun(server)).toHaveLength(1));
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });
});

describe("a person their provider knows and the instance refuses", () => {
  const github = { slug: "github", display_name: "GitHub", kind: "oauth2", icon: "github" };
  const withGitHub = { status: 200, body: { local_login_enabled: true, providers: [github] } };

  it("is told which address they used, and what to do", async () => {
    fakeServer({ "GET /auth/methods": withGitHub });
    renderWithProviders(
      <SignInForm
        error="email_not_allowed"
        errorEmail="ivan.petrov@mail.example"
        onSignedIn={vi.fn()}
      />,
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Only work addresses can sign in this way");
    expect(alert).toHaveTextContent(
      "You used ivan.petrov@mail.example. Try again and choose your work account, or ask an instance admin to invite you.",
    );
  });

  it("is told what to do when the address did not come along", async () => {
    fakeServer({ "GET /auth/methods": withGitHub });
    renderWithProviders(<SignInForm error="email_not_allowed" onSignedIn={vi.fn()} />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Try again and choose your work account");
    expect(alert).not.toHaveTextContent("You used");
  });

  it.each([
    ["github", "Your GitHub account is not in a group that may sign in here"],
    ["gone", "Your account is not in a group that may sign in here"],
  ])("is told whose groups they are not in, sent back by %s", async (provider, title) => {
    fakeServer({ "GET /auth/methods": withGitHub });
    renderWithProviders(
      <SignInForm error="group_not_allowed" errorProvider={provider} onSignedIn={vi.fn()} />,
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(title);
    expect(alert).toHaveTextContent("Ask an instance admin which group you need to be in");
  });
});

describe("the sign-in page's lead", () => {
  const provider = { slug: "acme", display_name: "Acme SSO", kind: "oidc", icon: "okta" };
  it.each([
    [{ local_login_enabled: true, providers: [] }, "Enter your email and password."],
    [
      { local_login_enabled: true, providers: [provider] },
      "Enter your email, or choose another way.",
    ],
    [{ local_login_enabled: false, providers: [provider] }, "Choose your identity provider."],
    [
      { local_login_enabled: true, passkey_sign_in_available: true, providers: [] },
      "Enter your email and password, or use a passkey.",
    ],
    [
      { local_login_enabled: false, passkey_sign_in_available: true, providers: [provider] },
      "Use a passkey, or choose your identity provider.",
    ],
    [
      { local_login_enabled: false, passkey_sign_in_available: true, providers: [] },
      "Use a passkey you added to your account.",
    ],
  ])("says what the page asks for %#", async (body, lead) => {
    fakeServer({ "GET /auth/methods": { status: 200, body } });
    renderWithProviders(<SignInLead />);

    expect(await screen.findByText(lead)).toBeInTheDocument();
  });

  it("asks for the password once the form does", async () => {
    fakeServer({
      "GET /auth/methods": {
        status: 200,
        body: { local_login_enabled: true, providers: [provider] },
      },
    });
    renderWithProviders(<SignInLead step="password" />);

    expect(await screen.findByText("Enter your password.")).toBeInTheDocument();
  });

  it("says nothing when no way to sign in is enabled", async () => {
    fakeServer({
      "GET /auth/methods": { status: 200, body: { local_login_enabled: false, providers: [] } },
    });
    // The form beside it shares the methods it reads, so once the form says
    // there is no way in, the lead has had those methods too.
    const view = renderWithProviders(
      <>
        <div>
          <SignInLead />
        </div>
        <SignInForm onSignedIn={vi.fn()} />
      </>,
    );

    expect(
      await screen.findByText("No way to sign in is enabled on this instance. Ask its operator."),
    ).toBeInTheDocument();
    expect(view.container.firstElementChild).toBeEmptyDOMElement();
  });
});
