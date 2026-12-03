import type { Member } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { fakeServer, problem } from "@/test/fake-server";
import { renderWithProviders } from "@/test/render";

import { PageHeader } from "./ui/page-header";
import { type MemberActionsProps, useMemberActions } from "./member-actions";

/** The actions as the member's page has them: in its header's menu, with their dialogs. */
function MemberActions(props: MemberActionsProps) {
  const { items, dialogs } = useMemberActions(props);
  return (
    <>
      <PageHeader title="Grace Hopper" more={items} />
      {dialogs}
    </>
  );
}

/** Opens the header's "More actions" menu. */
async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "More actions" }));
  return screen.findByRole("menu");
}

/** Chooses an action from the header's menu. */
async function choose(user: ReturnType<typeof userEvent.setup>, name: string) {
  const menu = await openMenu(user);
  await user.click(within(menu).getByRole("menuitem", { name }));
}

function member(overrides: Partial<Member> = {}): Member {
  return {
    id: "m1",
    email: "grace@flagnetic.test",
    display_name: "Grace Hopper",
    status: "active",
    instance_admin: false,
    provider: null,
    created_at: "2026-10-01T10:00:00Z",
    last_sign_in_at: null,
    project_count: 0,
    ...overrides,
  };
}

describe("what an instance admin does to a member", () => {
  it("explains that only the auth provider takes away an instance admin its group mapping made", async () => {
    fakeServer({ "PATCH /members/m1": problem(409, "sso_sourced") });
    renderWithProviders(<MemberActions member={member({ instance_admin: true })} self={false} />);
    const user = userEvent.setup();

    await choose(user, "Revoke instance admin");
    const dialog = await screen.findByRole("dialog", {
      name: "Revoke instance admin from Grace Hopper",
    });
    await user.click(within(dialog).getByRole("button", { name: "Revoke instance admin" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "An auth provider's group mapping made this, so only the provider takes it away.",
    );
  });

  it("explains the last instance admin's refusal in the dialog that asked for it", async () => {
    fakeServer({ "PATCH /members/m1": problem(409, "last_instance_admin") });
    renderWithProviders(<MemberActions member={member({ instance_admin: true })} self />);
    const user = userEvent.setup();

    await choose(user, "Revoke instance admin");
    const dialog = await screen.findByRole("dialog", {
      name: "Revoke instance admin from Grace Hopper",
    });
    await user.click(within(dialog).getByRole("button", { name: "Revoke instance admin" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "This is the instance's last active instance admin. Make another member instance admin first.",
    );
  });

  it("reads the projects and each project's access again when an admin demotes themselves", async () => {
    fakeServer({
      "PATCH /members/m1": { status: 200, body: member({ instance_admin: false }) },
    });
    const { queryClient } = renderWithProviders(
      <MemberActions member={member({ instance_admin: true })} self />,
    );
    queryClient.setQueryData(["projects"], []);
    queryClient.setQueryData(["projects", "checkout", "me"], { grants: [], permissions: [] });
    const user = userEvent.setup();

    await choose(user, "Revoke instance admin");
    const dialog = await screen.findByRole("dialog", {
      name: "Revoke instance admin from Grace Hopper",
    });
    await user.click(within(dialog).getByRole("button", { name: "Revoke instance admin" }));

    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(queryClient.getQueryState(["projects"])?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(["projects", "checkout", "me"])?.isInvalidated).toBe(true);
  });

  it("makes a member instance admin with the one field it changes", async () => {
    const server = fakeServer({
      "PATCH /members/m1": { status: 200, body: member({ instance_admin: true }) },
    });
    renderWithProviders(<MemberActions member={member()} self={false} />);
    const user = userEvent.setup();

    await choose(user, "Make instance admin");
    const dialog = await screen.findByRole("dialog", {
      name: "Make Grace Hopper an instance admin",
    });
    await user.click(within(dialog).getByRole("button", { name: "Make instance admin" }));

    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(await server.requests[0]!.json()).toEqual({ instance_admin: true });
  });

  it("shows a new invitation link once, and nowhere after it is closed", async () => {
    const url = "http://console.test/invitations/fresh-secret";
    fakeServer({
      "POST /members/m1/invitation": {
        status: 201,
        body: {
          member: member({ status: "invited" }),
          invitation: { url, expires_at: "2026-10-28T10:00:00Z" },
        },
      },
    });
    const { queryClient } = renderWithProviders(
      <MemberActions member={member({ status: "invited" })} self={false} />,
    );
    const user = userEvent.setup();

    await choose(user, "Issue a new invitation link");
    const confirm = await screen.findByRole("dialog", {
      name: "Issue a new invitation link for Grace Hopper",
    });
    await user.click(within(confirm).getByRole("button", { name: "Issue link" }));

    const reveal = await screen.findByRole("dialog", {
      name: "A new invitation link for Grace Hopper",
    });
    expect(reveal).toHaveTextContent(url);
    expect(reveal).toHaveTextContent("Every earlier link for Grace Hopper no longer works.");
    await user.click(within(reveal).getByLabelText("I have stored it somewhere safe"));
    await user.click(within(reveal).getByRole("button", { name: "Close" }));

    await waitFor(() => expect(reveal).not.toBeInTheDocument());
    expect(document.body).not.toHaveTextContent(url);
    // Nor in the mutation cache, which would otherwise keep the answer.
    await waitFor(() =>
      expect(
        JSON.stringify(
          queryClient
            .getMutationCache()
            .getAll()
            .map((m) => m.state),
        ),
      ).not.toContain(url),
    );
  });

  it("shows a password reset link once, never mailed, and nowhere after it is closed", async () => {
    const url = "http://console.test/password-reset/fresh-secret";
    const server = fakeServer({
      "POST /members/m1/password-reset": {
        status: 201,
        body: { url, expires_at: "2026-10-28T10:00:00Z" },
      },
    });
    const { queryClient } = renderWithProviders(<MemberActions member={member()} self={false} />);
    const user = userEvent.setup();

    await choose(user, "Issue a password reset link");
    const confirm = await screen.findByRole("dialog", {
      name: "Issue a password reset link for Grace Hopper",
    });
    expect(confirm).toHaveTextContent("Whoever opens the link chooses a new password");
    await user.click(within(confirm).getByRole("button", { name: "Issue link" }));

    const reveal = await screen.findByRole("dialog", {
      name: "A password reset link for Grace Hopper",
    });
    expect(reveal).toHaveTextContent(url);
    expect(reveal).toHaveTextContent("The instance does not mail this link");
    expect(server.requests).toHaveLength(1);
    await user.click(within(reveal).getByLabelText("I have stored it somewhere safe"));
    await user.click(within(reveal).getByRole("button", { name: "Close" }));

    await waitFor(() => expect(reveal).not.toBeInTheDocument());
    expect(document.body).not.toHaveTextContent(url);
    await waitFor(() =>
      expect(
        JSON.stringify(
          queryClient
            .getMutationCache()
            .getAll()
            .map((m) => m.state),
        ),
      ).not.toContain(url),
    );
  });

  it("explains why a password reset link is refused, in the dialog that asked for it", async () => {
    const refusals: [string, string][] = [
      [
        "member_not_active",
        "The member has not joined yet, so they have no password to reset. Issue a new invitation link instead.",
      ],
      ["member_deactivated", "The member is deactivated. Reactivate them first."],
    ];
    for (const [code, sentence] of refusals) {
      fakeServer({ "POST /members/m1/password-reset": problem(409, code) });
      const view = renderWithProviders(<MemberActions member={member()} self={false} />);
      const user = userEvent.setup();

      await choose(user, "Issue a password reset link");
      const dialog = await screen.findByRole("dialog", {
        name: "Issue a password reset link for Grace Hopper",
      });
      await user.click(within(dialog).getByRole("button", { name: "Issue link" }));

      expect(await within(dialog).findByRole("alert")).toHaveTextContent(sentence);
      view.unmount();
    }
  });

  it("shows the link a reactivation issues to a member who never set a password", async () => {
    const url = "http://console.test/invitations/again";
    fakeServer({
      "POST /members/m1/reactivate": {
        status: 200,
        body: {
          member: member({ status: "invited" }),
          invitation: { url, expires_at: "2026-10-28T10:00:00Z" },
        },
      },
    });
    renderWithProviders(<MemberActions member={member({ status: "deactivated" })} self={false} />);
    const user = userEvent.setup();

    const menu = await openMenu(user);
    expect(within(menu).queryByRole("menuitem", { name: "Deactivate" })).not.toBeInTheDocument();
    await user.click(within(menu).getByRole("menuitem", { name: "Reactivate" }));
    const confirm = await screen.findByRole("dialog", { name: "Reactivate Grace Hopper" });
    await user.click(within(confirm).getByRole("button", { name: "Reactivate" }));

    const reveal = await screen.findByRole("dialog", { name: "Grace Hopper is invited again" });
    expect(reveal).toHaveTextContent(url);
  });

  it("edits only what changed, and says a taken email under the email", async () => {
    const server = fakeServer({ "PATCH /members/m1": problem(409, "already_exists") });
    renderWithProviders(<MemberActions member={member()} self={false} />);
    const user = userEvent.setup();

    await choose(user, "Edit");
    const dialog = await screen.findByRole("dialog", { name: "Edit Grace Hopper" });
    const email = within(dialog).getByLabelText("Email");
    await user.clear(email);
    await user.type(email, "ada@flagnetic.test");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    expect(
      await within(dialog).findByText("Another member already has this email address."),
    ).toBeInTheDocument();
    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(await server.requests[0]!.json()).toEqual({ email: "ada@flagnetic.test" });
  });

  it("closes an edit that changes nothing without asking the server", async () => {
    const server = fakeServer({});
    renderWithProviders(<MemberActions member={member()} self={false} />);
    const user = userEvent.setup();

    await choose(user, "Edit");
    const dialog = await screen.findByRole("dialog", { name: "Edit Grace Hopper" });
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(server.requests).toHaveLength(0);
  });

  describe("a member the directory provisions", () => {
    it("disables the actions the directory owns and gives the reason", async () => {
      renderWithProviders(<MemberActions member={member({ provider: "acme" })} self={false} />);
      const menu = await openMenu(userEvent.setup());

      for (const name of ["Edit", "Deactivate"]) {
        const item = within(menu).getByRole("menuitem", { name });
        expect(item).toHaveAttribute("aria-disabled", "true");
        expect(item).toHaveAttribute(
          "title",
          expect.stringMatching(
            /provisioned by acme.*decides their email, name and whether they are active/i,
          ),
        );
      }
      // What the directory does not own stays available.
      for (const name of ["Make instance admin", "Issue a password reset link"]) {
        expect(within(menu).getByRole("menuitem", { name })).not.toHaveAttribute("aria-disabled");
      }
    });

    it("disables reactivating a deactivated one", async () => {
      renderWithProviders(
        <MemberActions member={member({ provider: "acme", status: "deactivated" })} self={false} />,
      );
      const menu = await openMenu(userEvent.setup());

      for (const name of ["Reactivate", "Edit"]) {
        expect(within(menu).getByRole("menuitem", { name })).toHaveAttribute(
          "aria-disabled",
          "true",
        );
      }
    });

    it("leaves every action of a member nobody provisioned enabled", async () => {
      renderWithProviders(<MemberActions member={member()} self={false} />);
      const menu = await openMenu(userEvent.setup());

      for (const name of ["Edit", "Deactivate"]) {
        expect(within(menu).getByRole("menuitem", { name })).not.toHaveAttribute("aria-disabled");
      }
    });
  });
});
