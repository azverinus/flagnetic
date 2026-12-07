import type { MemberAuthMethods, Passkey } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fakeServer, problem, reply } from "@/test/fake-server";
import { creationOptions, passkey, requestOptions, stubAuthenticator } from "@/test/passkeys";
import { renderWithProviders, signedInClient } from "@/test/render";

import { MyPasskeys, type MyPasskeysProps } from "./my-passkeys";

const macbook = passkey("p1", "MacBook Pro", { last_used_at: "2026-11-01T09:00:00Z" });
const yubikey = passkey("p2", "YubiKey", { device_bound: true, backed_up: false });

const rows = () =>
  within(screen.getByRole("list", { name: "Your passkeys" })).getAllByRole("listitem");

async function open(props: MyPasskeysProps = {}) {
  const user = userEvent.setup();
  renderWithProviders(<MyPasskeys {...props} />, signedInClient());
  return user;
}

/** Chooses an action in a passkey's menu. */
async function choose(user: ReturnType<typeof userEvent.setup>, name: string, action: string) {
  await user.click(await screen.findByRole("button", { name: `Actions for ${name}` }));
  await user.click(await screen.findByRole("menuitem", { name: `${action} ${name}` }));
}

afterEach(() => vi.unstubAllGlobals());

describe("the member's passkeys", () => {
  it("are rows that say where each is kept, when it was added and when it was last used", async () => {
    fakeServer({
      "GET /me/passkeys": reply({
        items: [macbook, yubikey, passkey("p3", "Pixel", { backed_up: false })],
      }),
    });
    await open();

    await screen.findByText("MacBook Pro");
    const [first, second, third] = rows();
    expect(first).toHaveTextContent("Synced between devices");
    expect(first).toHaveTextContent(/Added Oct 12, 2026/);
    expect(first).toHaveTextContent(/Last used Nov 1, 2026/);
    expect(second).toHaveTextContent("On one device only");
    expect(second).toHaveTextContent("Never used");
    expect(third).toHaveTextContent("Not synced yet");
  });

  it("says when there is none, and when the instance has no passkeys, offering no way to add one then", async () => {
    fakeServer({ "GET /me/passkeys": reply({ items: [] }) });
    const none = renderWithProviders(<MyPasskeys />, signedInClient());
    expect(await screen.findByText(/You have no passkey yet/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add a passkey" })).toBeInTheDocument();
    none.unmount();

    fakeServer({ "GET /me/passkeys": problem(409, "passkeys_unavailable") });
    await open();
    expect(await screen.findByText(/Passkeys are unavailable on this instance/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Add a passkey" })).not.toBeInTheDocument();
  });

  it("are absent while passkeys are switched off, without asking for them", () => {
    fakeServer({});
    const client = signedInClient("ada", { experimental_features: [] });
    const { container } = renderWithProviders(<MyPasskeys />, client);
    expect(container).toBeEmptyDOMElement();
  });

  it("go once the server says they were switched off since the member was last read", async () => {
    fakeServer({ "GET /me/passkeys": problem(403, "experimental_feature_disabled") });
    const { container } = renderWithProviders(<MyPasskeys />, signedInClient());
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("gains one under the name the member gives it", async () => {
    const { create } = stubAuthenticator();
    let items: Passkey[] = [];
    const server = fakeServer({
      "GET /me/passkeys": () => reply({ items }),
      "POST /me/passkeys/options": reply(creationOptions),
      "POST /me/passkeys": () => {
        items = [macbook];
        return reply(macbook, 201);
      },
    });
    const user = await open();

    await user.click(await screen.findByRole("button", { name: "Add a passkey" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a passkey" });
    const name = within(dialog).getByLabelText("Name");
    expect((name as HTMLInputElement).value).toMatch(/^Passkey/);
    expect(create).not.toHaveBeenCalled();
    await user.clear(name);
    await user.type(name, "  MacBook Pro ");
    await user.click(within(dialog).getByRole("button", { name: "Continue" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(rows()).toHaveLength(1);
    const sent = server.requests.find(
      (request) => request.method === "POST" && request.url.endsWith("/me/passkeys"),
    );
    expect(await sent!.json()).toMatchObject({ name: "MacBook Pro", credential: { id: "AQID" } });
  });

  it("asks for a name the server would take before the device creates anything", async () => {
    const { create } = stubAuthenticator();
    fakeServer({
      "GET /me/passkeys": reply({ items: [] }),
      "POST /me/passkeys/options": reply(creationOptions),
    });
    const user = await open();

    await user.click(await screen.findByRole("button", { name: "Add a passkey" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a passkey" });
    const name = within(dialog).getByLabelText("Name");
    await user.clear(name);
    await user.click(within(dialog).getByRole("button", { name: "Continue" }));
    expect(await within(dialog).findByText("Enter a name.")).toBeInTheDocument();
    await user.click(name);
    await user.paste("x".repeat(65));
    expect(await within(dialog).findByText("At most 64 characters.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Continue" }));
    expect(create).not.toHaveBeenCalled();
  });

  it("confirms who a member is before asking for the name, when their sign-in is not recent", async () => {
    stubAuthenticator();
    let fresh = false;
    fakeServer({
      "GET /me/passkeys": reply({ items: [macbook] }),
      "GET /me/identities": reply<MemberAuthMethods>({ password: { set: true }, identities: [] }),
      "GET /auth/methods": reply({
        local_login_enabled: true,
        password_reset_available: false,
        providers: [],
      }),
      "POST /me/passkeys/options": () =>
        fresh ? reply(creationOptions) : problem(403, "reauthentication_required"),
      "POST /me/reauthenticate/options": reply(requestOptions),
      "POST /me/reauthenticate": () => {
        fresh = true;
        return { status: 204 };
      },
    });
    const user = await open();

    await user.click(await screen.findByRole("button", { name: "Add a passkey" }));
    const confirming = await screen.findByRole("dialog", { name: "Confirm it is you" });
    expect(screen.queryByRole("dialog", { name: "Add a passkey" })).not.toBeInTheDocument();
    await user.click(within(confirming).getByRole("button", { name: "Confirm with a passkey" }));

    expect(await screen.findByRole("dialog", { name: "Add a passkey" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Confirm it is you" })).not.toBeInTheDocument();
  });

  it("explains on the card that the member holds as many as they may, until they remove one", async () => {
    let items = [macbook, yubikey];
    fakeServer({
      "GET /me/passkeys": () => reply({ items }),
      "POST /me/passkeys/options": problem(409, "passkey_limit"),
      "DELETE /me/passkeys/p2": () => {
        items = [macbook];
        return { status: 204 };
      },
    });
    const user = await open();

    await user.click(await screen.findByRole("button", { name: "Add a passkey" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("as many passkeys as a member may");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await choose(user, "YubiKey", "Remove");
    await user.click(await screen.findByRole("button", { name: "Remove passkey" }));
    await waitFor(() => expect(rows()).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("explains a device that holds one already, keeping the name typed", async () => {
    const { create } = stubAuthenticator();
    create.mockRejectedValueOnce(new DOMException("no", "InvalidStateError"));
    fakeServer({
      "GET /me/passkeys": reply({ items: [macbook] }),
      "POST /me/passkeys/options": reply(creationOptions),
    });
    const user = await open();

    await user.click(await screen.findByRole("button", { name: "Add a passkey" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a passkey" });
    await user.type(within(dialog).getByLabelText("Name"), "!");
    await user.click(within(dialog).getByRole("button", { name: "Continue" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "This device holds a passkey of yours already",
    );
    expect((within(dialog).getByLabelText("Name") as HTMLInputElement).value).toMatch(/!$/);
  });

  it("are renamed from the row's menu", async () => {
    let items = [macbook];
    const server = fakeServer({
      "GET /me/passkeys": () => reply({ items }),
      "PATCH /me/passkeys/p1": () => {
        items = [{ ...macbook, name: "Work laptop" }];
        return reply(items[0]!);
      },
    });
    const user = await open();

    await choose(user, "MacBook Pro", "Rename");
    const dialog = await screen.findByRole("dialog", { name: "Rename passkey" });
    const name = within(dialog).getByLabelText("Name");
    expect(name).toHaveValue("MacBook Pro");
    await user.clear(name);
    await user.type(name, "Work laptop{Enter}");

    expect(await screen.findByText("Work laptop")).toBeInTheDocument();
    const patch = server.requests.find((request) => request.method === "PATCH");
    expect(await patch!.json()).toEqual({ name: "Work laptop" });
  });

  it("are removed after saying what it means", async () => {
    let items = [macbook, yubikey];
    fakeServer({
      "GET /me/passkeys": () => reply({ items }),
      "DELETE /me/passkeys/p2": () => {
        items = [macbook];
        return { status: 204 };
      },
    });
    const user = await open();

    await choose(user, "YubiKey", "Remove");
    const dialog = await screen.findByRole("dialog", { name: "Remove “YubiKey”" });
    expect(dialog).toHaveTextContent("You can no longer sign in with it");
    await user.click(within(dialog).getByRole("button", { name: "Remove passkey" }));

    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keep the last way in, saying what to do first", async () => {
    fakeServer({
      "GET /me/passkeys": reply({ items: [macbook] }),
      "DELETE /me/passkeys/p1": problem(409, "last_auth_method"),
    });
    const user = await open();

    await choose(user, "MacBook Pro", "Remove");
    const dialog = await screen.findByRole("dialog", { name: "Remove “MacBook Pro”" });
    await user.click(within(dialog).getByRole("button", { name: "Remove passkey" }));

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Not removed: it is your last way in");
    expect(alert).toHaveTextContent("Add another passkey or link a provider first");
    expect(within(dialog).getByRole("button", { name: "Remove passkey" })).toBeDisabled();
  });

  it("pick up what a provider's confirmation interrupted, removing nothing unasked", async () => {
    const server = fakeServer({ "GET /me/passkeys": reply({ items: [macbook, yubikey] }) });
    const removal = renderWithProviders(
      <MyPasskeys resume={{ remove_passkey: "p2" }} />,
      signedInClient(),
    );
    expect(await screen.findByRole("dialog", { name: "Remove “YubiKey”" })).toBeInTheDocument();
    expect(server.requests.some((request) => request.method === "DELETE")).toBe(false);
    removal.unmount();

    await open({ resume: { add_passkey: true } });
    expect(await screen.findByRole("dialog", { name: "Add a passkey" })).toBeInTheDocument();
  });
});
