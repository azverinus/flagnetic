import { CircleAlertIcon, InfoIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

/** A notice above the ways to sign in: why the last one did not work, or what is going on. */
export function SignedOutNotice({
  tone = "info",
  id,
  title,
  children,
}: {
  tone?: "info" | "error";
  id?: string;
  /** What happened, when the text under it says what to do. */
  title?: ReactNode;
  children: ReactNode;
}) {
  const failed = tone === "error";
  const Icon = failed ? CircleAlertIcon : InfoIcon;
  return (
    <div
      id={id}
      role={failed ? "alert" : "status"}
      className={cn(
        "flex items-start gap-2 rounded-md border p-3 text-sm",
        failed ? "border-destructive/40 bg-destructive/5" : "bg-muted",
      )}
    >
      <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", failed && "text-destructive")} />
      <div className="min-w-0 flex-1">
        {title ? <p className="font-medium">{title}</p> : null}
        <p>{children}</p>
      </div>
    </div>
  );
}
