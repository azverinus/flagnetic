import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadTypefaces } from "./typefaces";

/** A typeface that loads, or fails to, after a while. */
function face(after: number, fails = false) {
  return {
    load: () =>
      new Promise<FontFace>((done, refuse) => {
        setTimeout(() => (fails ? refuse(new Error("no file")) : done({} as FontFace)), after);
      }),
  };
}

describe("loadTypefaces", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    { name: "waits for every typeface", faces: [face(50), face(200)], opens: 200 },
    { name: "does not stop at one that fails", faces: [face(10, true), face(200)], opens: 200 },
    { name: "gives up on a slow one after a second", faces: [face(9_000)], opens: 1_000 },
  ])("$name", async ({ faces, opens }) => {
    const done = vi.fn();
    void loadTypefaces(faces).then(done);
    await vi.advanceTimersByTimeAsync(opens - 1);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalled();
  });
});
