import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Outlet } from "@tanstack/react-router";
import { useState } from "react";

import { projectSettingsArea } from "@/components/area-screens";
import {
  AttributeForm,
  NewAttributeButton,
  NewAttributeContext,
} from "@/components/attribute-form";
import { Dialog } from "@/components/ui/dialog";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { TabLinks } from "@/components/ui/tabs";
import { attributesQuery, discoveredAttributesQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

/**
 * A project's attributes: the declared ones and the ones SDKs sent that
 * nobody declared, each list a tab with an address of its own.
 */
export const Route = createFileRoute("/_signed-in/projects/$project/attributes")({
  staticData: {
    crumb: msg`Attributes`,
    area: projectSettingsArea,
  },
  loader: ({ context, params: { project } }) =>
    readAhead(context, (read) => [
      read(attributesQuery(project)),
      read(discoveredAttributesQuery(project)),
    ]),
  component: Attributes,
});

function Attributes() {
  const { t } = useLingui();
  const { project } = Route.useParams();
  const attributes = useQuery(attributesQuery(project));
  const discovered = useQuery(discoveredAttributesQuery(project));
  const [creating, setCreating] = useState(false);

  return (
    <NewAttributeContext.Provider value={() => setCreating(true)}>
      <Page>
        <PageHeader
          title={t`Attributes`}
          description={
            <Trans>The typed values a context carries, which rules and segments compare.</Trans>
          }
          // An empty list offers it in its empty state instead.
          actions={(attributes.data?.length ?? 0) > 0 ? <NewAttributeButton /> : undefined}
        />
        <TabLinks
          label={t`Attribute lists`}
          links={[
            {
              to: "/projects/$project/attributes/declared",
              params: { project },
              label: t`Declared`,
            },
            {
              to: "/projects/$project/attributes/discovered",
              params: { project },
              label: t`Discovered`,
              count: discovered.data?.length,
            },
          ]}
        />
        <Outlet />
        <Dialog open={creating} onOpenChange={setCreating} title={t`New attribute`}>
          <AttributeForm project={project} onDone={() => setCreating(false)} />
        </Dialog>
      </Page>
    </NewAttributeContext.Provider>
  );
}
