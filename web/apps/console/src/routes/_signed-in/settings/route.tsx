import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Outlet } from "@tanstack/react-router";

import { PersonalHeader } from "@/components/personal-header";
import { Page } from "@/components/ui/page";
import { TabLinks } from "@/components/ui/tabs";
import { meQuery } from "@/lib/queries";

/**
 * The member's own account: who they are, how they sign in, and their
 * tokens, one page whose tabs are its screens.
 */
export const Route = createFileRoute("/_signed-in/settings")({
  staticData: { crumb: msg`Personal settings` },
  component: PersonalSettings,
});

function PersonalSettings() {
  const { t } = useLingui();
  const { data: me } = useSuspenseQuery(meQuery);
  return (
    <Page>
      <PersonalHeader me={me} />
      <TabLinks
        label={t`Personal settings`}
        links={[
          { to: "/settings/profile", label: t`Profile` },
          { to: "/settings/sign-in-methods", label: t`Sign-in methods` },
          { to: "/settings/sessions", label: t`Sessions` },
          { to: "/settings/tokens", label: t`API tokens` },
        ]}
      />
      <Outlet />
    </Page>
  );
}
