import { describe, expect, it } from "vitest";

import { generatePassword } from "./generate-password";

describe("generating a password", () => {
  it("draws 24 letters and digits, different every time", () => {
    const first = generatePassword("grace@example.com");
    expect(first).toMatch(/^[0-9A-Za-z]{24}$/);
    expect(generatePassword("grace@example.com")).not.toBe(first);
  });

  it("is as long as an instance that asks for more wants", () => {
    expect(generatePassword("grace@example.com", 40)).toHaveLength(40);
    expect(generatePassword("grace@example.com", 12)).toHaveLength(24);
  });

  // The server refuses a password holding the part of the email before the
  // @, which a one-letter one nearly always would.
  it("never holds the part of the email before the @, whatever its case", () => {
    for (let round = 0; round < 50; round++) {
      expect(generatePassword(" K@example.com").toLowerCase()).not.toContain("k");
    }
  });

  it("draws one before any email is entered", () => {
    expect(generatePassword("")).toHaveLength(24);
  });
});
