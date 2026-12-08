import type { AuthProvider, GroupMapping } from "@flagnetic/api";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { meQuery } from "@/lib/queries";
import { oidcDraft, oidcProvider, presetReady } from "@/test/auth-providers";
import { problem } from "@/test/fake-server";
import { openProviderPage, step, stepHeading } from "@/test/provider-page";

const at = "/instance/auth-providers/acme/group-mappings" as const;

const saved: GroupMapping[] = [
  { group: "engineering", project: "checkout", role: "developer" },
  { group: "admins", instance_admin: true },
];

async function openAccess(
  provider: AuthProvider = oidcProvider(),
  { mappings = saved, ...options }: Parameters<typeof openProviderPage>[1] = {},
) {
  const page = await openProviderPage(provider, { mappings, ...options });
  await page.user.click(stepHeading("Access"));
  const access = within(step(/^Access/));
  await access.findByRole("button", { name: "Add a role for every member" });
  const choose = async (row: HTMLElement, field: string, option: string) => {
    await page.user.click(within(row).getByRole("combobox", { name: field }));
    await page.user.click(await screen.findByRole("option", { name: option }));
  };
  return {
    ...page,
    access,
    choose,
    row: (n: number) => access.getByRole("listitem", { name: `Row ${n}` }),
    save: () => access.getByRole("button", { name: /^Save/ }),
  };
}

const done = { granted: 0, revoked: 0, kept_instance_admin: 0 };

describe("what people may do once the provider let them in", () => {
  it("lists who gets which role in which project, and instance admin for no project", async () => {
    const { row } = await openAccess();

    const first = within(row(1));
    expect(first.getByLabelText("Group")).toHaveValue("engineering");
    expect(first.getByRole("combobox", { name: "Role" })).toHaveTextContent("Developer");
    expect(first.getByRole("combobox", { name: "Project" })).toHaveTextContent("Checkout");
    const second = within(row(2));
    expect(second.getByLabelText("Group")).toHaveValue("admins");
    expect(second.getByRole("combobox", { name: "Role" })).toHaveTextContent("Instance admin");
    expect(second.queryByRole("combobox", { name: "Project" })).toBeNull();
    expect(second.getByText("The whole instance")).toBeVisible();
  });

  it("gives every member a role, but never instance admin", async () => {
    let sent: unknown;
    const { access, choose, row, save, user } = await openAccess(undefined, {
      mappings: [],
      routes: {
        [`PUT ${at}`]: async (request: Request) => {
          sent = await request.json();
          return { status: 200, body: done };
        },
      },
    });

    expect(access.getByText(/Nobody gets a role through Acme yet/)).toBeVisible();
    await user.click(access.getByRole("button", { name: "Add a role for every member" }));
    expect(within(row(1)).getByText("Every member")).toBeVisible();
    expect(within(row(1)).queryByLabelText("Group")).toBeNull();

    await user.click(within(row(1)).getByRole("combobox", { name: "Role" }));
    expect(await screen.findByRole("option", { name: "Viewer" })).toBeVisible();
    expect(screen.queryByRole("option", { name: "Instance admin" })).toBeNull();
    await user.click(screen.getByRole("option", { name: "Viewer" }));
    await choose(row(1), "Project", "Checkout");
    await user.click(save());

    await waitFor(() =>
      expect(sent).toEqual({
        items: [{ all_members: true, project: "checkout", role: "viewer" }],
      }),
    );
  });

  it("makes a group instance admin, which takes no project", async () => {
    let sent: unknown;
    const { choose, row, save, user } = await openAccess(undefined, {
      mappings: [saved[0]!],
      routes: {
        [`PUT ${at}`]: async (request: Request) => {
          sent = await request.json();
          return { status: 200, body: { granted: 3, revoked: 1, kept_instance_admin: 1 } };
        },
      },
    });

    await choose(row(1), "Role", "Instance admin");
    expect(within(row(1)).queryByRole("combobox", { name: "Project" })).toBeNull();
    await user.click(save());

    expect(
      await screen.findByText(
        "Granted 3, removed 1. 1 member stays instance admin, being the last active one.",
      ),
    ).toBeVisible();
    expect(sent).toEqual({ items: [{ group: "engineering", instance_admin: true }] });
    // Saved: there is nothing left to save.
    expect(save()).toBeDisabled();
  });

  it("calls GitHub's groups what they are, and offers none where the provider sends none", async () => {
    const { access, unmount } = await openAccess(presetReady("github"), { mappings: [] });
    expect(access.getByRole("button", { name: "Add an organization or team" })).toBeVisible();
    unmount();

    const google = await openAccess(presetReady("google"), { mappings: [] });
    expect(
      google.access.queryByRole("button", { name: /Add a(n organization| group)/ }),
    ).toBeNull();
    expect(google.access.getByText(/Google sends no groups/)).toBeVisible();
  });

  it("offers a group of Google once the directory pushed some", async () => {
    const { access } = await openAccess(presetReady("google"), {
      mappings: [],
      routes: {
        "GET /instance/auth-providers/google/scim-groups": {
          status: 200,
          body: {
            items: [{ id: "g1", display_name: "platform", external_id: "dir-7", member_count: 3 }],
          },
        },
      },
    });

    expect(await access.findByRole("button", { name: "Add a group" })).toBeVisible();
    const pushed = await access.findByRole("row", { name: /platform/ });
    expect(pushed).toHaveTextContent("dir-7");
  });

  it("offers nothing to save until something changes", async () => {
    const { row, save, user } = await openAccess();

    expect(save()).toBeDisabled();
    await user.type(within(row(1)).getByLabelText("Group"), "-leads");
    expect(save()).toBeEnabled();
  });

  it("asks for what a row lacks before sending anything", async () => {
    const { access, row, save, server, user } = await openAccess();

    await user.click(access.getByRole("button", { name: "Add a group" }));
    await user.click(save());

    const added = within(row(3));
    expect(added.getByLabelText("Group")).toBeInvalid();
    expect(added.getByText("Choose a project.")).toBeVisible();
    expect(added.getByText("Choose a role.")).toBeVisible();
    expect(server.requests.some((request) => request.method === "PUT")).toBe(false);
  });

  it("goes on from a draft's step with nothing to save, which is optional", async () => {
    const { save, server, user } = await openAccess(oidcDraft(), { mappings: [] });

    expect(save()).toHaveTextContent("Save and continue");
    await user.click(save());

    expect(stepHeading("Test and enable")).toHaveAttribute("aria-expanded", "true");
    expect(server.requests.some((request) => request.method === "PUT")).toBe(false);
  });

  it("names the version the rows were read at, and takes the new one from the answer", async () => {
    const sent: (string | null)[] = [];
    const { row, save, user } = await openAccess(undefined, {
      routes: {
        [`PUT ${at}`]: (request: Request) => {
          sent.push(request.headers.get("If-Match"));
          return { status: 200, body: done, headers: { ETag: '"2"' } };
        },
      },
    });

    await user.type(within(row(1)).getByLabelText("Group"), "-leads");
    await user.click(save());
    await waitFor(() => expect(save()).toBeDisabled());
    await user.type(within(row(1)).getByLabelText("Group"), "-two");
    await user.click(save());

    await waitFor(() => expect(sent).toEqual(['"1"', '"2"']));
  });

  it("takes the rows as they are now when someone changed them and the member has not edited", async () => {
    const current = { items: saved, etag: '"1"' };
    const { access, row, queryClient } = await openAccess(undefined, {
      routes: {
        [`GET ${at}`]: () => ({
          status: 200,
          body: { items: current.items },
          headers: { ETag: current.etag },
        }),
      },
    });
    expect(row(2)).toBeVisible();

    Object.assign(current, { items: [saved[1]!], etag: '"2"' });
    await act(() => queryClient.refetchQueries({ queryKey: ["instance", "auth-providers"] }));

    await waitFor(() => expect(access.queryByRole("listitem", { name: "Row 2" })).toBeNull());
    expect(within(row(1)).getByLabelText("Group")).toHaveValue("admins");
    expect(access.queryByRole("alert")).toBeNull();
  });

  it("keeps the member's edits and says so when someone changed the rows meanwhile", async () => {
    const current = { items: saved, etag: '"1"' };
    const { access, row, save, queryClient, user } = await openAccess(undefined, {
      routes: {
        [`GET ${at}`]: () => ({
          status: 200,
          body: { items: current.items },
          headers: { ETag: current.etag },
        }),
      },
    });
    await user.type(within(row(1)).getByLabelText("Group"), "-leads");

    Object.assign(current, { items: [saved[1]!], etag: '"2"' });
    await act(() => queryClient.refetchQueries({ queryKey: ["instance", "auth-providers"] }));

    expect(await access.findByRole("alert")).toHaveTextContent(
      "Someone else changed these roles after you opened them.",
    );
    expect(within(row(1)).getByLabelText("Group")).toHaveValue("engineering-leads");
    expect(save()).toBeDisabled();

    await user.click(access.getByRole("button", { name: "Show the current roles" }));
    expect(within(row(1)).getByLabelText("Group")).toHaveValue("admins");
    expect(access.queryByRole("alert")).toBeNull();
  });

  it("reads the caller again after a save, as a row may have made or unmade them instance admin", async () => {
    const { access, queryClient, save, user } = await openAccess(undefined, {
      routes: {
        [`PUT ${at}`]: { status: 200, body: { ...done, revoked: 1 } },
      },
    });
    const before = queryClient.getQueryState(meQuery.queryKey)!.dataUpdateCount;

    await user.click(access.getByRole("button", { name: "Remove row 2" }));
    await user.click(save());

    expect(await access.findByText("Granted 0, removed 1.")).toBeVisible();
    await waitFor(() =>
      expect(queryClient.getQueryState(meQuery.queryKey)!.dataUpdateCount).toBeGreaterThan(before),
    );
  });

  it("shows the server's refusal of a field under it, keeping the rows", async () => {
    const { row, save, user } = await openAccess(undefined, {
      routes: {
        [`PUT ${at}`]: problem(422, "invalid_group_mappings", {
          errors: [
            {
              pointer: "/items/0/project",
              code: "unknown_project",
              detail: "no project has this key",
            },
          ],
        }),
      },
    });

    await user.type(within(row(1)).getByLabelText("Group"), "-leads");
    await user.click(save());

    expect(await within(row(1)).findByText("Choose one of the offered projects.")).toBeVisible();
    expect(within(row(1)).getByLabelText("Group")).toHaveValue("engineering-leads");
  });
});
