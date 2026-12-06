import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { OneLine } from "./one-line";

describe("OneLine", () => {
  it("cuts a value on one line and gives it in full on hover", () => {
    render(<OneLine text="env1-long-key-long-key-long-key" mono />);

    const value = screen.getByText("env1-long-key-long-key-long-key");
    expect(value.tagName).toBe("CODE");
    expect(value).toHaveClass("truncate", "max-w-60", "font-mono");
    expect(value).toHaveAttribute("title", "env1-long-key-long-key-long-key");
  });

  it("grows only as wide as asked", () => {
    render(<OneLine text="a-fairly-long-tag" size="sm" />);

    const value = screen.getByText("a-fairly-long-tag");
    expect(value.tagName).toBe("SPAN");
    expect(value).toHaveClass("max-w-40");
  });
});
