import { i18n } from "@lingui/core";
import { beforeAll, describe, expect, it } from "vitest";

import { activateForTests } from "@/test/render";

import { usageSummary } from "./declaration-usage";

beforeAll(() => activateForTests("en"));

describe("what names a unit type or attribute", () => {
  it("names each kind with its count", () => {
    expect(usageSummary(i18n, { flags: 31, segments: 2, experiments: 3 })).toBe(
      "31 flags, 2 segments, 3 experiments",
    );
    expect(usageSummary(i18n, { flags: 1, segments: 1, experiments: 1 })).toBe(
      "1 flag, 1 segment, 1 experiment",
    );
  });

  it("leaves out a kind nothing of which names it", () => {
    expect(usageSummary(i18n, { flags: 12, segments: 0, experiments: 1 })).toBe(
      "12 flags, 1 experiment",
    );
    expect(usageSummary(i18n, { flags: 0, segments: 2, experiments: 0 })).toBe("2 segments");
  });

  it("reads Nothing yet when nothing names it", () => {
    expect(usageSummary(i18n, { flags: 0, segments: 0, experiments: 0 })).toBe("Nothing yet");
  });
});

describe("what names a unit type or attribute, in Russian", () => {
  it("declines each count as Russian does", () => {
    activateForTests("ru");
    expect(usageSummary(i18n, { flags: 31, segments: 2, experiments: 5 })).toBe(
      "31 флаг, 2 сегмента, 5 экспериментов",
    );
  });
});
