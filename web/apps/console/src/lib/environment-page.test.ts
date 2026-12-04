import { describe, expect, it } from "vitest";

import {
  environmentFlagsQueryOf,
  environmentTabOf,
  isEnvironmentFlagsFiltered,
  legacyEnvironmentTab,
  validateEnvironmentFlagsSearch,
} from "./environment-page";

describe("the tab an environment's address shows", () => {
  it("reads the tab from the last part of the address, Flags otherwise", () => {
    expect(environmentTabOf("/projects/shop/environments/qa/sdk-keys")).toBe("sdk-keys");
    expect(environmentTabOf("/projects/shop/environments/qa/settings/")).toBe("settings");
    expect(environmentTabOf("/projects/shop/environments/qa")).toBe("flags");
  });

  it("reads an address written before the tabs, keeping only a tab it names", () => {
    expect(legacyEnvironmentTab({ tab: "sdks" })).toBe("sdks");
    expect(legacyEnvironmentTab({ tab: "sdk-keys" })).toBe("sdk-keys");
    expect(legacyEnvironmentTab({ tab: "constructor" })).toBe("flags");
    expect(legacyEnvironmentTab({})).toBe("flags");
  });
});

describe("the Flags tab's search", () => {
  it("keeps the facets the server takes, one value or repeated", () => {
    expect(
      validateEnvironmentFlagsSearch({
        q: "  checkout ",
        state: ["on", "rules", "sideways"],
        type: "json",
        owner: ["ada", " "],
        tag: "payments",
        cursor: "c2",
      }),
    ).toEqual({
      q: "checkout",
      state: ["on", "rules"],
      type: ["json"],
      owner: ["ada"],
      tag: ["payments"],
      cursor: "c2",
    });
  });

  it("drops what the server would refuse, so a mistyped address still opens the list", () => {
    expect(validateEnvironmentFlagsSearch({ q: " ", state: "sideways", type: 3 })).toEqual({});
  });

  it("counts the words and facets as filters, and the page as none", () => {
    expect(isEnvironmentFlagsFiltered({ cursor: "c2" })).toBe(false);
    expect(isEnvironmentFlagsFiltered({ q: "checkout" })).toBe(true);
    expect(isEnvironmentFlagsFiltered({ tag: ["payments"] })).toBe(true);
  });

  it("asks for the flags judged in the page's environment", () => {
    expect(environmentFlagsQueryOf("qa", { state: ["on"] })).toEqual({
      state: ["on"],
      environment: "qa",
    });
  });
});
