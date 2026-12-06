import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { opensRow } from "@/components/ui/row-open";
import type { WebhookScope } from "@/lib/webhooks";

/** The link to one subscription's page, in the project's settings or the instance area. */
export function WebhookLink({
  scope,
  webhook,
  className,
  children,
}: {
  scope: WebhookScope;
  webhook: string;
  className?: string;
  children: ReactNode;
}) {
  return scope === "instance" ? (
    <Link {...opensRow} to="/admin/webhooks/$webhook" params={{ webhook }} className={className}>
      {children}
    </Link>
  ) : (
    <Link
      {...opensRow}
      to="/projects/$project/webhooks/$webhook"
      params={{ project: scope.project, webhook }}
      className={className}
    >
      {children}
    </Link>
  );
}

/** Opens one subscription's page or its delivery log, or the list they are all in. */
export function useWebhookNavigation(scope: WebhookScope) {
  const navigate = useNavigate();
  return {
    open: (webhook: string) =>
      void (scope === "instance"
        ? navigate({ to: "/admin/webhooks/$webhook", params: { webhook } })
        : navigate({
            to: "/projects/$project/webhooks/$webhook",
            params: { project: scope.project, webhook },
          })),
    deliveries: (webhook: string) =>
      void (scope === "instance"
        ? navigate({ to: "/admin/webhooks/$webhook/deliveries", params: { webhook } })
        : navigate({
            to: "/projects/$project/webhooks/$webhook/deliveries",
            params: { project: scope.project, webhook },
          })),
    list: () =>
      void (scope === "instance"
        ? navigate({ to: "/admin/webhooks" })
        : navigate({ to: "/projects/$project/webhooks", params: { project: scope.project } })),
  };
}
