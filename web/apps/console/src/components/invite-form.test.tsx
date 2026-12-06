import type { Role } from "@flagnetic/api";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/errors";
import { renderWithProviders } from "@/test/render";

import { InviteForm, type InviteProjects } from "./invite-form";

const roles: Role[] = [
  { name: "owner", permissions: ["project.read", "grant.manage"] },
  { name: "viewer", permissions: ["project.read"] },
];

const projects: InviteProjects = {
  status: "success",
  projects: [
    { key: "checkout", name: "Checkout" },
    { key: "search", name: "Search" },
  ],
};

function renderForm(refusal: unknown = null, offered: InviteProjects = projects) {
  const onSubmit = vi.fn();
  renderWithProviders(
    <InviteForm
      roles={roles}
      projects={offered}
      pending={false}
      refusal={refusal}
      onSubmit={onSubmit}
      onCancel={() => {}}
    />,
  );
  return { onSubmit, user: userEvent.setup() };
}

async function choose(user: ReturnType<typeof userEvent.setup>, field: string, option: string) {
  await user.click(screen.getByRole("combobox", { name: field }));
  await user.click(await screen.findByRole("option", { name: option }));
}

describe("inviting to the instance", () => {
  it("invites to the instance alone unless a project is chosen", async () => {
    const { onSubmit, user } = renderForm();
    expect(screen.getByRole("combobox", { name: "Role" })).toBeDisabled();
    await user.type(screen.getByLabelText("Email"), "grace@example.com");
    await user.type(screen.getByLabelText("Display name"), "Grace");
    await user.click(screen.getByRole("button", { name: "Invite" }));

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith({
        email: "grace@example.com",
        display_name: "Grace",
        project: "",
        role: "",
      }),
    );
  });

  it("asks for a role once a project is chosen, and drops it with the project", async () => {
    const { onSubmit, user } = renderForm();
    await user.type(screen.getByLabelText("Email"), "grace@example.com");
    await user.type(screen.getByLabelText("Display name"), "Grace");
    await choose(user, "Project", "Checkout");
    await user.click(screen.getByRole("button", { name: "Invite" }));
    expect(screen.getByRole("combobox", { name: "Role" })).toHaveAccessibleDescription(
      "Choose a role.",
    );
    expect(onSubmit).not.toHaveBeenCalled();

    await choose(user, "Role", "Viewer");
    await user.click(screen.getByRole("button", { name: "Invite" }));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenLastCalledWith({
        email: "grace@example.com",
        display_name: "Grace",
        project: "checkout",
        role: "viewer",
      }),
    );

    await choose(user, "Project", "No project");
    expect(screen.getByRole("combobox", { name: "Role" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Invite" }));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenLastCalledWith({
        email: "grace@example.com",
        display_name: "Grace",
        project: "",
        role: "",
      }),
    );
  });

  it("shows a refused project under the project", () => {
    renderForm(
      new ApiError(422, {
        code: "invalid_grant",
        errors: [{ pointer: "/grant/project", code: "unknown_project", detail: "no project" }],
      }),
    );
    expect(screen.getByRole("combobox", { name: "Project" })).toHaveAccessibleDescription(
      /Choose one of the offered projects\.$/,
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offers no project until the projects are read", () => {
    renderForm(null, { status: "pending" });
    expect(screen.getByRole("combobox", { name: "Project" })).toBeDisabled();
  });

  it("says an email the instance holds under the email", () => {
    renderForm(new ApiError(409, { code: "already_exists" }));
    expect(screen.getByLabelText("Email")).toHaveAccessibleDescription(
      "Another member already has this email address.",
    );
  });
});

describe("setting a password instead of inviting", () => {
  it("invites unless a password is chosen, and then asks for one", async () => {
    const { onSubmit, user } = renderForm();
    expect(screen.getByRole("radio", { name: /Send an invitation/ })).toBeChecked();
    expect(screen.queryByLabelText("Password")).toBeNull();

    await user.type(screen.getByLabelText("Email"), "grace@example.com");
    await user.type(screen.getByLabelText("Display name"), "Grace");
    await user.click(screen.getByRole("radio", { name: /Set a password/ }));
    await user.click(screen.getByRole("button", { name: "Create member" }));
    expect(screen.getByLabelText("Password")).toHaveAccessibleDescription(/Enter a password\.$/);
    expect(onSubmit).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("Password"), " orchard lantern quiet ");
    await user.click(screen.getByRole("button", { name: "Create member" }));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith({
        email: "grace@example.com",
        display_name: "Grace",
        project: "",
        role: "",
        password: " orchard lantern quiet ",
      }),
    );
  });

  it("fills in a generated password, which stays readable to pass on", async () => {
    const { onSubmit, user } = renderForm();
    await user.type(screen.getByLabelText("Email"), "grace@example.com");
    await user.type(screen.getByLabelText("Display name"), "Grace");
    await user.click(screen.getByRole("radio", { name: /Set a password/ }));
    await user.click(screen.getByRole("button", { name: "Generate" }));

    const field = screen.getByLabelText<HTMLInputElement>("Password");
    expect(field).toHaveAttribute("type", "text");
    expect(field.value).toMatch(/^[0-9A-Za-z]{24}$/);
    expect(onSubmit).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Create member" }));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ password: field.value })),
    );
  });

  it("sends no password once an invitation is chosen again", async () => {
    const { onSubmit, user } = renderForm();
    await user.type(screen.getByLabelText("Email"), "grace@example.com");
    await user.type(screen.getByLabelText("Display name"), "Grace");
    await user.click(screen.getByRole("radio", { name: /Set a password/ }));
    await user.click(screen.getByRole("button", { name: "Generate" }));
    await user.click(screen.getByRole("radio", { name: /Send an invitation/ }));
    await user.click(screen.getByRole("button", { name: "Invite" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0]![0].password).toBeUndefined();
  });

  it.each([
    [
      new ApiError(403, { code: "local_login_disabled" }),
      "This instance signs nobody in with a password. Send an invitation instead.",
    ],
    [
      new ApiError(403, { code: "sso_required", provider: "acme" }),
      "This email address signs in through an identity provider only. Send an invitation instead.",
    ],
    [
      new ApiError(422, {
        code: "weak_password",
        errors: [
          { pointer: "/password", code: "weak_password", detail: "", params: { rule: "email" } },
        ],
      }),
      "The password must not contain the part of their email address before the @.",
    ],
    [
      new ApiError(422, {
        code: "weak_password",
        errors: [
          {
            pointer: "/password",
            code: "weak_password",
            detail: "",
            params: { rule: "length", min: 30, max: 128 },
          },
        ],
      }),
      "Use 30 to 128 characters.",
    ],
  ])("says why a password is refused under it %#", async (refusal, text) => {
    const { user } = renderForm(refusal);
    await user.click(screen.getByRole("radio", { name: /Set a password/ }));
    expect(screen.getByLabelText("Password")).toHaveAccessibleDescription(
      new RegExp(`${text.replaceAll(".", "\\.")}$`),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("generates as many characters as the last refusal asked for", async () => {
    const { user } = renderForm(
      new ApiError(422, {
        code: "weak_password",
        errors: [
          {
            pointer: "/password",
            code: "weak_password",
            detail: "",
            params: { rule: "length", min: 30, max: 128 },
          },
        ],
      }),
    );
    await user.click(screen.getByRole("radio", { name: /Set a password/ }));
    await user.click(screen.getByRole("button", { name: "Generate" }));
    expect(screen.getByLabelText<HTMLInputElement>("Password").value).toHaveLength(30);
  });
});
