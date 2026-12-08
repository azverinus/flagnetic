import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { oidcProvider } from "@/test/auth-providers";
import { fakeServer, problem } from "@/test/fake-server";
import { renderWithRouter } from "@/test/render";

import { ProviderAppearance } from "./provider-appearance";

async function open(answer?: ReturnType<typeof problem>) {
  const sent: unknown[] = [];
  fakeServer({
    "PATCH /instance/auth-providers/acme": async (request) => {
      const patch = (await request.json()) as object;
      sent.push(patch);
      return answer ?? { status: 200, body: oidcProvider(patch) };
    },
  });
  const onSaved = vi.fn();
  await renderWithRouter(() => (
    <ProviderAppearance provider={oidcProvider()} open onOpenChange={vi.fn()} onSaved={onSaved} />
  ));
  const dialog = within(await screen.findByRole("dialog", { name: "Name and icon" }));
  return { dialog, sent, onSaved, user: userEvent.setup() };
}

describe("a provider's name and icon", () => {
  it("shows the button as it will be, and saves only what changed", async () => {
    const { dialog, sent, onSaved, user } = await open();
    const button = within(dialog.getByRole("figure"));

    expect(button.getByText("Sign in with Acme")).toBeVisible();
    expect(dialog.getByRole("radio", { name: "Key" })).toBeChecked();
    expect(dialog.getAllByRole("radio")).toHaveLength(11);
    await user.type(dialog.getByLabelText("Name"), " ID");
    expect(button.getByText("Sign in with Acme ID")).toBeVisible();
    await user.click(dialog.getByRole("radio", { name: "GitLab" }));
    await user.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(sent).toEqual([{ display_name: "Acme ID", icon: "gitlab" }]);
  });

  it("asks for a name", async () => {
    const { dialog, sent, user } = await open();

    await user.clear(dialog.getByLabelText("Name"));
    await user.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(dialog.getByLabelText("Name")).toBeInvalid());
    expect(sent).toEqual([]);
  });

  it("says the server's refusal of the name under it", async () => {
    const { dialog, user, onSaved } = await open(
      problem(422, "invalid_auth_provider", {
        errors: [{ pointer: "/display_name", code: "too_long", detail: "too long", max: 100 }],
      }),
    );

    await user.type(dialog.getByLabelText("Name"), " ID");
    await user.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(dialog.getByLabelText("Name")).toBeInvalid());
    expect(onSaved).not.toHaveBeenCalled();
  });
});
