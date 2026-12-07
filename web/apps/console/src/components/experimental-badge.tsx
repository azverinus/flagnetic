import { Trans } from "@lingui/react/macro";

import { Badge } from "@/components/ui/badge";

/**
 * Marks what belongs to an experimental feature, beside its name. It says
 * nothing about an experiment, and is never shortened to the word.
 */
export function ExperimentalBadge() {
  return (
    <Badge variant="muted">
      <Trans>Experimental</Trans>
    </Badge>
  );
}
