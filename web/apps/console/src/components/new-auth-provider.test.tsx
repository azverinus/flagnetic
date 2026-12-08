import type { ExperimentalFeatureName } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { oidcDraft } from "@/test/auth-providers";
import { fakeServer, problem } from "@/test/fake-server";
import { renderWithRouter, signedInClient } from "@/test/render";

import { NewAuthProvider } from "./new-auth-provider";

async function open(
  features: ExperimentalFeatureName[] = ["github", "google", "yandex", "oauth2"],
  answer: ReturnType<typeof problem> = { status: 201, body: oidcDraft() },
) {
  const sent: unknown[] = [];
  fakeServer({
    "POST /instance/auth-providers": async (request) => {
      sent.push(await request.json());
      return answer;
    },
  });
  const onSaved = vi.fn();
  await renderWithRouter(
    () => <NewAuthProvider onCancel={vi.fn()} onSaved={onSaved} />,
    "/",
    signedInClient("ada", { experimental_features: features }),
  );
  return { sent, onSaved, user: userEvent.setup() };
}

const cards = (group: HTMLElement) =>
  within(group)
    .getAllByRole("radio")
    .map((radio) => (radio as HTMLInputElement).value);
const create = () => screen.getByRole("button", { name: "Create draft" });

describe("a new auth provider", () => {
  it("offers the ready-made ones first, then any other by its protocol", async () => {
    await open();

    expect(cards(screen.getByRole("group", { name: "Ready-made" }))).toEqual([
      "github",
      "google",
      "yandex",
    ]);
    expect(
      cards(screen.getByRole("group", { name: "Any other, by the protocol it speaks" })),
    ).toEqual(["oidc", "oauth2", "saml"]);
    // One each for GitHub, Google, Yandex and OAuth 2.0.
    expect(screen.getAllByText("Experimental")).toHaveLength(4);
  });

  it("offers only what belongs to no experimental feature while they are off", async () => {
    await open([]);

    expect(screen.queryByRole("group", { name: "Ready-made" })).toBeNull();
    expect(cards(screen.getByRole("group", { name: "What members sign in with" }))).toEqual([
      "oidc",
      "saml",
    ]);
    expect(screen.getByRole("radio", { name: /^OpenID Connect/ })).toBeChecked();
    expect(screen.queryByText("Experimental")).toBeNull();
  });

  it("offers each experimental one by its own feature", async () => {
    await open(["yandex"]);

    expect(cards(screen.getByRole("group", { name: "Ready-made" }))).toEqual(["yandex"]);
    expect(
      cards(screen.getByRole("group", { name: "Any other, by the protocol it speaks" })),
    ).toEqual(["oidc", "saml"]);
  });

  it("creates a preset's draft from the name and slug it brings", async () => {
    const { sent, onSaved, user } = await open();

    await user.click(screen.getByRole("radio", { name: /^Google/ }));
    expect(screen.getByLabelText("Name")).toHaveValue("Google");
    expect(screen.getByLabelText("Slug")).toHaveValue("google");
    await user.click(create());

    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(sent).toEqual([
      { preset: "google", display_name: "Google", slug: "google", enabled: false },
    ]);
  });

  it("makes the slug from the name until one is typed", async () => {
    const { sent, user } = await open([]);

    await user.type(screen.getByLabelText("Name"), "Acme Staff");
    expect(screen.getByLabelText("Slug")).toHaveValue("acme-staff");
    expect(screen.getByText("What the button says: “Sign in with Acme Staff”")).toBeVisible();
    await user.clear(screen.getByLabelText("Slug"));
    await user.type(screen.getByLabelText("Slug"), "staff");
    await user.type(screen.getByLabelText("Name"), " SSO");
    expect(screen.getByLabelText("Slug")).toHaveValue("staff");
    await user.click(create());

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ kind: "oidc", display_name: "Acme Staff SSO", slug: "staff" });
  });

  it("keeps a typed name when the type changes, and drops one a preset brought", async () => {
    const { user } = await open();

    await user.click(screen.getByRole("radio", { name: /^SAML/ }));
    expect(screen.getByLabelText("Name")).toHaveValue("");
    await user.type(screen.getByLabelText("Name"), "Acme");
    await user.click(screen.getByRole("radio", { name: /^OpenID Connect/ }));
    expect(screen.getByLabelText("Name")).toHaveValue("Acme");
    expect(screen.getByLabelText("Slug")).toHaveValue("acme");
  });

  it("asks for a name and a slug", async () => {
    const { sent, user } = await open([]);

    await user.click(create());

    await waitFor(() => expect(screen.getByLabelText("Name")).toBeInvalid());
    expect(screen.getByLabelText("Slug")).toBeInvalid();
    expect(sent).toEqual([]);
  });

  it("says under the slug that it is taken", async () => {
    const { onSaved, user } = await open(undefined, problem(409, "already_exists"));

    await user.click(create());

    expect(await screen.findByText("A provider with this slug already exists.")).toBeVisible();
    expect(screen.getByLabelText("Slug")).toBeInvalid();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("says a refusal that is about no field, such as a feature switched off meanwhile", async () => {
    const { user } = await open(undefined, problem(409, "feature_disabled", { feature: "github" }));

    await user.click(create());

    expect(await screen.findByRole("alert")).toBeVisible();
  });
});
