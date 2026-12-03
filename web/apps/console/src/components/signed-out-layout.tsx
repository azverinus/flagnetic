import { Trans } from "@lingui/react/macro";
import { FlagIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

/**
 * The page of someone not signed in yet, signing in, resetting a password
 * or accepting an invitation, with nothing of the console around it. From
 * 768 px the screen is split: a muted panel with the product's name and
 * what it is, and the form centred on the other half. Narrower, the panel
 * is a strip with the name above the form, so the form keeps the width.
 */
export function SignedOutLayout({
  size = "sm",
  children,
}: {
  /** "sm" for a form of a few fields, "md" for a page with more to read. */
  size?: "sm" | "md";
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col bg-background md:grid md:grid-cols-2">
      <header className="flex flex-col gap-6 border-b bg-muted px-4 py-3 md:border-b-0 md:p-10 dark:md:border-r">
        <div className="flex items-center gap-3 text-lg font-medium">
          <span
            aria-hidden
            className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background"
          >
            <FlagIcon className="size-4" />
          </span>
          Flagnetic
        </div>
        <p className="hidden max-w-md text-lg/7 md:mt-auto md:block">
          <Trans>
            Feature flags and experiments on your own server. One binary, and PostgreSQL is the
            only dependency.
          </Trans>
        </p>
      </header>
      <main className="flex flex-1 flex-col justify-center px-4 py-8 md:p-8">
        <div
          className={cn(
            "mx-auto flex w-full flex-col gap-6",
            size === "sm" ? "max-w-sm" : "max-w-md",
          )}
        >
          {children}
        </div>
      </main>
    </div>
  );
}
