import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { lastEnvironment, rememberLastEnvironment } from "@/lib/preferences";
import { useEnvironmentInAddress } from "@/lib/use-environment-in-address";
import { activateForTests, renderWithProviders, renderWithRouter } from "@/test/render";

import { EnvironmentPicker } from "./environment-picker";

beforeEach(() => activateForTests("en"));
afterEach(() => localStorage.clear());

const environments = [
  { key: "development", name: "Development", protected: false },
  { key: "staging", name: "Staging", protected: false },
  { key: "qa-eu", name: "QA Europe", protected: false },
  { key: "production", name: "Production", protected: true },
];

function Picker({ project = "checkout" }: { project?: string }) {
  const { environment, choose } = useEnvironmentInAddress(project, environments);
  return <EnvironmentPicker environments={environments} value={environment} onChange={choose} />;
}

describe("the environment picker", () => {
  it("names the environment in force, with its lock when protected", async () => {
    await renderWithRouter(() => <Picker />, "/?environment=production");

    expect(
      await screen.findByRole("button", { name: "Environment: Production Protected" }),
    ).toBeVisible();
  });

  it("finds an environment by name or key and writes the one chosen to the address", async () => {
    const user = userEvent.setup();
    const { router } = await renderWithRouter(() => <Picker />, "/?environment=development");

    await user.click(await screen.findByRole("button", { name: /^Environment:/ }));
    await user.type(screen.getByRole("searchbox", { name: "Find environment" }), "qa");
    const list = screen.getByRole("radiogroup", { name: "Environment" });
    expect(
      within(list)
        .getAllByRole("radio")
        .map((radio) => radio.closest("label")!.textContent),
    ).toEqual(["QA Europe"]);

    await user.click(within(list).getByRole("radio", { name: "QA Europe" }));

    await waitFor(() => expect(router.state.location.search).toEqual({ environment: "qa-eu" }));
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Environment: QA Europe" })).toBeVisible();
    expect(lastEnvironment("checkout")).toBe("qa-eu");
  });

  it("says when no environment matches the search", async () => {
    const user = userEvent.setup();
    await renderWithRouter(() => <Picker />, "/?environment=development");

    await user.click(await screen.findByRole("button", { name: /^Environment:/ }));
    await user.type(screen.getByRole("searchbox", { name: "Find environment" }), "nowhere");

    expect(screen.getByText("No environment matches.")).toBeVisible();
  });

  it("drops the page's cursor when the environment changes", async () => {
    const user = userEvent.setup();
    const { router } = await renderWithRouter(
      () => <Picker />,
      "/?environment=development&cursor=abc&q=beta",
    );

    await user.click(await screen.findByRole("button", { name: /^Environment:/ }));
    await user.click(screen.getByRole("radio", { name: "Staging" }));

    await waitFor(() =>
      expect(router.state.location.search).toEqual({ environment: "staging", q: "beta" }),
    );
  });

  it("opens in the environment remembered for the project when the address names none", async () => {
    rememberLastEnvironment("checkout", "staging");
    rememberLastEnvironment("billing", "production");
    const { router } = await renderWithRouter(() => <Picker />);

    await waitFor(() => expect(router.state.location.search).toEqual({ environment: "staging" }));
    expect(screen.getByRole("button", { name: "Environment: Staging" })).toBeVisible();
  });

  it("falls back to the first in the project's order for an unknown environment", async () => {
    rememberLastEnvironment("checkout", "gone");
    const { router } = await renderWithRouter(() => <Picker />, "/?environment=removed");

    await waitFor(() =>
      expect(router.state.location.search).toEqual({ environment: "development" }),
    );
    expect(lastEnvironment("checkout")).toBe("development");
  });

  it("drops the page's cursor with an unknown environment, as a change of environment does", async () => {
    const { router } = await renderWithRouter(
      () => <Picker />,
      "/?environment=removed&cursor=abc&q=beta",
    );

    await waitFor(() =>
      expect(router.state.location.search).toEqual({ environment: "development", q: "beta" }),
    );
  });

  it("shows each environment's lamp where the object's state applies", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <EnvironmentPicker
        environments={environments}
        value="production"
        onChange={() => {}}
        states={[
          { environment: "production", on: true },
          { environment: "staging", on: false },
        ]}
      />,
    );

    const button = screen.getByRole("button", { name: "Environment: Production Protected On" });
    await user.click(button);
    const list = screen.getByRole("radiogroup", { name: "Environment" });
    expect(within(list).getByRole("radio", { name: "Staging Off" })).not.toBeChecked();
    expect(within(list).getByRole("radio", { name: "Production Protected On" })).toBeChecked();
  });
});
