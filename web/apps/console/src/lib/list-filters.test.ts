import { describe, expect, it } from "vitest";

import { withListFilters } from "./list-filters";

describe("a query's list filters", () => {
  it("send a set value as a list of one and leave the others as they are", () => {
    expect(withListFilters({ tag: "web", q: "checkout", limit: 10 }, ["tag"])).toEqual({
      tag: ["web"],
      q: "checkout",
      limit: 10,
    });
  });

  it("leave an unset filter out of the query", () => {
    const query = withListFilters(
      { tag: undefined, owner: "ana" } as { tag?: string; owner?: string },
      ["tag", "owner"],
    );

    expect(query).toStrictEqual({ owner: ["ana"] });
  });
});
