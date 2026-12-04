import type { ChangeRequest, Environment, Project } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import { fakeServer } from "@/test/fake-server";
import { activateForTests, renderRoute } from "@/test/render";

// The first render of a route loads the whole route tree, which on a loaded
// runner takes longer than a test is allowed; loading it here keeps that cost
// out of whichever test happens to run first.
beforeAll(async () => {
  activateForTests("en");
  await import("@/routeTree.gen");
}, 60_000);

const project: Project = {
  id: "0192a000-0000-7000-8000-000000000100",
  key: "checkout",
  name: "Checkout",
  description: "",
  member_count: 2,
  flag_count: 0,
  environment_count: 3,
  version: 1,
};

const environments = [
  { key: "staging", name: "Staging", protected: false },
  { key: "production", name: "Production", protected: true },
] as Environment[];

const id = "0192a000-0000-7000-8000-0000000000aa";

function changeRequest(patch: Partial<ChangeRequest> = {}): ChangeRequest {
  return {
    id,
    kind: "flag_configuration",
    flag: "checkout_title",
    environment: "production",
    state: "open",
    title: "Switch the new title on",
    description: "Checked on staging for a week.",
    base_version: 3,
    revert_to: null,
    proposed: {
      on: true,
      off_variation: "a",
      fallthrough: "b",
      prerequisites: [],
      overrides: [],
      rules: [],
    },
    diff: [{ op: "replace", path: "/on", value: true }],
    author: { kind: "member", id: "ada", name: "Ada Author" },
    approval: null,
    rejection: null,
    applied_at: null,
    applied_by: null,
    superseded_by: null,
    apply_at: null,
    schedule_failure: null,
    created_at: "2026-10-25T10:00:00Z",
    updated_at: "2026-10-25T10:00:00Z",
    version: 4,
    ...patch,
  };
}

/** What every page under the project reads, with the caller allowed to propose and decide. */
function shell(permissions: string[] = ["change_request.propose", "change_request.approve"]) {
  return {
    "GET /projects/checkout": { status: 200, body: project },
    "GET /projects/checkout/me": { status: 200, body: { grants: [], permissions } },
    "GET /roles": { status: 200, body: { items: [] } },
    "GET /projects/checkout/environments": { status: 200, body: { items: environments } },
    "GET /projects/checkout/members": {
      status: 200,
      body: {
        items: [
          { member: "ada", display_name: "Ada Author" },
          { member: "rosa", display_name: "Rosa Reviewer" },
        ],
      },
    },
    "GET /projects/checkout/flags": {
      status: 200,
      body: { items: [{ key: "checkout_title" }], next_cursor: null },
    },
  } as const;
}

/** The list's answer, recording the filters each request asked for. */
function listed(items: ChangeRequest[], asked: URLSearchParams[]) {
  return (request: Request) => {
    asked.push(new URL(request.url).searchParams);
    return { status: 200, body: { items, next_cursor: null } };
  };
}

describe("the change requests list", () => {
  it("filters from the toolbar, with no context panel", async () => {
    const asked: URLSearchParams[] = [];
    fakeServer({
      ...shell(),
      "GET /projects/checkout/change-requests": listed([changeRequest()], asked),
    });
    await renderRoute("/projects/checkout/change-requests");

    expect(await screen.findByRole("link", { name: "Switch the new title on" })).toBeVisible();
    expect(screen.queryByRole("navigation", { name: "Views and filters" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Filters" })).toBeNull();
    const views = screen.getByRole("group", { name: "View" });
    expect(within(views).getByRole("button", { name: "All" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    for (const facet of ["State", "Kind", "Flag", "Environment", "Schedule", "Author"]) {
      expect(screen.getByRole("button", { name: facet })).toBeVisible();
    }
    expect(screen.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Change request",
      "State",
      "Applies at",
      "Environment",
      "Author",
      "Updated",
    ]);
    const row = screen.getByRole("row", { name: /Switch the new title on/ });
    expect(within(row).getByRole("link", { name: "checkout_title" })).toBeVisible();
    expect(within(row).getByText("By hand")).toBeVisible();
    expect(screen.getByText("1 change request")).toBeVisible();
  });

  it("takes several values of a facet, each sent as the parameter repeated", async () => {
    const asked: URLSearchParams[] = [];
    fakeServer({
      ...shell(),
      "GET /projects/checkout/change-requests": listed([changeRequest()], asked),
    });
    const { router } = await renderRoute("/projects/checkout/change-requests");
    const user = userEvent.setup();
    await screen.findByRole("link", { name: "Switch the new title on" });

    await user.click(screen.getByRole("button", { name: "State" }));
    await user.click(await screen.findByRole("checkbox", { name: "Open" }));
    await user.click(screen.getByRole("checkbox", { name: "Approved" }));

    await waitFor(() => expect(asked.at(-1)?.getAll("state")).toEqual(["open", "approved"]));
    expect(router.state.location.searchStr).toBe("?state=open&state=approved");
    expect(screen.getByRole("button", { name: /^State/ })).toHaveTextContent("2 selected");
  });

  it("still opens an address written before, with its filters", async () => {
    const asked: URLSearchParams[] = [];
    fakeServer({
      ...shell(),
      "GET /projects/checkout/change-requests": listed([changeRequest()], asked),
    });
    await renderRoute(
      "/projects/checkout/change-requests?tab=mine&kind=flag_configuration&environment=production&scheduled=false",
    );

    await screen.findByRole("link", { name: "Switch the new title on" });
    expect(
      within(screen.getByRole("group", { name: "View" })).getByRole("button", { name: "Mine" }),
    ).toHaveAttribute("aria-pressed", "true");
    const sent = asked.at(-1)!;
    expect(sent.getAll("author")).toEqual(["ada"]);
    expect(sent.getAll("kind")).toEqual(["flag_configuration"]);
    expect(sent.getAll("environment")).toEqual(["production"]);
    expect(sent.get("scheduled")).toBe("false");
    // The caller's own are those the caller wrote: the view fixes the author.
    expect(screen.queryByRole("button", { name: "Author" })).toBeNull();
  });

  it("reads a list written as a JSON array by an older address", async () => {
    const asked: URLSearchParams[] = [];
    fakeServer({
      ...shell(),
      "GET /projects/checkout/change-requests": listed([changeRequest()], asked),
    });
    await renderRoute(
      `/projects/checkout/change-requests?state=${encodeURIComponent('["open","approved"]')}`,
    );

    await screen.findByRole("link", { name: "Switch the new title on" });
    expect(asked.at(-1)?.getAll("state")).toEqual(["open", "approved"]);
  });

  it("moves to a view from the first page, dropping the facet the view fixes", async () => {
    const asked: URLSearchParams[] = [];
    fakeServer({
      ...shell(),
      "GET /projects/checkout/change-requests": listed([changeRequest()], asked),
    });
    const { router } = await renderRoute(
      "/projects/checkout/change-requests?state=rejected&kind=definition&cursor=abc",
    );
    const user = userEvent.setup();
    await screen.findByRole("group", { name: "View" });

    await user.click(screen.getByRole("button", { name: "Awaiting my decision" }));

    await waitFor(() => expect(router.state.location.search).toMatchObject({ tab: "awaiting" }));
    const address = new URLSearchParams(router.state.location.searchStr);
    expect([...address.keys()].sort()).toEqual(["kind", "tab"]);
    expect(asked.at(-1)?.get("awaiting_my_decision")).toBe("true");
    expect(asked.at(-1)?.getAll("state")).toEqual([]);
    expect(screen.queryByRole("button", { name: "State" })).toBeNull();
  });

  it("writes the schedule facet as one choice", async () => {
    const asked: URLSearchParams[] = [];
    fakeServer({
      ...shell(),
      "GET /projects/checkout/change-requests": listed(
        [changeRequest({ apply_at: "2026-10-27T22:00:00Z" })],
        asked,
      ),
    });
    const { router } = await renderRoute("/projects/checkout/change-requests");
    const user = userEvent.setup();
    await screen.findByRole("link", { name: "Switch the new title on" });

    await user.click(screen.getByRole("button", { name: "Schedule" }));
    await user.click(await screen.findByRole("radio", { name: "Scheduled" }));

    await waitFor(() => expect(router.state.location.searchStr).toBe("?scheduled=true"));
    expect(asked.at(-1)?.get("scheduled")).toBe("true");

    await user.click(screen.getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(router.state.location.searchStr).toBe(""));
  });
});

describe("a change request's page", () => {
  /** The change request as the server holds it, an edit of its apply time written to it. */
  function server(answer: ChangeRequest, patches: unknown[] = [], permissions?: string[]) {
    let held = answer;
    return fakeServer({
      ...shell(permissions),
      [`GET /projects/checkout/change-requests/${id}`]: () => ({ status: 200, body: held }),
      "GET /projects/checkout/change-requests": {
        status: 200,
        body: { items: [], next_cursor: null },
      },
      "GET /projects/checkout/flags/checkout_title": {
        status: 200,
        body: {
          key: "checkout_title",
          environments: [
            {
              environment: "production",
              version: 3,
              on: false,
              off_variation: "a",
              fallthrough: "a",
              prerequisites: [],
              overrides: [],
              rules: [],
            },
          ],
        },
      },
      [`PATCH /projects/checkout/change-requests/${id}`]: async (request: Request) => {
        const body = (await request.json()) as { apply_at: string | null };
        patches.push(body);
        held = { ...held, apply_at: body.apply_at, version: held.version + 1 };
        return { status: 200, body: held };
      },
    });
  }

  it("leads with the changes, then the summary and the timeline", async () => {
    server(changeRequest());
    await renderRoute(`/projects/checkout/change-requests/${id}`);

    expect(
      await screen.findByRole("heading", { level: 1, name: "Switch the new title on" }),
    ).toBeVisible();
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Changes",
      "Summary",
      "Timeline",
    ]);
    expect(screen.getByText("Proposed by Ada Author")).toBeVisible();
    expect(screen.getByText("Checked on staging for a week.")).toBeVisible();
    expect(screen.getByText("Awaiting a decision")).toBeVisible();
  });

  it("names the flag and the protected environment in the summary", async () => {
    server(changeRequest());
    await renderRoute(`/projects/checkout/change-requests/${id}`);

    const summary = await screen.findByRole("region", { name: "Summary" });
    expect(within(summary).getByText("Flag")).toBeVisible();
    expect(within(summary).getByRole("link", { name: "checkout_title" })).toHaveAttribute(
      "href",
      "/projects/checkout/flags/checkout_title",
    );
    expect(within(summary).getByText("Environment")).toBeVisible();
    expect(await within(summary).findByRole("link", { name: "Production" })).toBeVisible();
    expect(within(summary).getByText("Protected")).toBeVisible();
  });

  it("shows the author without the permission to propose why the apply time cannot change", async () => {
    server(changeRequest(), [], ["change_request.approve"]);
    await renderRoute(`/projects/checkout/change-requests/${id}`);

    const change = await screen.findByRole("button", { name: "Change the apply time" });
    expect(change).toHaveAttribute("aria-disabled", "true");
    await userEvent.setup().click(change);
    expect(screen.queryByRole("dialog", { name: "Change when it is applied" })).toBeNull();
  });

  it("lets the author change when it applies, and clear it to apply by hand", async () => {
    const patches: unknown[] = [];
    server(changeRequest(), patches);
    await renderRoute(`/projects/checkout/change-requests/${id}`);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Change the apply time" }));
    const dialog = await screen.findByRole("dialog", { name: "Change when it is applied" });
    await user.type(within(dialog).getByLabelText("Apply at"), "2030-01-02T03:04");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({ apply_at: new Date("2030-01-02T03:04").toISOString() });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Change when it is applied" })).toBeNull(),
    );

    await user.click(screen.getByRole("button", { name: "Change the apply time" }));
    const again = await screen.findByRole("dialog", { name: "Change when it is applied" });
    expect(within(again).getByLabelText("Apply at")).toHaveValue("2030-01-02T03:04");
    await user.clear(within(again).getByLabelText("Apply at"));
    await user.click(within(again).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]).toEqual({ apply_at: null });
  });

  it("shows another member the apply time without a way to change it", async () => {
    server(
      changeRequest({
        author: { kind: "member", id: "rosa", name: "Rosa Reviewer" },
        apply_at: "2030-01-02T03:04:00Z",
      }),
    );
    await renderRoute(`/projects/checkout/change-requests/${id}`);

    expect(await screen.findByText("Applies at")).toBeVisible();
    expect(screen.queryByText("By hand")).toBeNull();
    expect(screen.queryByRole("button", { name: "Change the apply time" })).toBeNull();
  });

  it("drops the apply time once the change request no longer waits", async () => {
    server(
      changeRequest({
        state: "applied",
        approval: {
          member: { id: "rosa", name: "Rosa Reviewer" },
          at: "2026-10-26T09:00:00Z",
          comment: "Looks right.",
        },
        applied_at: "2026-10-26T10:00:00Z",
        applied_by: { kind: "member", id: "rosa", name: "Rosa Reviewer" },
      }),
    );
    await renderRoute(`/projects/checkout/change-requests/${id}`);

    expect(await screen.findByText("Applied by Rosa Reviewer")).toBeVisible();
    expect(screen.getByText("Looks right.")).toBeVisible();
    expect(screen.queryByText("Applies at")).toBeNull();
  });
});
