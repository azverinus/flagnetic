import { describe, expect, it } from "vitest";

import { validateSwitchOffResume } from "./experimental-features";

describe("the address that picks up switching a feature off", () => {
  it("names passkeys, the only feature that asks who the member is", () => {
    expect(validateSwitchOffResume({ switch_off: "passkeys" })).toEqual({ switch_off: "passkeys" });
    for (const other of ["github", "", true, undefined]) {
      expect(validateSwitchOffResume({ switch_off: other, else: 1 })).toEqual({});
    }
  });
});
