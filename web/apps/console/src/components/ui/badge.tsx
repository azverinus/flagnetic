import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";

import { cn } from "@/lib/cn";

const badge = cva("rounded-sm border px-1.5 py-0.5 text-xs whitespace-nowrap", {
  variants: {
    variant: {
      /** Something to notice about a row, such as the device in use. */
      default: "border-primary/40 text-primary-ink",
      /** A plain fact about a row, such as a standard attribute. */
      muted: "text-muted-foreground",
      /** Something that still needs attention, such as a setup with a part missing. */
      warning: "border-state-risk/45 text-state-risk",
      /** Something that went wrong, such as a delivery that was given up. */
      destructive: "border-destructive/40 text-destructive",
    },
  },
  defaultVariants: { variant: "default" },
});

export type BadgeProps = ComponentProps<"span"> & VariantProps<typeof badge>;

/** A short label beside a name in a row, saying what sets it apart. */
export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badge({ variant }), className)} {...props} />;
}
