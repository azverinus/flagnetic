import { i18n } from "@lingui/core";
import { beforeAll, describe, expect, it } from "vitest";

import { activateForTests } from "@/test/render";

import {
  comparedWith,
  flagsPageSize,
  inEnvironment,
  isFlagsFiltered,
  listFlagsQueryOf,
  resolveEnvironment,
  tagsSchema,
  validateFlagsSearch,
} from "./flags";

beforeAll(() => activateForTests("en"));

describe("the flags list's search", () => {
  it("keeps every filter it can use, trimmed, a single value as a list of one", () => {
    expect(
      validateFlagsSearch({
        q: "  checkout ",
        type: "json",
        tag: " web ",
        owner: "0190a3c1-0000-7000-8000-000000000001",
        view: "archived",
        cursor: "abc",
      }),
    ).toEqual({
      q: "checkout",
      type: ["json"],
      tag: ["web"],
      owner: ["0190a3c1-0000-7000-8000-000000000001"],
      view: "archived",
      cursor: "abc",
    });
  });

  it("reads a repeated parameter as every value, once each", () => {
    expect(
      validateFlagsSearch({
        type: ["string", "boolean", "string"],
        tag: ["web", "mobile", "web"],
        state: ["rules", "on"],
      }),
    ).toEqual({ type: ["boolean", "string"], tag: ["web", "mobile"], state: ["on", "rules"] });
  });

  it("drops what the server would refuse rather than refusing the address", () => {
    expect(
      validateFlagsSearch({
        q: "   ",
        type: "colour",
        tag: "",
        view: "mine",
        archived: "yes",
        sort: 3,
        create: "no",
      }),
    ).toEqual({});
  });

  it("opens the archived view from an address written before the views", () => {
    expect(validateFlagsSearch({ archived: "true" })).toEqual({ view: "archived" });
    expect(validateFlagsSearch({ archived: true })).toEqual({ view: "archived" });
    expect(validateFlagsSearch({ archived: false })).toEqual({});
  });

  it("keeps the stale reasons in the stale view only", () => {
    expect(
      validateFlagsSearch({ view: "stale", stale_reason: ["owner_inactive", "lifetime_exceeded"] }),
    ).toEqual({ view: "stale", stale_reason: ["lifetime_exceeded", "owner_inactive"] });
    expect(validateFlagsSearch({ stale_reason: "owner_inactive" })).toEqual({});
    expect(validateFlagsSearch({ view: "stale", stale_reason: "forgotten" })).toEqual({
      view: "stale",
    });
  });

  it("opens the create dialog when the address asks", () => {
    expect(validateFlagsSearch({ create: true })).toEqual({ create: true });
    expect(validateFlagsSearch({ create: "true" })).toEqual({ create: true });
  });

  it("counts the search and the facets as filters, not the view, order, page or dialog", () => {
    expect(isFlagsFiltered({})).toBe(false);
    expect(
      isFlagsFiltered({
        cursor: "abc",
        view: "archived",
        sort: "name",
        environment: "staging",
        create: true,
      }),
    ).toBe(false);
    expect(isFlagsFiltered({ q: "checkout" })).toBe(true);
    expect(isFlagsFiltered({ tag: ["web"] })).toBe(true);
    expect(isFlagsFiltered({ view: "stale", stale_reason: ["not_evaluated"] })).toBe(true);
    expect(isFlagsFiltered({ environment: "staging", state: ["on"] })).toBe(true);
    expect(isFlagsFiltered({ differs_between: "staging,production" })).toBe(true);
  });

  it("keeps the environment, its states, the comparison with it and the order", () => {
    expect(
      validateFlagsSearch({
        environment: "staging",
        state: "rollout",
        differs_between: "staging,production",
        sort: "updated",
      }),
    ).toEqual({
      environment: "staging",
      state: ["rollout"],
      differs_between: "staging,production",
      sort: "updated",
    });
  });

  it("writes a comparison with the environment shown first", () => {
    expect(
      validateFlagsSearch({ environment: "production", differs_between: "staging,production" }),
    ).toEqual({ environment: "production", differs_between: "production,staging" });
  });

  it("shows the first of a comparison that leaves out the environment named, or names none", () => {
    expect(
      validateFlagsSearch({ environment: "qa", differs_between: "staging,production" }),
    ).toEqual({ environment: "staging", differs_between: "staging,production" });
    expect(validateFlagsSearch({ differs_between: "staging,production" })).toEqual({
      environment: "staging",
      differs_between: "staging,production",
    });
  });

  it("drops a state, a comparison or an order the server would refuse", () => {
    expect(
      validateFlagsSearch({
        state: "running",
        differs_between: "staging,staging",
        sort: "owner",
      }),
    ).toEqual({});
    expect(validateFlagsSearch({ differs_between: "staging" })).toEqual({});
    expect(validateFlagsSearch({ differs_between: "staging,production,qa" })).toEqual({});
    expect(validateFlagsSearch({ differs_between: "Staging,production" })).toEqual({});
  });
});

describe("the flags list's request", () => {
  it("sends the states with the environment they are judged in, a page at a time", () => {
    expect(
      listFlagsQueryOf({ environment: "staging", state: ["off", "rules"], q: "checkout" }),
    ).toEqual({
      limit: flagsPageSize,
      environment: "staging",
      state: ["off", "rules"],
      q: "checkout",
    });
  });

  it("sends each facet's values as the list the API takes", () => {
    expect(
      listFlagsQueryOf({ type: ["string", "json"], tag: ["web"], owner: ["m1", "m2"] }),
    ).toEqual({
      limit: flagsPageSize,
      type: ["string", "json"],
      tag: ["web"],
      owner: ["m1", "m2"],
    });
  });

  it("sends the view as the filter it is, and the reasons only in the stale view", () => {
    expect(listFlagsQueryOf({ view: "archived" })).toEqual({
      limit: flagsPageSize,
      archived: true,
    });
    expect(listFlagsQueryOf({ view: "stale", stale_reason: ["owner_inactive"] })).toEqual({
      limit: flagsPageSize,
      stale: true,
      stale_reason: ["owner_inactive"],
    });
    expect(listFlagsQueryOf({ stale_reason: ["owner_inactive"] })).toEqual({
      limit: flagsPageSize,
    });
  });

  it("sends the two environments to compare as the pair the API takes", () => {
    expect(listFlagsQueryOf({ differs_between: "staging,production", sort: "key" })).toEqual({
      limit: flagsPageSize,
      differs_between: ["staging", "production"],
      sort: "key",
    });
  });

  it("leaves out states with no environment to judge them in, and the dialog", () => {
    expect(listFlagsQueryOf({ state: ["on"], create: true })).toEqual({ limit: flagsPageSize });
  });
});

describe("the comparison's other environment", () => {
  it("is the second of the pair, the first being the one shown", () => {
    expect(comparedWith({ differs_between: "staging,production" })).toBe("production");
    expect(comparedWith({})).toBeUndefined();
  });

  it("is kept only while the environment shown is the pair's first", () => {
    const search = { environment: "gone", differs_between: "gone,staging", q: "cart" };
    expect(inEnvironment(search, "gone")).toEqual(search);
    expect(inEnvironment(search, "development")).toEqual({ environment: "development", q: "cart" });
    expect(inEnvironment(search, undefined)).toEqual({ environment: undefined, q: "cart" });
  });
});

describe("the environment the flags list shows", () => {
  const keys = ["development", "staging", "production"];

  it("is the one the address names, when the project has it", () => {
    expect(resolveEnvironment(keys, "production", "staging")).toBe("production");
  });

  it("is the one shown last, when the address names none or one the project lacks", () => {
    expect(resolveEnvironment(keys, undefined, "staging")).toBe("staging");
    expect(resolveEnvironment(keys, "sandbox", "staging")).toBe("staging");
  });

  it("is the first, when neither names one of the project's", () => {
    expect(resolveEnvironment(keys, "sandbox", "qa")).toBe("development");
    expect(resolveEnvironment(keys, undefined, null)).toBe("development");
  });

  it("is none in a project without environments", () => {
    expect(resolveEnvironment([], "staging", "staging")).toBeUndefined();
  });
});

describe("a flag's tags", () => {
  it("count each tag in code points: 64 characters outside the Basic Multilingual Plane fit", () => {
    expect(tagsSchema(i18n).safeParse(["😀".repeat(64)]).success).toBe(true);
    expect(tagsSchema(i18n).safeParse(["😀".repeat(65)]).success).toBe(false);
  });

  it("hold a flag to 50 tags", () => {
    const tags = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`);
    expect(tagsSchema(i18n).safeParse(tags(50)).success).toBe(true);
    expect(tagsSchema(i18n).safeParse(tags(51)).success).toBe(false);
  });
});
