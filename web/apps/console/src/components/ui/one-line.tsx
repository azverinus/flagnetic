import { cn } from "@/lib/cn";

/** How far a value may run before it is cut. */
const widths = { sm: "max-w-40", md: "max-w-60", lg: "max-w-80" } as const;

export type OneLineProps = {
  /** The value, shown and given in full on hover. */
  text: string;
  /** How wide it may grow: 10, 15 or 20rem. */
  size?: keyof typeof widths;
  /** In mono at the small size, as a key or a URL is. */
  mono?: boolean;
  className?: string;
};

/**
 * A value that stays on one line, cut short with an ellipsis past its
 * width and readable in full on hover: a key or a URL has no spaces, so
 * in a narrow column it would otherwise break at every hyphen into a
 * stack of fragments.
 */
export function OneLine({ text, size = "md", mono = false, className }: OneLineProps) {
  const Tag = mono ? "code" : "span";
  return (
    <Tag
      title={text}
      className={cn(
        "inline-block truncate align-middle",
        widths[size],
        mono && "font-mono text-xs",
        className,
      )}
    >
      {text}
    </Tag>
  );
}
