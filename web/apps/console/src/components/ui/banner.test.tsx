import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithProviders } from "@/test/render";

import { Banner } from "./banner";
import { Button } from "./button";

describe("a banner", () => {
  it("is a region named by its title, with its text and action", () => {
    renderWithProviders(
      <Banner
        tone="warning"
        title="A protected environment uses this segment"
        action={<Button>Propose</Button>}
      >
        Changes are proposed for review.
      </Banner>,
    );

    const region = screen.getByRole("region", {
      name: "A protected environment uses this segment",
    });
    expect(region).toHaveTextContent("Changes are proposed for review.");
    expect(screen.getByRole("button", { name: "Propose" })).toBeInTheDocument();
  });

  it("is announced as an alert after the member acted", () => {
    renderWithProviders(<Banner tone="error" role="alert" title="Someone saved first." />);
    expect(screen.getByRole("alert")).toHaveTextContent("Someone saved first.");
  });

  it("is a status for a notice that comes and goes", () => {
    renderWithProviders(<Banner role="status" title="1 sink needs your attention." />);
    expect(screen.getByRole("status")).toHaveTextContent("1 sink needs your attention.");
  });

  it("marks its tone with an icon as well as a colour", () => {
    const { container } = renderWithProviders(<Banner tone="error" title="It failed" />);
    expect(container.querySelector("svg.text-destructive")).not.toBeNull();
  });
});
