import type { AuditEntry, Environment, SegmentListItem } from "@flagnetic/api";
import { i18n } from "@lingui/core";
import { beforeAll, describe, expect, it } from "vitest";

import { activateForTests } from "@/test/render";

import { newAttributeCondition } from "./conditions";
import {
  filterSegments,
  newSegmentOf,
  placeSegmentRefusal,
  proposesChange,
  protectedUsers,
  ruleLabel,
  segmentCloneOf,
  segmentDraft,
  segmentIssues,
  segmentPatchOf,
  segmentSides,
  usagePlaces,
  usedByFlags,
  validateSegmentsSearch,
} from "./segments";

beforeAll(() => activateForTests("en"));

const types = new Map([
  ["country", "string"],
  ["app_version", "semver"],
  ["user", "string"],
] as const);

const inEurope = { kind: "attribute", attribute: "country", op: "in", value: ["DE", "FR"] };

function listed(key: string, name: string, over: Partial<SegmentListItem> = {}): SegmentListItem {
  return {
    id: `id-${key}`,
    key,
    name,
    description: "",
    private: false,
    conditions: [],
    created_at: "2026-10-01T10:00:00Z",
    updated_at: "2026-10-01T10:00:00Z",
    version: 1,
    usage_count: 0,
    ...over,
  };
}

const segments = [
  listed("beta_testers", "Beta testers"),
  listed("eu_countries", "EU countries", { private: true }),
  listed("employees", "Staff"),
];

describe("the segments list's filters", () => {
  it("reads the address, dropping what it cannot read", () => {
    expect(validateSegmentsSearch({ q: "  eu ", private: "private" })).toEqual({
      q: "eu",
      private: ["private"],
    });
    expect(validateSegmentsSearch({ private: ["not_private", "private", "maybe"] })).toEqual({
      private: ["not_private", "private"],
    });
    expect(validateSegmentsSearch({ q: " ", private: "maybe" })).toEqual({});
  });

  it("reads an address written before the facet, true for private and false for the others", () => {
    expect(validateSegmentsSearch({ private: true })).toEqual({ private: ["private"] });
    expect(validateSegmentsSearch({ private: "false" })).toEqual({ private: ["not_private"] });
  });

  it("reads whether the create dialog is open", () => {
    expect(validateSegmentsSearch({ create: true })).toEqual({ create: true });
    expect(validateSegmentsSearch({ create: "true" })).toEqual({ create: true });
    expect(validateSegmentsSearch({ create: "no" })).toEqual({});
  });

  it("matches the text in the key or the name, whatever its case", () => {
    expect(filterSegments(segments, { q: "STAFF" }).map((s) => s.key)).toEqual(["employees"]);
    expect(filterSegments(segments, { q: "eu_" }).map((s) => s.key)).toEqual(["eu_countries"]);
  });

  it("keeps private segments only, the others only, or both", () => {
    expect(filterSegments(segments, { private: ["private"] }).map((s) => s.key)).toEqual([
      "eu_countries",
    ]);
    expect(filterSegments(segments, { private: ["not_private"] }).map((s) => s.key)).toEqual([
      "beta_testers",
      "employees",
    ]);
    expect(filterSegments(segments, { private: ["private", "not_private"] })).toHaveLength(3);
  });
});

describe("a segment's draft", () => {
  const saved = listed("eu_countries", "EU countries", {
    description: "Where the EU rules apply.",
    conditions: [
      inEurope,
      { kind: "attribute", attribute: "app_version", op: "gte", value: "2.0.0" },
    ],
  });

  it("sends nothing while it holds what the segment has", () => {
    expect(segmentPatchOf(saved, segmentDraft(saved, types), types)).toEqual({});
  });

  it("sends only the fields changed, the conditions as a whole list", () => {
    const draft = segmentDraft(saved, types);
    expect(segmentPatchOf(saved, { ...draft, name: "Europe", private: true }, types)).toEqual({
      name: "Europe",
      private: true,
    });
    const fewer = { ...draft, conditions: draft.conditions.slice(0, 1) };
    expect(segmentPatchOf(saved, fewer, types)).toEqual({ conditions: [inEurope] });
  });

  it("finds what a condition still needs, except in a condition the segment already has", () => {
    const shorthand = listed("old", "Old", {
      conditions: [{ kind: "attribute", attribute: "app_version", op: "gte", value: "2.0" }],
    });
    const draft = segmentDraft(shorthand, types);
    expect(segmentIssues(i18n, shorthand, draft, types).size).toBe(0);

    const added = { ...newAttributeCondition("app_version", "semver"), op: "gte", text: "2.1" };
    const empty = newAttributeCondition("country", "string");
    const issues = segmentIssues(
      i18n,
      shorthand,
      { ...draft, conditions: [...draft.conditions, added, empty] },
      types,
    );
    expect([...issues.keys()]).toEqual([added.key, empty.key]);
    expect(issues.get(empty.key)).toBe("Enter a value.");
  });

  it("pins a refusal on the field or condition its pointer names, the rest apart", () => {
    const draft = segmentDraft(saved, types);
    const placed = placeSegmentRefusal(
      [
        { pointer: "/name", code: "too_long", detail: "" },
        { pointer: "/conditions/1/value", code: "invalid_value", detail: "" },
        { pointer: "/conditions/0", code: "unknown_attribute", detail: "" },
        { pointer: "/conditions", code: "too_many", detail: "", params: { max: 20 } },
      ],
      draft,
    );
    expect([...placed.at.keys()]).toEqual([
      "name",
      draft.conditions[1]!.key,
      draft.conditions[0]!.key,
    ]);
    expect(placed.rest.map((violation) => violation.pointer)).toEqual(["/conditions"]);
  });
});

describe("creating a segment", () => {
  it("sends the key and fields trimmed, a blank description left out", () => {
    expect(
      newSegmentOf({ key: " employees ", name: " Employees ", description: "  ", private: false }),
    ).toEqual({ key: "employees", name: "Employees", private: false, conditions: [] });
  });

  it("carries the conditions of the segment it copies", () => {
    expect(
      newSegmentOf(
        { key: "eu_copy", name: "EU", description: "Where it applies.", private: true },
        [inEurope],
      ),
    ).toEqual({
      key: "eu_copy",
      name: "EU",
      description: "Where it applies.",
      private: true,
      conditions: [inEurope],
    });
  });

  it("fills a copy from the segment, its key and name marked as a copy", () => {
    const source = listed("eu_countries", "EU countries", {
      description: "Where the EU rules apply.",
      private: true,
      conditions: [inEurope],
    });
    expect(segmentCloneOf(i18n, source)).toEqual({
      fields: {
        key: "eu_countries_copy",
        name: "EU countries (copy)",
        description: "Where the EU rules apply.",
        private: true,
      },
      conditions: [inEurope],
    });
  });

  it("keeps a copy's key and name within what the server takes", () => {
    const long = listed(`k${"x".repeat(63)}`, "N".repeat(200));
    const copy = segmentCloneOf(i18n, long);
    expect(copy.fields.key).toHaveLength(64);
    expect(copy.fields.key.endsWith("_copy")).toBe(true);
    expect([...copy.fields.name]).toHaveLength(200);
  });
});

describe("where a segment is used", () => {
  const environment = (key: string, isProtected: boolean) =>
    ({ key, name: key.toUpperCase(), protected: isProtected }) as Environment;
  const environments = [
    environment("development", false),
    environment("staging", true),
    environment("production", true),
  ];

  it("counts each flag once, whatever its environments", () => {
    expect(
      usedByFlags([
        { kind: "flag", key: "checkout", environment: "development" },
        { kind: "flag", key: "checkout", environment: "production" },
        { kind: "flag", key: "search", environment: "development" },
      ]),
    ).toBe(2);
  });

  it("names a rule by its number, with its description when it has one", () => {
    const id = "0192a000-0000-7000-8000-000000000901";
    expect(ruleLabel(i18n, { id, position: 2, description: "Beta testers" })).toBe(
      "Rule 2, Beta testers",
    );
    expect(ruleLabel(i18n, { id, position: 1, description: "" })).toBe("Rule 1");
  });

  it("names each flag and environment once, however many of its rules use it", () => {
    const rule = (position: number) => ({
      id: `0192a000-0000-7000-8000-00000000090${position}`,
      position,
      description: "",
    });
    expect(
      usagePlaces([
        { kind: "flag", key: "checkout", environment: "production", rule: rule(1) },
        { kind: "flag", key: "checkout", environment: "production", rule: rule(3) },
        { kind: "flag", key: "checkout", environment: "staging", rule: rule(1) },
        { kind: "flag", key: "search", environment: "production", rule: rule(2) },
      ]).map((usage) => `${usage.key} ${usage.environment}`),
    ).toEqual(["checkout production", "checkout staging", "search production"]);
  });

  it("names the protected environments whose rules use it, in environment order", () => {
    expect(
      protectedUsers(
        [
          { kind: "flag", key: "checkout", environment: "production" },
          { kind: "flag", key: "search", environment: "development" },
          { kind: "flag", key: "search", environment: "staging" },
          { kind: "flag", key: "checkout", environment: "staging" },
        ],
        environments,
      ).map((env) => env.key),
    ).toEqual(["staging", "production"]);
    expect(
      protectedUsers([{ kind: "flag", key: "a", environment: "development" }], environments),
    ).toEqual([]);
  });

  it("takes a use in every environment as a use in each protected one", () => {
    expect(
      protectedUsers([{ kind: "flag", key: "a", environment: null }], environments).map(
        (env) => env.key,
      ),
    ).toEqual(["staging", "production"]);
  });

  it("proposes a change to the conditions or the private switch, and saves the rest", () => {
    expect(proposesChange({ name: "Other" })).toBe(false);
    expect(proposesChange({ private: false })).toBe(true);
    expect(proposesChange({ description: "x", conditions: [] })).toBe(true);
  });
});

describe("a segment's history", () => {
  const entry = (before: unknown, after: unknown) => ({ before, after }) as AuditEntry;
  const saved = listed("beta", "Beta");

  it("reads the segment on each side of an entry", () => {
    expect(segmentSides(entry(saved, { ...saved, name: "Other" }))).toEqual({
      before: saved,
      after: { ...saved, name: "Other" },
    });
    expect(segmentSides(entry(null, saved))).toEqual({ before: undefined, after: saved });
  });

  it("reads nothing from a side that is no segment", () => {
    expect(segmentSides(entry({ name: "x" }, saved))).toEqual({ before: undefined, after: saved });
    expect(segmentSides(entry("text", 3))).toEqual({ before: undefined, after: undefined });
  });
});
