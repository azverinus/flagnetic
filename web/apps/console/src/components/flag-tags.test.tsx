import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { renderWithProviders } from "@/test/render";

import { FlagTags } from "./flag-tags";

describe("a flag's tags", () => {
  it("shows the first ones and counts the rest in one badge that names them", async () => {
    const user = userEvent.setup();
    renderWithProviders(<FlagTags tags={["web", "checkout", "beta", "mobile"]} shown={2} />);

    const list = screen.getByRole("list", { name: "Tags" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("web");
    expect(items[1]).toHaveTextContent("checkout");
    // The count is seen as "+2" and heard as "2 more tags".
    expect(within(items[2]!).getByText("+2")).toHaveAttribute("aria-hidden");
    expect(within(items[2]!).getByText("2 more tags")).toHaveClass("sr-only");

    const more = within(items[2]!).getByText("+2").parentElement!;
    expect(more).toHaveAccessibleDescription("beta, mobile");
    await user.tab();
    expect(more).toHaveFocus();
    expect(screen.getByRole("tooltip")).toHaveTextContent("beta, mobile");
  });

  it("counts nothing when every tag fits", () => {
    renderWithProviders(<FlagTags tags={["web", "checkout"]} shown={5} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.queryByText(/more tag/)).toBeNull();
  });

  it("draws nothing without tags", () => {
    const { container } = renderWithProviders(<FlagTags tags={[]} shown={5} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("keeps a long tag on one line, readable in full on hover", () => {
    const tag = "a-tag-far-too-long-to-fit-in-a-badge-on-a-phone";
    renderWithProviders(<FlagTags tags={[tag]} shown={5} />);
    expect(screen.getByText(tag)).toHaveAttribute("title", tag);
    expect(screen.getByText(tag)).toHaveClass("truncate");
  });
});
