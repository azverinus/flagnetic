import type { FirebaseImportResult, ImportKindChanges } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { fakeServer, problem } from "@/test/fake-server";
import { activateForTests, renderWithRouter, signedInClient } from "@/test/render";

import { FirebaseWizard } from "./firebase-wizard";

const none: ImportKindChanges = { created: [], updated: [], deleted: [] };

const template = {
  conditions: [
    { name: "android_old", expression: "device.os == 'android'" },
    { name: "launch_day", expression: "dateTime >= dateTime('2026-10-01T00:00:00')" },
  ],
  parameters: {
    new_matching: {
      valueType: "BOOLEAN",
      defaultValue: { value: "false" },
      conditionalValues: { android_old: { value: "true" }, launch_day: { value: "true" } },
    },
    banner_text: { defaultValue: { value: "Hello" } },
  },
  parameterGroups: {
    Onboarding: {
      parameters: { onboarding_steps: { valueType: "NUMBER", defaultValue: { value: "3" } } },
    },
  },
};

function answer(dryRun: boolean, keys: string[]): FirebaseImportResult {
  return {
    project: { key: "mobile", name: "Mobile", description: "" },
    mode: "merge",
    source: "firebase",
    dry_run: dryRun,
    changes: {
      environments: none,
      unit_types: none,
      attributes: { created: ["platform_x"], updated: [], deleted: [] },
      segments: none,
      flags: { created: keys, updated: [], deleted: [] },
      experiments: none,
    },
    warnings: [
      {
        code: "condition_skipped",
        pointer: "/parameters/new_matching/conditionalValues/launch_day",
        detail: "server words",
        params: { parameter: "new_matching", condition: "launch_day", reason: "dateTime" },
      },
    ],
    attributes: [{ key: "platform_x", type: "string" }],
    flags: keys.map((key) => ({
      key,
      type: key === "new_matching" ? "boolean" : key === "onboarding_steps" ? "number" : "string",
      description: "",
      tags: key === "onboarding_steps" ? ["Onboarding"] : [],
      variations: [],
      on: true,
      off_variation: "a",
      fallthrough: "a",
      rules:
        key === "new_matching"
          ? [
              {
                id: "r1",
                description: 'Firebase condition "android_old"',
                conditions: [
                  { kind: "attribute", attribute: "platform", op: "eq", value: "android" },
                ],
                serve: { kind: "variation", variation: "true" },
              },
            ]
          : [],
    })),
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
const unitTypes = {
  status: 200,
  body: { items: [{ key: "user" }, { key: "anonymous" }] },
};

const path = "POST /projects/mobile/import/firebase";

function sentKeys(request: Request) {
  return request
    .clone()
    .text()
    .then((text) => {
      const sent = JSON.parse(text) as typeof template;
      return [
        ...Object.keys(sent.parameters),
        ...Object.values(sent.parameterGroups ?? {}).flatMap((group) =>
          Object.keys(group.parameters),
        ),
      ];
    });
}

beforeEach(() => {
  activateForTests("en");
  window.sessionStorage.clear();
});

async function upload(text = JSON.stringify(template), name = "remoteconfig.json") {
  await userEvent.upload(screen.getByLabelText("Remote Config template"), new File([text], name));
  await userEvent.click(screen.getByRole("button", { name: "Continue" }));
}

function routes(extra: Record<string, never> = {}) {
  return {
    "GET /projects/mobile/environments": environments,
    "GET /projects/mobile/unit-types": unitTypes,
    // Applying an import reads who the member is again; the test does not look at the answer.
    "GET /me": problem(404, "not_found"),
    ...extra,
  };
}

describe("the Firebase wizard", () => {
  it("lists the parameters as flags and maps each condition", async () => {
    fakeServer({
      ...routes(),
      [path]: {
        status: 200,
        body: answer(true, ["new_matching", "banner_text", "onboarding_steps"]),
        headers: { ETag: '"e1"' },
      },
    });
    await renderWithRouter(() => <FirebaseWizard project="mobile" />, "/", signedInClient());

    await upload();

    const table = await screen.findByRole("table", { name: "The parameters of the template" });
    const row = within(table).getByRole("row", { name: /onboarding_steps/ });
    expect(row).toHaveTextContent("Number");
    expect(row).toHaveTextContent("Onboarding");
    expect(within(table).getByRole("row", { name: /new_matching/ })).toHaveTextContent(
      "android_old, launch_day",
    );
    const mapping = await screen.findByRole("table", { name: "Condition mapping" });
    expect(within(mapping).getByRole("row", { name: /^android_old/ })).toHaveTextContent(
      "platform equals android",
    );
    const skipped = screen.getByRole("region", { name: "Conditions that are skipped" });
    expect(skipped).toHaveTextContent("launch_day is skipped for new_matching");
  });

  it("reads the mapping against the default unit type and the first environment", async () => {
    const server = fakeServer({
      ...routes(),
      [path]: { status: 200, body: answer(true, ["new_matching"]), headers: { ETag: '"e1"' } },
    });
    await renderWithRouter(() => <FirebaseWizard project="mobile" />, "/", signedInClient());

    await upload();
    await screen.findByRole("table", { name: "Condition mapping" });

    const url = new URL(server.requests.find((r) => r.method === "POST")!.url);
    expect(url.searchParams.get("environment")).toBe("development");
    expect(url.searchParams.get("unit_type")).toBe("anonymous");
    expect(url.searchParams.get("dry_run")).toBe("true");
  });

  it("prunes the deselected parameters from the dry run and the apply, and sends the ETag", async () => {
    const server = fakeServer({
      ...routes(),
      [path]: (request) => {
        const dryRun = new URL(request.url).searchParams.get("dry_run") === "true";
        return {
          status: 200,
          body: answer(dryRun, ["new_matching", "onboarding_steps"]),
          headers: dryRun ? { ETag: '"e7"' } : ({} as Record<string, string>),
        };
      },
    });
    await renderWithRouter(() => <FirebaseWizard project="mobile" />, "/", signedInClient());

    await upload();
    await userEvent.click(await screen.findByLabelText("Include banner_text"));
    await userEvent.click(screen.getByRole("button", { name: "Continue with 2 parameters" }));
    await userEvent.click(screen.getByRole("combobox", { name: "Environment" }));
    await userEvent.click(screen.getByRole("option", { name: /Production/ }));
    await userEvent.click(screen.getByRole("button", { name: "Preview the import" }));

    const step = await screen.findByRole("region", { name: "Flags and rules" });
    const flags = within(step).getByRole("table", { name: "The flags the import makes" });
    expect(within(flags).getByText("onboarding_steps")).toBeInTheDocument();
    // Beside the flags, what the import does kind by kind.
    const changes = within(step).getByRole("table", { name: "What the import would change" });
    expect(within(changes).getByRole("row", { name: /^Flags/ })).toHaveTextContent(
      "onboarding_steps",
    );
    expect(within(changes).getByRole("row", { name: /^Attributes/ })).toHaveTextContent(
      "platform_x",
    );
    expect(screen.getByRole("region", { name: "Attributes to declare" })).toHaveTextContent(
      "platform_x",
    );
    expect(screen.getByRole("region", { name: "Warnings" })).toHaveTextContent("launch_day");
    expect(screen.getByText(/Without a change request: Production/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Apply" }));

    await screen.findByRole("status");
    const posts = server.requests.filter((r) => r.method === "POST");
    const preview = posts.at(-2)!;
    const apply = posts.at(-1)!;
    expect(await sentKeys(preview)).toEqual(["new_matching", "onboarding_steps"]);
    expect(await sentKeys(apply)).toEqual(["new_matching", "onboarding_steps"]);
    expect(new URL(apply.url).searchParams.get("dry_run")).toBe("false");
    expect(new URL(apply.url).searchParams.get("environment")).toBe("production");
    expect(apply.headers.get("If-Match")).toBe('"e7"');
    expect(apply.headers.get("Content-Type")).toBe("application/json");
  });

  it("tells a created flag from an updated one and one the project already holds, with what everyone else gets", async () => {
    const body = answer(true, ["new_matching", "banner_text", "onboarding_steps"]);
    body.changes.flags = {
      created: ["new_matching"],
      updated: [
        { key: "onboarding_steps", patch: [{ op: "replace", path: "/fallthrough", value: "a" }] },
      ],
      deleted: [],
    };
    fakeServer({ ...routes(), [path]: { status: 200, body, headers: { ETag: '"e1"' } } });
    await renderWithRouter(() => <FirebaseWizard project="mobile" />, "/", signedInClient());

    await upload();
    await userEvent.click(
      await screen.findByRole("button", { name: "Continue with 3 parameters" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Preview the import" }));

    const flags = await screen.findByRole("table", { name: "The flags the import makes" });
    const created = within(flags).getByRole("row", { name: /new_matching/ });
    expect(created).toHaveTextContent("Created");
    expect(created).toHaveTextContent("Then everyone gets a.");
    expect(within(flags).getByRole("row", { name: /onboarding_steps/ })).toHaveTextContent(
      "Updated",
    );
    const held = within(flags).getByRole("row", { name: /banner_text/ });
    expect(held).toHaveTextContent("Unchanged");
    expect(held).toHaveTextContent("No rules; everyone gets a.");
  });

  it("lands on links to the flags the import created", async () => {
    fakeServer({
      ...routes(),
      [path]: (request) => {
        const dryRun = new URL(request.url).searchParams.get("dry_run") === "true";
        return { status: 200, body: answer(dryRun, ["new_matching"]), headers: { ETag: '"e1"' } };
      },
    });
    await renderWithRouter(() => <FirebaseWizard project="mobile" />, "/", signedInClient());
    await upload();
    await userEvent.click(await screen.findByRole("button", { name: /^Continue with/ }));
    await userEvent.click(screen.getByRole("button", { name: "Preview the import" }));
    await userEvent.click(await screen.findByRole("button", { name: "Apply" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Imported into Development.");
    const link = screen.getByRole("link", { name: "new_matching" });
    expect(link).toHaveAttribute(
      "href",
      expect.stringContaining("/projects/mobile/flags/new_matching"),
    );
    expect(screen.getByRole("region", { name: "Warnings" })).toBeInTheDocument();
  });

  it("explains a project that moved and offers a new dry run", async () => {
    let applies = 0;
    fakeServer({
      ...routes(),
      [path]: (request) => {
        const dryRun = new URL(request.url).searchParams.get("dry_run") === "true";
        if (dryRun) {
          return { status: 200, body: answer(true, ["banner_text"]), headers: { ETag: '"e1"' } };
        }
        applies += 1;
        return applies === 1
          ? problem(412, "version_mismatch")
          : { status: 200, body: answer(false, ["banner_text"]) };
      },
    });
    await renderWithRouter(() => <FirebaseWizard project="mobile" />, "/", signedInClient());
    await upload();
    await userEvent.click(await screen.findByRole("button", { name: /^Continue with/ }));
    await userEvent.click(screen.getByRole("button", { name: "Preview the import" }));
    await userEvent.click(await screen.findByRole("button", { name: "Apply" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The project changed after this check");
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Imported into");
  });

  it("shows the faults the server found in the template, and goes on without the parameter at fault", async () => {
    const server = fakeServer({
      ...routes(),
      [path]: async (request) =>
        (await sentKeys(request)).includes("new_matching")
          ? problem(422, "invalid_document", {
              errors: [
                {
                  pointer: "/parameters/new_matching/valueType",
                  code: "invalid_value_type",
                  detail: "valueType is one of STRING, BOOLEAN, NUMBER and JSON",
                },
              ],
            })
          : { status: 200, body: answer(true, ["banner_text"]), headers: { ETag: '"e1"' } },
    });
    await renderWithRouter(() => <FirebaseWizard project="mobile" />, "/", signedInClient());

    await upload();

    const faults = await screen.findByRole("list", { name: "Faults in the document" });
    expect(faults).toHaveTextContent("/parameters/new_matching/valueType");
    await userEvent.click(screen.getByLabelText("Include new_matching"));
    await userEvent.click(screen.getByRole("button", { name: "Continue with 2 parameters" }));
    await userEvent.click(screen.getByRole("button", { name: "Preview the import" }));

    expect(await screen.findByRole("button", { name: "Apply" })).toBeEnabled();
    const preview = server.requests.filter((r) => r.method === "POST").at(-1)!;
    expect(await sentKeys(preview)).toEqual(["banner_text", "onboarding_steps"]);
  });

  it("says why it cannot go on when the project's environments cannot be read", async () => {
    fakeServer({
      "GET /projects/mobile/environments": problem(500, "internal"),
      "GET /projects/mobile/unit-types": unitTypes,
    });
    await renderWithRouter(() => <FirebaseWizard project="mobile" />, "/", signedInClient());

    await upload();

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText(/Loading the project's environments/)).toBeNull();
  });

  it("says the project needs a unit type when it has none", async () => {
    fakeServer({
      ...routes(),
      "GET /projects/mobile/unit-types": { status: 200, body: { items: [] } },
    });
    await renderWithRouter(() => <FirebaseWizard project="mobile" />, "/", signedInClient());

    await upload();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The project needs an environment and a unit type",
    );
  });

  it("falls back to the defaults when a stored environment or unit type is gone", async () => {
    const server = fakeServer({
      ...routes(),
      [path]: { status: 200, body: answer(true, ["new_matching"]), headers: { ETag: '"e1"' } },
    });
    window.sessionStorage.setItem(
      "flagnetic.import-firebase.ada.mobile",
      JSON.stringify({
        step: "parameters",
        fileName: "remoteconfig.json",
        text: JSON.stringify(template),
        environment: "staging",
        unitType: "device",
      }),
    );

    await renderWithRouter(() => <FirebaseWizard project="mobile" />, "/", signedInClient());
    await screen.findByRole("table", { name: "Condition mapping" });

    const url = new URL(server.requests.find((r) => r.method === "POST")!.url);
    expect(url.searchParams.get("environment")).toBe("development");
    expect(url.searchParams.get("unit_type")).toBe("anonymous");
  });

  it("refuses a file that is not a template before going on", async () => {
    fakeServer(routes());
    await renderWithRouter(() => <FirebaseWizard project="mobile" />, "/", signedInClient());

    await userEvent.upload(
      screen.getByLabelText("Remote Config template"),
      new File(["parameters: {}"], "t.json"),
    );

    expect(await screen.findByText(/The file is not JSON/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  });

  it("says so when the browser cannot read the chosen file", async () => {
    fakeServer(routes());
    await renderWithRouter(() => <FirebaseWizard project="mobile" />, "/", signedInClient());
    const file = new File(["{}"], "t.json");
    file.text = () => Promise.reject(new Error("gone"));

    await userEvent.upload(screen.getByLabelText("Remote Config template"), file);

    expect(await screen.findByText("The browser could not read the file.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  });

  it("resumes on the step it was on after a reload, with the deselected parameters", async () => {
    fakeServer({
      ...routes(),
      [path]: { status: 200, body: answer(true, ["new_matching"]), headers: { ETag: '"e1"' } },
    });
    window.sessionStorage.setItem(
      "flagnetic.import-firebase.ada.mobile",
      JSON.stringify({
        step: "parameters",
        fileName: "remoteconfig.json",
        text: JSON.stringify(template),
        excluded: ["banner_text"],
      }),
    );

    await renderWithRouter(() => <FirebaseWizard project="mobile" />, "/", signedInClient());

    expect(await screen.findByLabelText("Include banner_text")).not.toBeChecked();
    expect(screen.getByLabelText("Include new_matching")).toBeChecked();
  });

  it("returns to the upload when the template was lost", async () => {
    fakeServer(routes());
    window.sessionStorage.setItem(
      "flagnetic.import-firebase.ada.mobile",
      JSON.stringify({ step: "preview" }),
    );

    await renderWithRouter(() => <FirebaseWizard project="mobile" />, "/", signedInClient());

    expect(screen.getByLabelText("Remote Config template")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Apply" })).toBeNull());
  });
});
