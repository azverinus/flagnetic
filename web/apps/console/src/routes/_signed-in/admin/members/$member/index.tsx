import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * The tab an address written before the tabs were routes named in its
 * `tab` parameter, by the route that is that tab now.
 */
const tabs = {
  sessions: "/admin/members/$member/sessions",
  tokens: "/admin/members/$member/api-tokens",
  identities: "/admin/members/$member/sign-in-methods",
} as const;

/**
 * A member's page opens on their sessions, or on the tab an older address
 * names in its `tab` parameter, so a link written before keeps its way.
 */
export const Route = createFileRoute("/_signed-in/admin/members/$member/")({
  validateSearch: (search: Record<string, unknown>): { tab?: string } =>
    typeof search.tab === "string" ? { tab: search.tab } : {},
  beforeLoad: ({ params, search }) => {
    const to = tabs[search.tab as keyof typeof tabs] ?? tabs.sessions;
    throw redirect({ to, params, replace: true });
  },
});
