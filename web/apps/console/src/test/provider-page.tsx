import type { AuthProvider, ExperimentalFeatureName, GroupMapping } from "@flagnetic/api";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { AuthProviderScreen } from "@/components/auth-provider-detail";
import { meQuery } from "@/lib/queries";

import { fakeServer } from "./fake-server";
import { renderWithRouter, signedInClient } from "./render";

const everyFeature: ExperimentalFeatureName[] = [
  "passkeys",
  "github",
  "google",
  "yandex",
  "oauth2",
];

/**
 * Opens a provider's page on a fake API that holds the provider, and that a
 * PATCH changes: the answer is what was there with what was sent over it,
 * one version on, no longer missing what was sent.
 */
export async function openProviderPage(
  provider: AuthProvider,
  {
    features = everyFeature,
    mappings = [],
    routes = {},
    test,
  }: {
    features?: ExperimentalFeatureName[];
    mappings?: GroupMapping[];
    routes?: Parameters<typeof fakeServer>[0];
    /** The test sign-in the browser came back from. */
    test?: string;
  } = {},
) {
  const at = `/instance/auth-providers/${provider.slug}`;
  const held = { provider };
  const sent: unknown[] = [];
  const signedIn = signedInClient("ada", { experimental_features: features });
  const server = fakeServer({
    // Read again after a save that may have changed what the caller may do.
    "GET /me": () => ({ status: 200, body: signedIn.getQueryData(meQuery.queryKey) }),
    [`GET ${at}`]: () => ({ status: 200, body: held.provider }),
    [`PATCH ${at}`]: async (request: Request) => {
      const { client_secret: secret, ...patch } =
        (await request.json()) as Partial<AuthProvider> & {
          client_secret?: string;
        };
      sent.push(secret === undefined ? patch : { ...patch, client_secret: secret });
      const { missing, client_secret_set: hadSecret } = held.provider;
      const left = missing.filter(
        (field) => !(field in patch) && !(field === "client_secret" && secret !== undefined),
      );
      held.provider = {
        ...held.provider,
        ...patch,
        client_secret_set: hadSecret || secret !== undefined,
        missing: left,
        complete: left.length === 0,
        version: held.provider.version + 1,
      };
      return { status: 200, body: held.provider };
    },
    [`GET ${at}/group-mappings`]: {
      status: 200,
      body: { items: mappings },
      headers: { ETag: '"1"' },
    },
    [`GET ${at}/scim-groups`]: { status: 200, body: { items: [] } },
    "GET /projects": {
      status: 200,
      body: {
        items: [
          {
            id: "p1",
            key: "checkout",
            name: "Checkout",
            description: "",
            member_count: 2,
            flag_count: 0,
            environment_count: 3,
            version: 1,
          },
          {
            id: "p2",
            key: "search",
            name: "Search",
            description: "",
            member_count: 1,
            flag_count: 0,
            environment_count: 3,
            version: 1,
          },
        ],
      },
    },
    "GET /roles": {
      status: 200,
      body: {
        items: ["owner", "developer", "viewer"].map((name) => ({
          name,
          permissions: ["project.read"],
        })),
      },
    },
    ...routes,
  });
  const user = userEvent.setup();
  /** Where the page sent the browser, which a test cannot follow. */
  const left: string[] = [];
  function ProviderPage() {
    const [tested, setTested] = useState(test);
    return (
      <AuthProviderScreen
        slug={provider.slug}
        test={tested}
        onTestOutdated={() => setTested(undefined)}
        leave={(url) => left.push(url)}
      />
    );
  }
  const rendered = await renderWithRouter(() => <ProviderPage />, "/", signedIn);
  await screen.findByRole("heading", { level: 1 });
  return { ...rendered, user, server, sent, held, left };
}

/** The button that folds and unfolds a step, by the step's title. */
export const stepHeading = (title: string | RegExp) => screen.getByRole("button", { name: title });

/** The step itself, with whatever it shows. */
export const step = (title: string | RegExp) => screen.getByRole("region", { name: title });
