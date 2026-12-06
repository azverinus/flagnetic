import { QueryClient, queryOptions } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readAhead } from "./read-ahead";

function answering(key: string, after: number, answer: () => string = () => key) {
  return queryOptions({
    queryKey: [key],
    queryFn: async () => {
      await new Promise((done) => setTimeout(done, after));
      return answer();
    },
    retry: false,
  });
}

describe("readAhead", () => {
  const queryClient = new QueryClient();

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    queryClient.clear();
    vi.useRealTimers();
  });

  function reading(...queries: ReturnType<typeof answering>[]) {
    const done = vi.fn();
    void readAhead({ queryClient }, (read) => queries.map((query) => read(query))).then(done);
    return done;
  }

  it("waits for every read, so the screen opens with all of them", async () => {
    const done = reading(answering("flag", 100), answering("environments", 300));
    await vi.advanceTimersByTimeAsync(299);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalled();
    expect(queryClient.getQueryData(["flag"])).toBe("flag");
    expect(queryClient.getQueryData(["environments"])).toBe("environments");
  });

  it("leaves a failed read to the screen, and still waits for the others", async () => {
    const refused = answering("members", 10, () => {
      throw new Error("refused");
    });
    const done = reading(refused, answering("flag", 200));
    await vi.advanceTimersByTimeAsync(199);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalled();
  });

  it("opens the screen after a second without an answer that is still on its way", async () => {
    const done = reading(answering("evaluations", 5_000));
    await vi.advanceTimersByTimeAsync(999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(queryClient.getQueryData(["evaluations"])).toBe("evaluations");
  });

  it("opens at once on answers the cache holds", async () => {
    queryClient.setQueryData(["flag"], "held");
    const done = reading(answering("flag", 500));
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalled();
    expect(queryClient.getQueryData(["flag"])).toBe("held");
  });
});
