import { Trans } from "@lingui/react/macro";
import { type ReactNode, useId } from "react";

import { Card, CardContent, CardHeader } from "@/components/ui/card";

/**
 * The card of an object's destructive actions, last on its settings: each
 * a `DangerZoneRow` with what it does and an outlined destructive button.
 */
export function DangerZone({
  title,
  children,
}: {
  /** "Danger zone" unless the page names it otherwise. */
  title?: ReactNode;
  children: ReactNode;
}) {
  const heading = useId();
  return (
    <Card aria-labelledby={heading} className="border-destructive/40">
      <CardHeader titleId={heading} title={title ?? <Trans>Danger zone</Trans>} />
      <CardContent>
        <ul className="flex flex-col divide-y">{children}</ul>
      </CardContent>
    </Card>
  );
}

/** One destructive action: what it does and what follows, then its button. */
export function DangerZoneRow({
  title,
  description,
  action,
}: {
  title: ReactNode;
  description: ReactNode;
  /** An outlined destructive button (`variant="destructive"`) that asks before it acts. */
  action: ReactNode;
}) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-4 text-sm first:pt-0 last:pb-0">
      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-0.5">
        <p className="font-medium">{title}</p>
        <p className="text-muted-foreground">{description}</p>
      </div>
      <div className="shrink-0">{action}</div>
    </li>
  );
}
