import type { AuditEntry } from "@flagnetic/api";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { activateForTests, renderWithProviders } from "@/test/render";

import { ExpandableHistory } from "./expandable-history";

beforeEach(() => activateForTests("en"));

function entry(over: Partial<AuditEntry>): AuditEntry {
  return {
    id: "e-1",
    occurred_at: "2026-10-20T10:00:00Z",
    project_id: "p-1",
    environment_id: "env-staging",
    actor: { kind: "member", id: "m-1", name: "Ada" },
    action: "flag.updated",
    entity: { kind: "flag", id: "f-1", key: "checkout" },
    before: { name: "Checkout" },
    after: { name: "New checkout" },
    request_id: null,
    change_request_id: null,
    kill_switch: false,
    ...over,
  } as AuditEntry;
}

const place = {
  label: "Environment",
  of: (e: AuditEntry) => e.environment_id ?? "Every environment",
};

describe("an expandable history", () => {
  it("lists the entries with when, who, what and where, closed", () => {
    renderWithProviders(
      <ExpandableHistory
        caption="History of the flag"
        entries={[entry({}), entry({ id: "e-2", actor: { ...entry({}).actor, name: "Lin" } })]}
        place={place}
      />,
    );

    const table = screen.getByRole("table", { name: "History of the flag" });
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(within(table).getByText("Lin")).toBeInTheDocument();
    expect(within(table).getAllByText("env-staging")).toHaveLength(2);
    expect(screen.queryByText("New checkout")).not.toBeInTheDocument();
  });

  it("opens a row in place to what it changed, and closes it again", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <ExpandableHistory caption="History" entries={[entry({})]} place={place} />,
    );

    const toggle = screen.getByRole("button", { name: /^Changes of / });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const changes = screen.getByRole("table", { name: "Values before and after the change" });
    expect(changes).toHaveTextContent("New checkout");

    await user.click(toggle);
    expect(screen.queryByRole("table", { name: "Values before and after the change" })).toBeNull();
  });

  it("shows a screen's own comparison and the actions of an open row", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <ExpandableHistory
        caption="History"
        entries={[entry({})]}
        place={place}
        diff={() => <p>Rule 1 added</p>}
        expanded={() => <button>Revert to this version</button>}
        actions={() => <button>Open the audit entry</button>}
      />,
    );

    expect(screen.getByRole("button", { name: "Open the audit entry" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Revert to this version" })).toBeNull();

    await user.click(screen.getByRole("button", { name: /^Changes of / }));

    expect(screen.getByText("Rule 1 added")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Revert to this version" })).toBeInTheDocument();
  });

  it("holds placeholder rows while the entries are read", () => {
    renderWithProviders(<ExpandableHistory caption="History" entries={[]} place={place} loading />);
    expect(screen.getByRole("table", { name: "History" })).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Loading…");
  });
});
