import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "./styles.css";

import { activateLocale } from "./i18n/i18n";
import { instanceDefaultLocale, resolveLocale, storedLocale } from "./i18n/locale";
import { configureClient } from "./lib/http";
import { createQueryClient } from "./lib/query-client";
import { stringifySearch } from "./lib/search-params";
import { listenForSessionChange, onSessionChangedElsewhere, onSessionEnded } from "./lib/signed-in";
import { applyTheme, readTheme } from "./lib/theme";
import { loadTypefaces } from "./lib/typefaces";
import { routeTree } from "./routeTree.gen";

const queryClient = createQueryClient(i18n);

const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: "intent",
  // A route's loader only fills the query cache, which knows what is stale.
  defaultPreloadStaleTime: 0,
  scrollRestoration: true,
  stringifySearch,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

configureClient(
  onSessionEnded(
    queryClient,
    () => router.state.location,
    (search) => void router.navigate({ to: "/sign-in", search }),
  ),
);

// A member signing in or out in another tab changes the session this tab shares.
listenForSessionChange(
  onSessionChangedElsewhere(
    queryClient,
    () => router.state.location,
    (search) => void router.navigate({ to: "/sign-in", search }),
    () => void router.invalidate(),
  ),
);

async function start() {
  applyTheme(readTheme());
  await Promise.all([
    activateLocale(
      resolveLocale({
        stored: storedLocale(),
        browser: navigator.languages,
        instanceDefault: instanceDefaultLocale(),
      }),
    ),
    loadTypefaces(),
  ]);
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <I18nProvider i18n={i18n}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nProvider>
    </StrictMode>,
  );
}

void start();
