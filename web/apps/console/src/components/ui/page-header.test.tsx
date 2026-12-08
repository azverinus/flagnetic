import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/test/render";

import { Button } from "./button";
import { DropdownMenuItem } from "./dropdown-menu";
import { PageHeader } from "./page-header";

describe("a page header", () => {
  it("is the page's heading, cut with an ellipsis and readable in full on hover", () => {
    const title = "A project with a very long name that will not fit on a phone";
    renderWithProviders(<PageHeader title={title} />);

    const heading = screen.getByRole("heading", { level: 1, name: title });
    expect(heading).toHaveClass("sm:truncate", "max-sm:line-clamp-2");
    expect(heading).toHaveAttribute("title", title);
    // The title and its badge claim 16rem before the actions share the row,
    // so on a phone the actions wrap under it instead of cutting it short.
    expect(heading.parentElement).toHaveClass("flex-[1_1_16rem]");
  });

  it("holds its breadcrumb, description and actions, the actions wrapping at one height", () => {
    renderWithProviders(
      <PageHeader
        title="Environments"
        breadcrumb={<nav aria-label="Breadcrumb">Checkout</nav>}
        description="Where the project's flags are served."
        actions={
          <>
            <Button variant="outline">Export</Button>
            <Button>Create environment</Button>
          </>
        }
      />,
    );

    expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toBeInTheDocument();
    expect(screen.getByText("Where the project's flags are served.")).toBeInTheDocument();
    const actions = screen.getByRole("button", { name: "Export" }).parentElement!;
    expect(actions).toHaveClass("flex-wrap", "[&>*]:h-8");
  });

  it("shows a badge beside the title and its facts on one line, leaving out the absent ones", () => {
    renderWithProviders(
      <PageHeader
        title="Checkout redesign"
        badge={<span>Archived</span>}
        meta={[<code key="key">checkout-redesign</code>, null, "Boolean", false, "Owner: Ada"]}
      />,
    );

    const heading = screen.getByRole("heading", { level: 1, name: "Checkout redesign" });
    expect(heading.parentElement).toHaveTextContent("Checkout redesignArchived");
    const line = screen.getByText("checkout-redesign").closest("[data-slot=page-header-facts]")!;
    expect(line).toHaveTextContent("checkout-redesignBooleanOwner: Ada");
    expect(line.querySelectorAll("[aria-hidden]")).toHaveLength(2);
    // Each separator travels with the fact after it, so a line that wraps
    // never ends on a dot.
    const dot = line.querySelector("[aria-hidden]")!;
    expect(dot.nextElementSibling).toHaveTextContent("Boolean");
    expect(dot.parentElement).toHaveClass("whitespace-nowrap");
  });

  it("shows an icon before the title, which names the page without it", () => {
    renderWithProviders(<PageHeader title="GitHub" icon={<svg data-testid="mark" />} />);

    expect(screen.getByTestId("mark").closest("[aria-hidden]")).not.toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "GitHub" })).toBeVisible();
  });

  it("draws no line of facts without any", () => {
    const { container } = renderWithProviders(<PageHeader title="Flags" meta={[null]} />);
    expect(container.querySelector("[data-slot=page-header-facts]")).toBeNull();
  });

  it("may hold a list among its facts, which a paragraph could not", () => {
    renderWithProviders(
      <PageHeader
        title="Checkout redesign"
        meta={[
          "Boolean",
          <ul key="tags" aria-label="Tags">
            <li>web</li>
          </ul>,
        ]}
      />,
    );

    const tags = screen.getByRole("list", { name: "Tags" });
    expect(tags.closest("p")).toBeNull();
    expect(tags.closest("[data-slot=page-header-facts]")).toHaveTextContent("Booleanweb");
  });
});

describe("a page header's actions", () => {
  it("puts the rarer actions behind one More actions button", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <PageHeader
        title="Flags"
        actions={<Button>New flag</Button>}
        more={<DropdownMenuItem>Archive</DropdownMenuItem>}
      />,
    );

    expect(screen.queryByRole("menuitem", { name: "Archive" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.getByRole("menuitem", { name: "Archive" })).toBeInTheDocument();
  });

  it("shows no More actions button without rarer actions", () => {
    renderWithProviders(<PageHeader title="Flags" actions={<Button>New flag</Button>} />);

    expect(screen.queryByRole("button", { name: "More actions" })).not.toBeInTheDocument();
  });

  it("reports a second filled button", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    renderWithProviders(
      <PageHeader
        title="Flags"
        actions={
          <>
            <Button>One</Button>
            <Button>Two</Button>
            <Button variant="outline">Three</Button>
            <Button variant="destructive">Four</Button>
          </>
        }
      />,
    );

    expect(error).toHaveBeenCalledWith(expect.stringContaining("2 filled buttons"));
    error.mockRestore();
  });

  it("reports a filled destructive button", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    renderWithProviders(
      <PageHeader
        title="Project"
        actions={<Button variant="destructiveFilled">Delete project</Button>}
      />,
    );

    expect(error).toHaveBeenCalledWith(expect.stringContaining("filled destructive button"));
    error.mockRestore();
  });
});
