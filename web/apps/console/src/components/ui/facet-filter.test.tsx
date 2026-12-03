import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { activateForTests, renderWithRouter } from "@/test/render";

import { FacetFilter, useSearchFacet, useSearchFacetsReset } from "./facet-filter";
import { Toolbar } from "./toolbar";

beforeEach(() => activateForTests("en"));

const types = [
  { value: "boolean", label: "Boolean" },
  { value: "string", label: "String" },
  { value: "json", label: "JSON" },
];

function TypeFacet({ mode }: { mode?: "multiple" | "single" }) {
  const facet = useSearchFacet("type");
  return <FacetFilter label="Type" options={types} mode={mode} {...facet} />;
}

function List() {
  const reset = useSearchFacetsReset(["type", "tag"]);
  return (
    <Toolbar
      facets={
        <>
          <TypeFacet />
          <FacetFilter
            label="Tag"
            options={[{ value: "web", label: "web" }]}
            {...useSearchFacet("tag")}
          />
        </>
      }
      {...reset}
    />
  );
}

describe("a facet filter", () => {
  it("writes the options picked as the search parameter, repeated past one", async () => {
    const user = userEvent.setup();
    const { router } = await renderWithRouter(() => <TypeFacet />);

    await user.click(await screen.findByRole("button", { name: "Type" }));
    const options = screen.getByRole("group", { name: "Type" });
    await user.click(within(options).getByRole("checkbox", { name: "String" }));
    await waitFor(() => expect(router.state.location.search).toEqual({ type: "string" }));

    await user.click(within(options).getByRole("checkbox", { name: "Boolean" }));
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ type: ["boolean", "string"] }),
    );
    expect(router.state.location.href).toBe("/?type=boolean&type=string");
  });

  it("reads the address: the one option's name, or how many are in force", async () => {
    await renderWithRouter(() => <TypeFacet />, "/?type=json");
    expect(await screen.findByRole("button", { name: /^Type: ?JSON$/ })).toBeInTheDocument();
  });

  it("names how many options are in force past one", async () => {
    await renderWithRouter(() => <TypeFacet />, "/?type=json&type=string&cursor=abc");
    expect(await screen.findByRole("button", { name: /^Type: ?2 selected$/ })).toBeInTheDocument();
  });

  it("drops the page's cursor and unsets itself with Clear", async () => {
    const user = userEvent.setup();
    const { router } = await renderWithRouter(
      () => <TypeFacet />,
      "/?type=json&type=string&cursor=abc",
    );

    await user.click(await screen.findByRole("button", { name: /^Type/ }));
    await user.click(screen.getByRole("button", { name: "Clear" }));

    await waitFor(() => expect(router.state.location.search).toEqual({}));
  });

  it("takes one option in single mode and closes once it is picked", async () => {
    const user = userEvent.setup();
    const { router } = await renderWithRouter(() => <TypeFacet mode="single" />, "/?type=json");

    await user.click(await screen.findByRole("button", { name: /^Type: ?JSON$/ }));
    await user.click(
      within(screen.getByRole("radiogroup", { name: "Type" })).getByRole("radio", {
        name: "String",
      }),
    );

    await waitFor(() => expect(router.state.location.search).toEqual({ type: "string" }));
    await waitFor(() => expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument());
  });

  it("offers a search past eight options", async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 9 }, (_, i) => ({ value: `t${i}`, label: `Team ${i}` }));
    await renderWithRouter(() => (
      <FacetFilter label="Owner" options={many} value={[]} onChange={() => undefined} />
    ));

    await user.click(await screen.findByRole("button", { name: "Owner" }));
    await user.type(screen.getByRole("searchbox", { name: "Search Owner" }), "team 3");

    expect(screen.getAllByRole("checkbox").map((box) => box.getAttribute("name"))).toHaveLength(1);
    expect(screen.getByRole("checkbox", { name: "Team 3" })).toBeInTheDocument();
  });

  it("offers no search for a short list", async () => {
    const user = userEvent.setup();
    await renderWithRouter(() => <TypeFacet />);

    await user.click(await screen.findByRole("button", { name: "Type" }));
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  });
});

describe("the toolbar's Reset", () => {
  it("shows while a facet is set and unsets every facet", async () => {
    const user = userEvent.setup();
    const { router } = await renderWithRouter(() => <List />, "/?type=json&tag=web&q=pay");

    await user.click(await screen.findByRole("button", { name: "Reset" }));

    await waitFor(() => expect(router.state.location.search).toEqual({ q: "pay" }));
    expect(screen.queryByRole("button", { name: "Reset" })).not.toBeInTheDocument();
  });

  it("is absent while no facet is set", async () => {
    await renderWithRouter(() => <List />, "/?q=pay");
    expect(await screen.findByRole("button", { name: "Type" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reset" })).not.toBeInTheDocument();
  });
});
