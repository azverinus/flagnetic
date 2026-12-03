import type { ChangeRequest } from "@flagnetic/api";
import { screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";

import { activateForTests, renderWithProviders } from "@/test/render";

import { ChangeRequestTimeline } from "./change-request-timeline";

beforeAll(() => activateForTests("en"));

const ada = { id: "0192a000-0000-7000-8000-000000000001", name: "Ada Author" };
const rosa = { id: "0192a000-0000-7000-8000-000000000002", name: "Rosa Reviewer" };

function changeRequest(patch: Partial<ChangeRequest> = {}): ChangeRequest {
  return {
    id: "0192a000-0000-7000-8000-0000000000aa",
    kind: "flag_configuration",
    flag: "checkout_title",
    environment: "production",
    state: "open",
    title: "Switch it on",
    description: "",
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
    author: { kind: "member", ...ada },
    approval: null,
    rejection: null,
    applied_at: null,
    applied_by: null,
    superseded_by: null,
    apply_at: null,
    schedule_failure: null,
    created_at: "2026-10-25T10:00:00Z",
    updated_at: "2026-10-25T10:00:00Z",
    version: 1,
    ...patch,
  };
}

/** Each step as it is read out: the avatar's initials are decoration. */
function steps(): string[] {
  return screen.getAllByRole("listitem").map((item) => {
    const read = item.cloneNode(true) as HTMLElement;
    for (const hidden of read.querySelectorAll("[aria-hidden]")) hidden.remove();
    return read.textContent ?? "";
  });
}

describe("a change request's timeline", () => {
  it("shows a draft as proposed and not yet open", () => {
    renderWithProviders(
      <ChangeRequestTimeline changeRequest={changeRequest({ state: "draft" })} />,
    );
    expect(steps()).toHaveLength(2);
    expect(steps()[0]).toMatch(/^Ada Author proposed it/);
    expect(steps()[1]).toMatch(/not opened it for review yet/);
  });

  it("shows an open one awaiting a decision", () => {
    renderWithProviders(<ChangeRequestTimeline changeRequest={changeRequest()} />);
    expect(steps()[1]).toBe("Awaiting a decision");
  });

  it("names a project token as the author", () => {
    renderWithProviders(
      <ChangeRequestTimeline
        changeRequest={changeRequest({ author: { kind: "token", id: "t", name: "ci-deploy" } })}
      />,
    );
    expect(steps()[0]).toMatch(/^ci-deploy \(project token\) proposed it/);
  });

  it("shows the approval with its comment, then the application it waits on", () => {
    renderWithProviders(
      <ChangeRequestTimeline
        changeRequest={changeRequest({
          state: "approved",
          approval: { member: rosa, at: "2026-10-26T09:00:00Z", comment: "Looks right." },
        })}
      />,
    );
    expect(steps()).toHaveLength(3);
    expect(steps()[1]).toMatch(/^Approved by Rosa Reviewer/);
    expect(screen.getByText("Looks right.")).toBeVisible();
    expect(steps()[2]).toBe("Awaiting application by hand");
  });

  it("shows a scheduled approved one waiting for its time", () => {
    renderWithProviders(
      <ChangeRequestTimeline
        changeRequest={changeRequest({
          state: "approved",
          apply_at: "2026-10-27T22:00:00Z",
          approval: { member: rosa, at: "2026-10-26T09:00:00Z", comment: "" },
        })}
      />,
    );
    expect(steps()[2]).toMatch(/^Waits for its apply time, /);
  });

  it("shows a scheduled approved one the scheduler gave up on", () => {
    renderWithProviders(
      <ChangeRequestTimeline
        changeRequest={changeRequest({
          state: "approved",
          apply_at: "2026-10-27T22:00:00Z",
          approval: { member: rosa, at: "2026-10-26T09:00:00Z", comment: "" },
          schedule_failure: {
            at: "2026-10-27T22:05:00Z",
            code: "internal",
            message: "The database did not answer.",
            attempts: 5,
            stopped: true,
          },
        })}
      />,
    );
    expect(steps()[2]).toBe("The scheduler stopped trying to apply it");
  });

  it("shows a rejection with the reason", () => {
    renderWithProviders(
      <ChangeRequestTimeline
        changeRequest={changeRequest({
          state: "rejected",
          rejection: { member: rosa, at: "2026-10-26T09:00:00Z", comment: "Not now." },
        })}
      />,
    );
    expect(steps()).toHaveLength(2);
    expect(steps()[1]).toMatch(/^Rejected by Rosa Reviewer/);
    expect(screen.getByText("Not now.")).toBeVisible();
  });

  it("shows who applied it, or that the system did at its time", () => {
    const approval = { member: rosa, at: "2026-10-26T09:00:00Z", comment: "" };
    const { unmount } = renderWithProviders(
      <ChangeRequestTimeline
        changeRequest={changeRequest({
          state: "applied",
          approval,
          applied_at: "2026-10-26T10:00:00Z",
          applied_by: { kind: "member", id: rosa.id, name: rosa.name },
        })}
      />,
    );
    expect(steps()).toHaveLength(3);
    expect(steps()[2]).toMatch(/^Applied by Rosa Reviewer/);
    unmount();

    renderWithProviders(
      <ChangeRequestTimeline
        changeRequest={changeRequest({
          state: "applied",
          approval,
          apply_at: "2026-10-27T22:00:00Z",
          applied_at: "2026-10-27T22:00:05Z",
          applied_by: { kind: "system", id: null, name: "System" },
        })}
      />,
    );
    expect(steps()[2]).toMatch(/^Applied at its scheduled time/);
  });

  it("names no applier the server does not name", () => {
    renderWithProviders(
      <ChangeRequestTimeline
        changeRequest={changeRequest({
          state: "applied",
          approval: { member: rosa, at: "2026-10-26T09:00:00Z", comment: "" },
          applied_at: "2026-10-26T10:00:00Z",
          applied_by: null,
        })}
      />,
    );
    expect(steps()[2]).toMatch(/^Applied(?! at its scheduled time)/);
  });

  it("ends a cancelled or superseded one with when it last changed", () => {
    const { unmount } = renderWithProviders(
      <ChangeRequestTimeline
        changeRequest={changeRequest({ state: "cancelled", updated_at: "2026-10-26T12:00:00Z" })}
      />,
    );
    expect(steps()).toHaveLength(2);
    expect(steps()[1]).toMatch(/^Cancelled/);
    expect(screen.getAllByRole("time")).toHaveLength(2);
    unmount();

    renderWithProviders(
      <ChangeRequestTimeline changeRequest={changeRequest({ state: "superseded" })} />,
    );
    expect(steps()[1]).toMatch(/^Superseded: what it was based on changed/);
  });
});
