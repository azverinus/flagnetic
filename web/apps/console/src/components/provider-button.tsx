import type { AuthProviderIcon } from "@flagnetic/api";
import type { ReactNode } from "react";

import { ProviderIcon } from "@/components/provider-icon";
import { Button } from "@/components/ui/button";

/**
 * A way in through an auth provider: a full-width outlined link to the
 * provider's sign-in, with the provider's mark, so a member finds the one
 * their organization uses at a glance. The mark is decoration: the button's
 * name is its text alone.
 */
export function ProviderButton({
  icon,
  href,
  onClick,
  children,
}: {
  icon: AuthProviderIcon;
  href: string;
  /** Called as the link is followed, before the browser leaves for the provider. */
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <Button variant="outline" className="w-full" asChild>
      <a href={href} onClick={onClick}>
        <ProviderIcon icon={icon} />
        {children}
      </a>
    </Button>
  );
}
