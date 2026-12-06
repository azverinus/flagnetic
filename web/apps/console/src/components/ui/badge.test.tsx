import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Badge } from "./badge";

describe("Badge", () => {
  it("keeps its label on one line, so a narrow column cannot fold it", () => {
    render(<Badge>This device</Badge>);

    expect(screen.getByText("This device")).toHaveClass("whitespace-nowrap");
  });
});
