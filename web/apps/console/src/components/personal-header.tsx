import type { Me } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";

import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";

/**
 * The head of the personal settings: whose settings they are, by name and
 * email, and whether that member administers the instance, which widens
 * the scopes their API tokens may carry.
 */
export function PersonalHeader({ me }: { me: Me }) {
  const { t } = useLingui();
  const member = me.member;
  return (
    <PageHeader
      title={t`Personal settings`}
      meta={[
        member?.display_name,
        member?.email,
        member?.instance_admin ? (
          <Badge variant="muted">
            <Trans>Instance admin</Trans>
          </Badge>
        ) : null,
      ]}
    />
  );
}
