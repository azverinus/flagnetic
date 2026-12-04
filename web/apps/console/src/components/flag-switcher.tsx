import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "@tanstack/react-router";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/cn";
import { flagChoicesQuery } from "@/lib/queries";

/** The tabs of a flag's page, by the last part of their address. */
const flagTabs = {
  targeting: "/projects/$project/flags/$flag/targeting",
  environments: "/projects/$project/flags/$flag/environments",
  evaluations: "/projects/$project/flags/$flag/evaluations",
  history: "/projects/$project/flags/$flag/history",
  settings: "/projects/$project/flags/$flag/settings",
} as const;

/** The tab an address shows, Targeting unless it names another. */
export function flagTabOf(pathname: string): keyof typeof flagTabs {
  const last = pathname.split("/").filter(Boolean).at(-1) ?? "";
  return last in flagTabs ? (last as keyof typeof flagTabs) : "targeting";
}

/**
 * The flag's crumb: its key, which opens the project's other flags with a
 * search, so a member moves to another flag on the same tab without going
 * back to the list.
 */
export function FlagSwitcher({ value, current }: { value: string; current: boolean }) {
  const { t } = useLingui();
  const { project } = useParams({ strict: false }) as { project: string };
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const flags = useQuery({ ...flagChoicesQuery(project), enabled: open });
  const tab = flagTabs[flagTabOf(pathname)];
  const words = query.trim().toLocaleLowerCase();
  const shown = (flags.data ?? []).filter(
    (flag) =>
      words === "" ||
      flag.key.toLocaleLowerCase().includes(words) ||
      flag.name.toLocaleLowerCase().includes(words),
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-current={current ? "page" : undefined}
          aria-label={t`Flag ${value}: switch flag`}
          className={cn(
            "inline-flex min-w-0 items-center gap-1 rounded-sm px-1 font-mono text-[13px] hover:bg-muted",
            current ? "font-medium" : "text-muted-foreground",
          )}
        >
          <span className="truncate">{value}</span>
          <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-1">
        <Input
          type="search"
          aria-label={t`Find flag`}
          placeholder={t`Find flag`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="mb-1"
        />
        <nav aria-label={t`Flags`} className="flex max-h-72 flex-col gap-0.5 overflow-y-auto">
          {flags.isPending ? (
            <div aria-busy className="flex flex-col gap-1 p-1">
              <Skeleton className="h-6 w-full" />
              <Skeleton className="h-6 w-full" />
            </div>
          ) : null}
          {shown.map((flag) => (
            <Link
              key={flag.key}
              to={tab}
              params={{ project, flag: flag.key }}
              aria-current={flag.key === value ? "page" : undefined}
              onClick={() => setOpen(false)}
              className="flex min-h-8 items-center gap-2 rounded-sm px-2 py-1 text-sm hover:bg-accent"
            >
              <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{flag.key}</span>
              {flag.key === value ? (
                <CheckIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              ) : null}
            </Link>
          ))}
          {flags.isError ? (
            <p role="alert" className="px-2 py-1.5 text-sm text-muted-foreground">
              <Trans>The flags could not be read.</Trans>
            </p>
          ) : null}
          {flags.data && shown.length === 0 ? (
            <p className="px-2 py-1.5 text-sm text-muted-foreground">
              <Trans>No flag matches.</Trans>
            </p>
          ) : null}
        </nav>
      </PopoverContent>
    </Popover>
  );
}
