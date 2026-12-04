import type { MemberStatus } from "@flagnetic/api";
import { useLingui } from "@lingui/react/macro";

import { Badge } from "@/components/ui/badge";
import { memberStatusName } from "@/lib/members";

/**
 * A member's status in a row or a header: an active member's is plain
 * text, the usual case; an invited or deactivated member's is a badge, so
 * the exceptions stand out in a long list.
 */
export function MemberStatusBadge({ status }: { status: MemberStatus }) {
  const { i18n } = useLingui();
  const name = memberStatusName(i18n, status);
  return status === "active" ? <span>{name}</span> : <Badge variant="muted">{name}</Badge>;
}
