import { plural } from "@lingui/core/macro";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { activateForTests, renderWithProviders } from "@/test/render";

import { ListFooter } from "./list-footer";

beforeEach(() => activateForTests("en"));

const flags = (n: number) => plural(n, { one: "# flag", other: "# flags" });

describe("a list's footer", () => {
  it("says which rows of the total the page shows", () => {
    renderWithProviders(
      <ListFooter label="Pages of flags" count={12} from={1} total={37} items={flags} />,
    );
    expect(screen.getByText("1–12 of 37 flags")).toBeInTheDocument();
  });

  it("says how many rows of the total where the page's start is unknown", () => {
    renderWithProviders(<ListFooter label="Pages of flags" count={12} total={37} items={flags} />);
    expect(screen.getByText("12 of 37 flags")).toBeInTheDocument();
  });

  it("counts the rows alone where the list answers no total", () => {
    renderWithProviders(<ListFooter label="Pages of flags" count={1} items={flags} />);
    expect(screen.getByText("1 flag")).toBeInTheDocument();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  });

  it("turns the page, Previous disabled on the first", async () => {
    const user = userEvent.setup();
    const next = vi.fn();
    renderWithProviders(
      <ListFooter label="Pages of flags" count={12} items={flags} onNext={next} />,
    );

    const pages = screen.getByRole("navigation", { name: "Pages of flags" });
    expect(pages).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(next).toHaveBeenCalled();
  });

  it("disables both while a page is read", () => {
    renderWithProviders(
      <ListFooter
        label="Pages of flags"
        count={12}
        items={flags}
        onNext={() => undefined}
        onPrevious={() => undefined}
        busy
      />,
    );
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  });
});
