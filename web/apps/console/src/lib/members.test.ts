import { describe, expect, it } from "vitest";

import { memberActions, validateMemberSearch } from "./members";

describe("the members screen's search", () => {
  it("keeps text and a known status, and drops the rest", () => {
    expect(validateMemberSearch({ q: "  grace ", status: "active" })).toEqual({
      q: "grace",
      status: ["active"],
    });
    expect(validateMemberSearch({ q: "   ", status: "gone", page: 2 })).toEqual({});
  });

  it("keeps several statuses, in the order of a member's life, without the unknown ones", () => {
    expect(validateMemberSearch({ status: ["deactivated", "gone", "invited"] })).toEqual({
      status: ["invited", "deactivated"],
    });
  });
});

describe("what an instance admin may do to a member", () => {
  it("replaces an invited member's link, and promotes or demotes by the role they hold", () => {
    expect(memberActions({ status: "invited", instance_admin: false })).toEqual([
      "edit",
      "promote",
      "reissue",
      "deactivate",
    ]);
    expect(memberActions({ status: "active", instance_admin: true })).toEqual([
      "edit",
      "demote",
      "reset",
      "deactivate",
    ]);
  });

  it("issues a password reset link only to an active member, who has joined and may sign in", () => {
    expect(memberActions({ status: "active", instance_admin: false })).toContain("reset");
    expect(memberActions({ status: "invited", instance_admin: false })).not.toContain("reset");
    expect(memberActions({ status: "deactivated", instance_admin: false })).not.toContain("reset");
  });

  it("edits or brings back a deactivated member, and never promotes them", () => {
    expect(memberActions({ status: "deactivated", instance_admin: false })).toEqual([
      "edit",
      "reactivate",
    ]);
  });

  it("still demotes a deactivated instance admin", () => {
    expect(memberActions({ status: "deactivated", instance_admin: true })).toEqual([
      "edit",
      "demote",
      "reactivate",
    ]);
  });
});
