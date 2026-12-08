import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/test/render";

import { ChoiceCards } from "./choice-cards";

const kinds = [
  { value: "server", title: "Server", description: "Reads every flag's rules." },
  { value: "client", title: "Client", description: "Learns served values only." },
  { value: "mobile", title: "Mobile", description: "Not offered here.", disabled: true },
];

describe("choice cards", () => {
  it("are a named group of radio buttons, each named by its title and description", () => {
    renderWithProviders(
      <ChoiceCards
        label="Kind"
        hint="It cannot be changed."
        value="server"
        onChange={vi.fn()}
        options={kinds}
      />,
    );

    const group = screen.getByRole("group", { name: "Kind" });
    expect(group).toHaveAccessibleDescription("It cannot be changed.");
    expect(screen.getByRole("radio", { name: /^Server/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /Learns served values only/ })).not.toBeChecked();
    expect(screen.getByRole("radio", { name: /^Mobile/ })).toBeDisabled();
  });

  it("chooses a card by a click on it", async () => {
    const user = userEvent.setup();
    const changed = vi.fn();
    renderWithProviders(
      <ChoiceCards label="Kind" value="server" onChange={changed} options={kinds} />,
    );

    await user.click(screen.getByText("Client"));
    expect(changed).toHaveBeenCalledWith("client");
  });

  it("stay one choice when they are grouped, each group under its own heading", async () => {
    const user = userEvent.setup();
    const changed = vi.fn();
    renderWithProviders(
      <ChoiceCards
        label="What members sign in with"
        value="github"
        onChange={changed}
        options={[
          {
            label: "Ready-made",
            options: [
              {
                value: "github",
                title: "GitHub",
                description: "Accounts of GitHub.",
                badge: <span>Experimental</span>,
              },
            ],
          },
          {
            label: "By protocol",
            options: [{ value: "saml", title: "SAML", description: "SAML 2.0." }],
          },
        ]}
      />,
    );

    const ready = within(screen.getByRole("group", { name: "Ready-made" }));
    expect(ready.getByRole("radio", { name: /^GitHub ?Experimental/ })).toBeChecked();
    const other = within(screen.getByRole("group", { name: "By protocol" }));
    await user.click(other.getByRole("radio", { name: /^SAML/ }));
    expect(changed).toHaveBeenCalledWith("saml");
    const names = screen.getAllByRole("radio").map((radio) => radio.getAttribute("name"));
    expect(new Set(names).size).toBe(1);
  });
});
