import { defaultParseSearch } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";

import { stringifySearch, valuesOf } from "./search-params";

describe("the address's search", () => {
  it("writes a list of values as the parameter repeated", () => {
    expect(stringifySearch({ type: ["string", "json"], q: "pay" })).toBe(
      "?type=string&type=json&q=pay",
    );
  });

  it("reads a repeated parameter back as the list it was", () => {
    const search = { type: ["string", "json"], environment: "production" };
    expect(defaultParseSearch(stringifySearch(search))).toEqual(search);
  });

  it("keeps a value that looks like a number or a boolean the text it was", () => {
    const read: Record<string, unknown> = defaultParseSearch(
      stringifySearch({ tag: ["123", "true"], owner: "42" }),
    );
    expect(valuesOf(read.tag)).toEqual(["123", "true"]);
    expect(read.owner).toBe("42");
  });

  it("keeps the one value of a list that would read as JSON the text it was", () => {
    for (const text of ["null", "1e3", "[1]", '"quoted"', "123"]) {
      const read: Record<string, unknown> = defaultParseSearch(stringifySearch({ tag: [text] }));
      expect(valuesOf(read.tag)).toEqual([text]);
    }
  });

  it("still reads an address that holds a list as a JSON array", () => {
    const read: Record<string, unknown> = defaultParseSearch(
      `?type=${encodeURIComponent('["string","json"]')}`,
    );
    expect(valuesOf(read.type)).toEqual(["string", "json"]);
  });

  it("leaves out an empty list and an unset parameter", () => {
    expect(stringifySearch({ type: [], q: undefined })).toBe("");
  });

  it("writes an object as JSON, as the router does", () => {
    const search = { range: { from: "2026-01-01" } };
    expect(defaultParseSearch(stringifySearch(search))).toEqual(search);
  });
});

describe("the values of a parameter", () => {
  it("reads one value, a repeated one and none alike", () => {
    expect(valuesOf("string")).toEqual(["string"]);
    expect(valuesOf(["string", "json"])).toEqual(["string", "json"]);
    expect(valuesOf(undefined)).toEqual([]);
  });

  it("reads a number or a boolean the router parsed as its text", () => {
    expect(valuesOf([123, true])).toEqual(["123", "true"]);
  });
});
