import type { AuthProviderKind } from "@flagnetic/api";
import { KeyRoundIcon, ShieldCheckIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";

/**
 * A way in through an auth provider: a full-width outlined link to the
 * provider's sign-in, with an icon of the provider's kind (a key for OpenID
 * Connect, a shield for SAML) so a member who knows which their organization
 * uses finds it at a glance. The icon is decoration: the button's name is
 * its text alone.
 */
export function ProviderButton({
  kind,
  href,
  children,
}: {
  kind: AuthProviderKind;
  href: string;
  children: ReactNode;
}) {
  const Icon = kind === "saml" ? ShieldCheckIcon : KeyRoundIcon;
  return (
    <Button variant="outline" className="w-full" asChild>
      <a href={href}>
        <Icon aria-hidden data-kind={kind} />
        {children}
      </a>
    </Button>
  );
}
