import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "@tanstack/react-router";
import { CheckIcon, ChevronDownIcon, LockIcon } from "lucide-react";
import { useState } from "react";

import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/cn";
import { environmentTabOf, environmentTabs } from "@/lib/environment-page";
import { environmentLabel } from "@/lib/environments";
import { environmentsQuery } from "@/lib/queries";

/**
 * The environment's crumb: its key, which opens the project's other
 * environments in their order with a search, so a member moves to another
 * environment on the same tab without going back to the list.
 */
export function EnvironmentSwitcher({ value, current }: { value: string; current: boolean }) {
  const { i18n, t } = useLingui();
  const { project } = useParams({ strict: false }) as { project: string };
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const environments = useQuery({ ...environmentsQuery(project), enabled: open });
  const tab = environmentTabs[environmentTabOf(pathname)];
  const words = query.trim().toLocaleLowerCase();
  const shown = (environments.data ?? []).filter(
    (environment) =>
      words === "" ||
      environment.key.toLocaleLowerCase().includes(words) ||
      environment.name.toLocaleLowerCase().includes(words),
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
          aria-label={t`Environment ${value}: switch environment`}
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
          aria-label={t`Find environment`}
          placeholder={t`Find environment`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="mb-1"
        />
        <nav
          aria-label={t`Environments`}
          className="flex max-h-72 flex-col gap-0.5 overflow-y-auto"
        >
          {environments.isPending ? (
            <div aria-busy className="flex flex-col gap-1 p-1">
              <Skeleton className="h-6 w-full" />
              <Skeleton className="h-6 w-full" />
            </div>
          ) : null}
          {shown.map((environment) => (
            <Link
              key={environment.key}
              to={tab}
              params={{ project, environment: environment.key }}
              aria-current={environment.key === value ? "page" : undefined}
              aria-label={environmentLabel(i18n, environment)}
              onClick={() => setOpen(false)}
              className="flex min-h-8 items-center gap-2 rounded-sm px-2 py-1 text-sm hover:bg-accent"
            >
              <span className="min-w-0 flex-1 truncate">{environment.name}</span>
              <code className="truncate font-mono text-xs text-muted-foreground">
                {environment.key}
              </code>
              {environment.protected ? (
                <LockIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              ) : null}
              {environment.key === value ? (
                <CheckIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              ) : (
                <span aria-hidden className="size-4 shrink-0" />
              )}
            </Link>
          ))}
          {environments.isError ? (
            <p role="alert" className="px-2 py-1.5 text-sm text-muted-foreground">
              <Trans>The environments could not be read.</Trans>
            </p>
          ) : null}
          {environments.data && shown.length === 0 ? (
            <p className="px-2 py-1.5 text-sm text-muted-foreground">
              <Trans>No environment matches.</Trans>
            </p>
          ) : null}
        </nav>
      </PopoverContent>
    </Popover>
  );
}
