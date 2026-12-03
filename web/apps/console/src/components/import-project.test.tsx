import type { ImportKindChanges, ImportResult } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { fakeServer, problem } from "@/test/fake-server";
import { activateForTests, renderWithProviders, signedInClient } from "@/test/render";

import { ImportProject } from "./import-project";

const none: ImportKindChanges = { created: [], updated: [], deleted: [] };

function answer(
  changes: Partial<ImportResult["changes"]> = {},
  warnings: ImportResult["warnings"] = [],
  dryRun = true,
): ImportResult {
  return {
    project: { key: "checkout", name: "Checkout", description: "" },
    mode: "merge",
    source: "document",
    dry_run: dryRun,
    changes: {
      environments: none,
      unit_types: none,
      attributes: none,
      segments: none,
      flags: none,
      experiments: none,
      ...changes,
    },
    warnings,
  };
}

const environments = {
  status: 200,
  body: {
    items: [
      { key: "development", name: "Development", protected: false },
      { key: "production", name: "Production", protected: true },
    ],
  },
};

const changed = answer({
  flags: {
    created: ["new_flag"],
    updated: [
      {
        key: "checkout_redesign",
        patch: [{ op: "replace", path: "/configurations/production/on", value: true }],
      },
    ],
    deleted: [],
  },
  segments: { created: [], updated: [], deleted: ["beta"] },
});

const path = "POST /projects/checkout/import";

function file(name = "checkout.yaml", text = "schema_version: 1\n") {
  return new File([text], name);
}

async function chooseAndCheck(name?: string, text?: string) {
  await userEvent.upload(screen.getByLabelText("Project document"), file(name, text));
  await userEvent.click(screen.getByRole("button", { name: "Check what it would change" }));
}

beforeEach(() => {
  activateForTests("en");
  window.sessionStorage.clear();
});

describe("importing a project document", () => {
  it("sends the file untouched with its media type in a merge dry run", async () => {
    const server = fakeServer({
      "GET /projects/checkout/environments": environments,
      // Applying an import reads who the member is again; the test does not look at the answer.
      "GET /me": problem(404, "not_found"),
      [path]: { status: 200, body: changed, headers: { ETag: '"entry-7"' } },
    });
    renderWithProviders(<ImportProject project="checkout" />, signedInClient());

    await chooseAndCheck("checkout.yaml", "schema_version: 1\nproject: {}\n");

    await screen.findByRole("row", { name: /^Flags/ });
    const request = server.requests.find((r) => r.method === "POST")!;
    const url = new URL(request.url);
    expect(url.searchParams.get("mode")).toBe("merge");
    expect(url.searchParams.get("dry_run")).toBe("true");
    expect(request.headers.get("Content-Type")).toBe("application/yaml");
    expect(await request.text()).toBe("schema_version: 1\nproject: {}\n");
  });

  it("counts the changes of every kind with each key and each update's patch", async () => {
    fakeServer({
      "GET /projects/checkout/environments": environments,
      // Applying an import reads who the member is again; the test does not look at the answer.
      "GET /me": problem(404, "not_found"),
      [path]: { status: 200, body: changed, headers: { ETag: '"entry-7"' } },
    });
    renderWithProviders(<ImportProject project="checkout" />, signedInClient());

    await chooseAndCheck();

    const table = await screen.findByRole("table", { name: "What the import would change" });
    const cells = (name: RegExp) =>
      within(within(table).getByRole("row", { name }))
        .getAllByRole("cell")
        .map((c) => c.textContent);
    const flags = within(table).getByRole("row", { name: /^Flags/ });
    expect(cells(/^Flags/).slice(0, 4)).toEqual(["Flags", "1", "1", "0"]);
    expect(within(flags).getByText("new_flag")).toBeInTheDocument();
    expect(within(flags).getByText("Created")).toBeInTheDocument();
    const patch = within(flags).getByRole("list", { name: "Changes to checkout_redesign" });
    expect(patch).toHaveTextContent("Set /configurations/production/on to true");
    expect(cells(/^Segments/).slice(0, 4)).toEqual(["Segments", "0", "0", "1"]);
    expect(
      within(within(table).getByRole("row", { name: /^Segments/ })).getByText("beta"),
    ).toBeVisible();
    expect(cells(/^Experiments/)).toEqual(["Experiments", "0", "0", "0", "Unchanged"]);
  });

  it("names the protected environments the import writes to", async () => {
    fakeServer({
      "GET /projects/checkout/environments": environments,
      // Applying an import reads who the member is again; the test does not look at the answer.
      "GET /me": problem(404, "not_found"),
      [path]: { status: 200, body: changed, headers: { ETag: '"entry-7"' } },
    });
    renderWithProviders(<ImportProject project="checkout" />, signedInClient());

    await chooseAndCheck();

    expect(await screen.findByText(/Without a change request: Production/)).toBeInTheDocument();
  });

  it("offers Apply only once the protected environments can be named", async () => {
    let answerEnvironments: (answer: typeof environments) => void = () => {};
    const server = fakeServer({
      "GET /projects/checkout/environments": () =>
        new Promise((resolve) => {
          answerEnvironments = resolve;
        }),
      [path]: { status: 200, body: changed, headers: { ETag: '"entry-7"' } },
    });
    renderWithProviders(<ImportProject project="checkout" />, signedInClient());

    await chooseAndCheck();
    await waitFor(() => expect(server.requests.some((r) => r.method === "POST")).toBe(true));
    expect(screen.queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();

    answerEnvironments(environments);
    expect(await screen.findByText(/Without a change request: Production/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled();
  });

  it("renders every warning by its code with its pointer", async () => {
    fakeServer({
      "GET /projects/checkout/environments": environments,
      // Applying an import reads who the member is again; the test does not look at the answer.
      "GET /me": problem(404, "not_found"),
      [path]: {
        status: 200,
        headers: { ETag: '"entry-7"' },
        body: answer({ flags: { created: ["a"], updated: [], deleted: [] } }, [
          {
            code: "owner_replaced",
            pointer: "/flags/0/owner",
            detail: "x",
            params: { email: "olga@example.com" },
          },
          { code: "protection_kept", pointer: "/environments/1", detail: "x" },
        ]),
      },
    });
    renderWithProviders(<ImportProject project="checkout" />, signedInClient());

    await chooseAndCheck();

    const warnings = await screen.findByRole("region", { name: "Warnings" });
    expect(warnings).toHaveTextContent("olga@example.com may not own anything");
    expect(warnings).toHaveTextContent("owner_replaced");
    expect(warnings).toHaveTextContent("/flags/0/owner");
    expect(warnings).toHaveTextContent("keeps its protection");
  });

  it("says Unchanged and leaves Apply disabled when nothing moves", async () => {
    fakeServer({
      "GET /projects/checkout/environments": environments,
      // Applying an import reads who the member is again; the test does not look at the answer.
      "GET /me": problem(404, "not_found"),
      [path]: { status: 200, body: answer(), headers: { ETag: '"entry-7"' } },
    });
    renderWithProviders(<ImportProject project="checkout" />, signedInClient());

    await chooseAndCheck();

    expect(await screen.findByText(/Unchanged/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
  });

  it("applies with the dry run's ETag as If-Match and shows what was done", async () => {
    const server = fakeServer({
      "GET /projects/checkout/environments": environments,
      // Applying an import reads who the member is again; the test does not look at the answer.
      "GET /me": problem(404, "not_found"),
      [path]: (request) =>
        new URL(request.url).searchParams.get("dry_run") === "true"
          ? { status: 200, body: changed, headers: { ETag: '"entry-7"' } }
          : { status: 200, body: { ...changed, dry_run: false } },
    });
    renderWithProviders(<ImportProject project="checkout" />, signedInClient());
    await chooseAndCheck();

    await userEvent.click(await screen.findByRole("button", { name: "Apply" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Imported.");
    const posts = server.requests.filter((r) => r.method === "POST");
    expect(new URL(posts[1]!.url).searchParams.get("dry_run")).toBe("false");
    expect(posts[1]!.headers.get("If-Match")).toBe('"entry-7"');
    // Nothing is held for a reload once the document is applied.
    expect(window.sessionStorage.getItem("flagnetic.import.ada.checkout")).toBeNull();
  });

  it("explains a 412 and offers a new dry run whose ETag the next apply sends", async () => {
    let dryRuns = 0;
    const server = fakeServer({
      "GET /projects/checkout/environments": environments,
      // Applying an import reads who the member is again; the test does not look at the answer.
      "GET /me": problem(404, "not_found"),
      [path]: (request) => {
        if (new URL(request.url).searchParams.get("dry_run") === "true") {
          dryRuns += 1;
          return { status: 200, body: changed, headers: { ETag: `"entry-${dryRuns}"` } };
        }
        return request.headers.get("If-Match") === '"entry-1"'
          ? problem(412, "version_mismatch")
          : { status: 200, body: { ...changed, dry_run: false } };
      },
    });
    renderWithProviders(<ImportProject project="checkout" />, signedInClient());
    await chooseAndCheck();

    await userEvent.click(await screen.findByRole("button", { name: "Apply" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The project changed after this check");
    // The apply of a check the project moved past would only be refused again.
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));

    await userEvent.click(await screen.findByRole("button", { name: "Apply" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Imported.");
    const applies = server.requests.filter(
      (r) => r.method === "POST" && new URL(r.url).searchParams.get("dry_run") === "false",
    );
    expect(applies.map((r) => r.headers.get("If-Match"))).toEqual(['"entry-1"', '"entry-2"']);
  });

  it("shows the server's refusal of the document with the pointer of each fault", async () => {
    fakeServer({
      "GET /projects/checkout/environments": environments,
      // Applying an import reads who the member is again; the test does not look at the answer.
      "GET /me": problem(404, "not_found"),
      [path]: problem(422, "invalid_document", {
        errors: [
          { pointer: "/flags/2/key", code: "invalid_key", detail: "bad", params: {} },
          { pointer: "/environments/0/name", code: "invalid_name", detail: "bad", params: {} },
        ],
      }),
    });
    renderWithProviders(<ImportProject project="checkout" />, signedInClient());

    await chooseAndCheck();

    const faults = await screen.findByRole("list", { name: "Faults in the document" });
    expect(faults).toHaveTextContent("/flags/2/key");
    expect(faults).toHaveTextContent("/environments/0/name");
    expect(screen.queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
  });

  it("refuses a file that is neither JSON nor YAML before sending anything", async () => {
    const server = fakeServer({ "GET /projects/checkout/environments": environments });
    renderWithProviders(<ImportProject project="checkout" />, signedInClient());

    await userEvent.upload(screen.getByLabelText("Project document"), file("notes.txt", "hi"), {
      applyAccept: false,
    });

    expect(await screen.findByText("Choose a .json, .yaml or .yml file.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check what it would change" })).toBeDisabled();
    expect(server.requests.filter((r) => r.method === "POST")).toHaveLength(0);
  });

  it("returns to the review of the kept document after a reload, with a new dry run", async () => {
    const server = fakeServer({
      "GET /projects/checkout/environments": environments,
      // Applying an import reads who the member is again; the test does not look at the answer.
      "GET /me": problem(404, "not_found"),
      [path]: { status: 200, body: changed, headers: { ETag: '"entry-7"' } },
    });
    const first = renderWithProviders(<ImportProject project="checkout" />, signedInClient());
    await chooseAndCheck("checkout.json", '{"schema_version":1}');
    await screen.findByRole("row", { name: /^Flags/ });
    first.unmount();

    renderWithProviders(<ImportProject project="checkout" />, signedInClient());

    await screen.findByRole("row", { name: /^Flags/ });
    const posts = server.requests.filter((r) => r.method === "POST");
    expect(posts).toHaveLength(2);
    expect(posts[1]!.headers.get("Content-Type")).toBe("application/json");
    expect(await posts[1]!.text()).toBe('{"schema_version":1}');
  });

  it("starts at the upload when the document was lost", async () => {
    window.sessionStorage.setItem(
      "flagnetic.import.ada.checkout",
      JSON.stringify({ step: "review" }),
    );
    fakeServer({ "GET /projects/checkout/environments": environments });
    renderWithProviders(<ImportProject project="checkout" />, signedInClient());

    expect(screen.getByLabelText("Project document")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Check what it would change" })).toBeDisabled(),
    );
  });

  it("replaces: sends mode=replace, emphasises what is deleted and keeps the mode across a reload", async () => {
    const replaced = answer({
      segments: { created: [], updated: [], deleted: ["beta"] },
      flags: { created: [], updated: [], deleted: ["old_flag", "older_flag"] },
    });
    const server = fakeServer({
      "GET /projects/checkout/environments": environments,
      // Applying an import reads who the member is again; the test does not look at the answer.
      "GET /me": problem(404, "not_found"),
      [path]: {
        status: 200,
        body: { ...replaced, mode: "replace" },
        headers: { ETag: '"entry-7"' },
      },
    });
    const first = renderWithProviders(<ImportProject project="checkout" />, signedInClient());
    await userEvent.click(screen.getByRole("radio", { name: /^Replace/ }));
    await chooseAndCheck();

    const warning = await screen.findByRole("alert");
    expect(warning).toHaveTextContent("This import deletes 3 entities from the project");
    const request = server.requests.find((r) => r.method === "POST")!;
    expect(new URL(request.url).searchParams.get("mode")).toBe("replace");
    expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled();
    first.unmount();

    renderWithProviders(<ImportProject project="checkout" />, signedInClient());
    await screen.findByRole("alert");
    const posts = server.requests.filter((r) => r.method === "POST");
    expect(new URL(posts[1]!.url).searchParams.get("mode")).toBe("replace");
  });

  it("lists every reference of an in_use refusal, SDK keys included", async () => {
    fakeServer({
      "GET /projects/checkout/environments": environments,
      // Applying an import reads who the member is again; the test does not look at the answer.
      "GET /me": problem(404, "not_found"),
      [path]: problem(409, "in_use", {
        references: [
          { kind: "segment", key: "beta", environment: "production" },
          { kind: "sdk_key", key: "0192a000-0000-7000-8000-000000000009", environment: "staging" },
          { kind: "experiment", key: "pricing", environment: null },
        ],
      }),
    });
    renderWithProviders(<ImportProject project="checkout" />, signedInClient());
    await userEvent.click(screen.getByRole("radio", { name: /^Replace/ }));

    await chooseAndCheck();

    const references = await screen.findByRole("list", { name: "Still in use by" });
    expect(references).toHaveTextContent("the segment beta in production");
    expect(references).toHaveTextContent(
      "the SDK key 0192a000-0000-7000-8000-000000000009 in staging",
    );
    expect(references).toHaveTextContent("the experiment pricing");
    expect(screen.queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
  });

  it("checks again in the other mode when the mode changes during the review", async () => {
    const server = fakeServer({
      "GET /projects/checkout/environments": environments,
      [path]: { status: 200, body: changed, headers: { ETag: '"entry-7"' } },
    });
    renderWithProviders(<ImportProject project="checkout" />, signedInClient());
    await chooseAndCheck();
    await screen.findByRole("row", { name: /^Flags/ });

    await userEvent.click(screen.getByRole("radio", { name: /^Replace/ }));

    await waitFor(() => {
      const posts = server.requests.filter((r) => r.method === "POST");
      expect(posts.map((r) => new URL(r.url).searchParams.get("mode"))).toEqual([
        "merge",
        "replace",
      ]);
    });
    expect(screen.getByRole("radio", { name: /^Replace/ })).toBeChecked();
    // The review stays open on the same document.
    expect(screen.getByRole("button", { name: "Choose another file" })).toBeInTheDocument();
  });

  it("holds the mode while an apply is under way", async () => {
    let finish: (answer: { status: number; body: ImportResult }) => void = () => undefined;
    fakeServer({
      "GET /projects/checkout/environments": environments,
      "GET /me": problem(404, "not_found"),
      [path]: (request) =>
        new URL(request.url).searchParams.get("dry_run") === "true"
          ? { status: 200, body: changed, headers: { ETag: '"entry-7"' } }
          : new Promise((resolve) => {
              finish = resolve;
            }),
    });
    renderWithProviders(<ImportProject project="checkout" />, signedInClient());
    await chooseAndCheck();
    await screen.findByRole("row", { name: /^Flags/ });

    await userEvent.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() => expect(screen.getByRole("radio", { name: /^Replace/ })).toBeDisabled());
    expect(screen.getByRole("radio", { name: /^Merge/ })).toBeDisabled();
    finish({ status: 200, body: answer(changed.changes, [], false) });
    expect(await screen.findByRole("status")).toHaveTextContent("Imported.");
  });
});
