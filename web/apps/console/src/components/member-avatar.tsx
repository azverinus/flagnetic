import { cn } from "@/lib/cn";

/** The initials shown for a member: of their name, else of their email. */
export function initialsOf(name: string, email: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters =
    words.length >= 2 ? `${words[0]![0]}${words[words.length - 1]![0]}` : (words[0] ?? email)[0];
  return (letters ?? "?").toUpperCase();
}

/**
 * A member's initials in a tile, beside their name in a row. It is
 * decoration: the name next to it is what is read out.
 */
export function MemberAvatar({
  name,
  email,
  className,
}: {
  name: string;
  email: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-lg bg-raised text-xs font-medium text-foreground",
        className,
      )}
    >
      {initialsOf(name, email)}
    </span>
  );
}
