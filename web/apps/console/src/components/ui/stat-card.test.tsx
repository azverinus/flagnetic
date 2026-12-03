import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithProviders, renderWithRouter } from "@/test/render";

import { StatCard } from "./stat-card";

describe("a stat card", () => {
  it("shows its label, its figure and the line under it", () => {
    renderWithProviders(<StatCard label="Flags" value="37" sub="4 temporary · 2 stale" />);

    expect(screen.getByText("Flags")).toBeInTheDocument();
    expect(screen.getByText("37")).toBeInTheDocument();
    expect(screen.getByText("4 temporary · 2 stale")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("is a link to its list where it has one", async () => {
    await renderWithRouter(() => (
      <StatCard label="Stale flags" value="2" link={{ to: "/elsewhere" as "/" }} />
    ));

    const link = await screen.findByRole("link", { name: /^Stale flags ?2$/ });
    expect(link).toHaveAttribute("href", "/elsewhere");
  });
});
