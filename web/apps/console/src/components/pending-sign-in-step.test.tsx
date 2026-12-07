import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { type FakeAnswer, fakeServer, problem } from "@/test/fake-server";
import { creationOptions, requestOptions, stubAuthenticator } from "@/test/passkeys";
import { activateForTests, renderWithProviders } from "@/test/render";

import { PendingSignInStep, type PendingSignInStepProps } from "./pending-sign-in-step";

const me = { member: { id: "m1", email: "ada@example.com" } };
const chrome =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

function methods(passkeySignIn: boolean): FakeAnswer {
  return {
    status: 200,
    body: {
      local_login_enabled: true,
      providers: [],
      passkey_sign_in_available: passkeySignIn,
      password_reset_available: false,
    },
  };
}

function open(props: Partial<PendingSignInStepProps> = {}) {
  const onSignedIn = vi.fn();
  const onStartOver = vi.fn();
  const rendered = renderWithProviders(
    <PendingSignInStep
      owed="second_factor"
      source="sign_in"
      onSignedIn={onSignedIn}
      onStartOver={onStartOver}
      {...props}
    />,
  );
  return { onSignedIn, onStartOver, ...rendered };
}

const press = (name: string) => userEvent.click(screen.getByRole("button", { name }));

describe("confirming a password with a passkey", () => {
  it("signs the member in with the passkey their device gives", async () => {
    const server = fakeServer({
      "POST /auth/sign-in/second-factor/options": { status: 200, body: requestOptions },
      "POST /auth/sign-in/second-factor": { status: 200, body: me },
    });
    stubAuthenticator();
    const { onSignedIn } = open();

    expect(screen.getByRole("heading", { name: "Confirm with your passkey" })).toBeVisible();
    const confirm = screen.getByRole("button", { name: "Confirm with your passkey" });
    expect(confirm).toHaveFocus();
    expect(confirm).toHaveAccessibleDescription(/Your password is right/);
    await press("Confirm with your passkey");

    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith(me));
    expect(await server.requests.at(-1)!.json()).toMatchObject({ credential: { id: "AQID" } });
  });

  it("says so when the window was closed, and tries again", async () => {
    fakeServer({
      "POST /auth/sign-in/second-factor/options": { status: 200, body: requestOptions },
      "POST /auth/sign-in/second-factor": { status: 200, body: me },
    });
    const device = stubAuthenticator();
    device.get.mockRejectedValueOnce(new DOMException("closed", "NotAllowedError"));
    const { onSignedIn, onStartOver } = open();

    await press("Confirm with your passkey");
    expect(await screen.findByRole("alert")).toHaveTextContent("The passkey was not confirmed.");
    expect(onStartOver).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Try again" })).toHaveFocus();

    await press("Try again");
    await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    [problem(401, "invalid_credentials"), /That passkey was not accepted/],
    [problem(429, "rate_limited", { retry_after: 60 }), /Too many sign-in attempts/],
    [problem(409, "passkeys_unavailable"), /Passkeys are unavailable on this instance/],
  ])("stays on the step when the server refuses the passkey (%#)", async (refusal, words) => {
    fakeServer({
      "POST /auth/sign-in/second-factor/options": { status: 200, body: requestOptions },
      "POST /auth/sign-in/second-factor": refusal,
    });
    stubAuthenticator();
    const { onStartOver } = open();

    await press("Confirm with your passkey");

    expect(await screen.findByRole("alert")).toHaveTextContent(words);
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
    expect(onStartOver).not.toHaveBeenCalled();
  });

  it.each([
    [problem(401, "sign_in_expired"), { error: "sign_in_expired" }],
    [
      problem(403, "experimental_feature_disabled", { feature: "passkeys" }),
      { error: "sign_in_expired" },
    ],
    [problem(403, "local_login_disabled"), { error: "local_login_disabled" }],
    [
      problem(403, "sso_required", { provider: "acme" }),
      { error: "sso_required", provider: "acme" },
    ],
  ])("starts over, saying why, once it cannot be finished (%#)", async (refusal, why) => {
    fakeServer({ "POST /auth/sign-in/second-factor/options": refusal });
    const device = stubAuthenticator();
    const { onStartOver } = open();

    await press("Confirm with your passkey");

    await waitFor(() => expect(onStartOver).toHaveBeenCalledExactlyOnceWith(why));
    expect(device.get).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("starts over without a reason when the member chooses another way", async () => {
    fakeServer({});
    const { onStartOver } = open();

    await press("Use another way to sign in");

    expect(onStartOver).toHaveBeenCalledExactlyOnceWith();
  });

  it("closes the browser's window when the member leaves while it waits", async () => {
    fakeServer({
      "POST /auth/sign-in/second-factor/options": { status: 200, body: requestOptions },
    });
    const device = stubAuthenticator();
    let signal: AbortSignal | undefined;
    device.get.mockImplementationOnce((options) => {
      signal = options?.signal ?? undefined;
      return new Promise(() => {});
    });
    const { unmount } = open();
    await press("Confirm with your passkey");
    await waitFor(() => expect(signal).toBeDefined());

    unmount();

    expect(signal?.aborted).toBe(true);
  });

  it("leaves alone a member who left before the server answered", async () => {
    let answer: ((refusal: FakeAnswer) => void) | undefined;
    fakeServer({
      "POST /auth/sign-in/second-factor/options": () =>
        new Promise<FakeAnswer>((resolve) => (answer = resolve)),
    });
    const { unmount, onStartOver, queryClient } = open();
    await press("Confirm with your passkey");
    await waitFor(() => expect(answer).toBeDefined());
    unmount();

    answer?.(problem(401, "sign_in_expired"));

    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(onStartOver).not.toHaveBeenCalled();
  });

  it("reads in Russian", async () => {
    await activateForTests("ru");
    fakeServer({});
    open();

    expect(
      screen.getByRole("heading", { name: "Подтвердите вход с помощью passkey" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Подтвердить с помощью passkey" })).toBeVisible();
  });

  it.each([
    ["reset", /Your new password is set\. .* to sign in/],
    ["invitation", /Your password is set\. .* to finish joining/],
  ] as const)("says what the password did after a %s", (source, lead) => {
    fakeServer({});
    open({ source });

    expect(screen.getByText(lead)).toBeVisible();
    expect(screen.getByText(/Lost your passkey\?/)).toBeVisible();
  });
});

describe("registering the passkey a sign-in requires", () => {
  it("adds one named after the device, and signs the member in", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(chrome);
    const server = fakeServer({
      "GET /auth/methods": methods(true),
      "POST /auth/sign-in/enrol/options": { status: 200, body: creationOptions },
      "POST /auth/sign-in/enrol": { status: 200, body: me },
    });
    stubAuthenticator();
    const { onSignedIn } = open({ owed: "enrol" });

    expect(screen.getByRole("heading", { name: "Add a passkey to continue" })).toBeVisible();
    expect(screen.getByText(/This instance also requires a passkey/)).toBeVisible();
    expect(screen.queryByText(/Lost your passkey\?/)).not.toBeInTheDocument();
    await press("Add a passkey");

    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith(me));
    expect(await server.requests.at(-1)!.json()).toMatchObject({
      credential: { id: "AQID" },
      name: "Passkey on macOS",
    });
  });

  it("promises a sign-in with the passkey alone only where the instance takes one", async () => {
    fakeServer({ "GET /auth/methods": methods(true) });
    const { unmount } = open({ owed: "enrol" });
    expect(await screen.findByText(/or sign in with it alone/)).toBeVisible();
    unmount();

    const server = fakeServer({ "GET /auth/methods": methods(false) });
    open({ owed: "enrol" });
    await waitFor(() => expect(server.requests).toHaveLength(1));
    expect(screen.getByText("From now on you confirm your password with it.")).toBeVisible();
    expect(screen.queryByText(/or sign in with it alone/)).not.toBeInTheDocument();
  });

  it("says that none was added when the window was closed, and tries again", async () => {
    fakeServer({
      "GET /auth/methods": methods(true),
      "POST /auth/sign-in/enrol/options": { status: 200, body: creationOptions },
      "POST /auth/sign-in/enrol": { status: 200, body: me },
    });
    const device = stubAuthenticator();
    device.create.mockRejectedValueOnce(new DOMException("closed", "NotAllowedError"));
    const { onSignedIn } = open({ owed: "enrol" });

    await press("Add a passkey");
    expect(await screen.findByRole("alert")).toHaveTextContent("No passkey was added.");
    await press("Try again");
    await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
  });

  it("starts over once it cannot be finished", async () => {
    fakeServer({
      "GET /auth/methods": methods(true),
      "POST /auth/sign-in/enrol/options": { status: 200, body: creationOptions },
      "POST /auth/sign-in/enrol": problem(401, "sign_in_expired"),
    });
    stubAuthenticator();
    const { onStartOver } = open({ owed: "enrol" });

    await press("Add a passkey");

    await waitFor(() => expect(onStartOver).toHaveBeenCalledWith({ error: "sign_in_expired" }));
  });

  it("reads in Russian", async () => {
    await activateForTests("ru");
    fakeServer({ "GET /auth/methods": methods(true) });
    open({ owed: "enrol", source: "invitation" });

    expect(
      screen.getByRole("heading", { name: "Чтобы продолжить, добавьте passkey" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Добавить passkey" })).toBeVisible();
  });
});
