import type { Flag } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, Outlet, useMatches, useNavigate } from "@tanstack/react-router";
import {
  ArchiveIcon,
  ArrowLeftRightIcon,
  CopyIcon,
  FlaskConicalIcon,
  PencilIcon,
  Undo2Icon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { CompareEnvironments } from "@/components/compare-environments";
import { CopyConfigurationDialog } from "@/components/copy-configuration-dialog";
import { CopyKey } from "@/components/copy-key";
import { useFlagLifecycle } from "@/components/flag-lifecycle";
import { FlagSwitcher } from "@/components/flag-switcher";
import { QueryError } from "@/components/query-error";
import { FlagTags } from "@/components/flag-tags";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Page } from "@/components/ui/page";
import { PageHeader, PageTitle } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { TabLinks } from "@/components/ui/tabs";
import { formatDay } from "@/i18n/format";
import { useCan, useMissingPermissionReason } from "@/lib/access";
import { cn } from "@/lib/cn";
import { protectedWhereOn } from "@/lib/environments";
import { ApiError } from "@/lib/errors";
import { configurationActions } from "@/lib/flag-detail";
import { FlagPageContext } from "@/lib/flag-page";
import { dayOf, flagTypeName } from "@/lib/flags";
import { lastEnvironment } from "@/lib/preferences";
import { environmentsQuery, flagQuery } from "@/lib/queries";
import { readAhead, readKnownMembers } from "@/lib/read-ahead";
import { useNameOf } from "@/lib/use-known-members";

/**
 * One flag as a page: its header, what it is and what can be done with it,
 * and the tabs Targeting, Environments, Evaluations, History and Settings,
 * each its own address under the flag's.
 */
export const Route = createFileRoute("/_signed-in/projects/$project/flags/$flag")({
  staticData: { crumb: { param: "flag", switcher: FlagSwitcher } },
  loader: ({ context, params: { project, flag } }) =>
    readAhead(context, (read) => [
      read(flagQuery(project, flag)),
      read(environmentsQuery(project)),
      ...readKnownMembers(read, project, context.member),
    ]),
  component: FlagLayout,
});

/**
 * How many of a flag's tags its header shows before counting the rest, so
 * a flag with dozens of tags keeps its tabs on a phone's first screen.
 */
const headerTags = 5;

/** The tab whose route holds the tester. */
const targetingRoute = "/_signed-in/projects/$project/flags/$flag/targeting";

function FlagLayout() {
  const { project, flag: key } = Route.useParams();
  const flag = useQuery(flagQuery(project, key));

  if (flag.isError && flag.error instanceof ApiError && flag.error.status === 404) {
    return <FlagNotFound project={project} />;
  }
  // A refetch that failed keeps the data it held, and with it the page.
  if (flag.isError && flag.data === undefined) {
    return (
      <Page>
        <QueryError error={flag.error} onRetry={() => void flag.refetch()} />
      </Page>
    );
  }
  if (flag.data === undefined) {
    return (
      <Page aria-busy>
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-24 w-full" />
      </Page>
    );
  }
  // Another flag's page starts afresh: its drafts and dialogs are its own.
  return <FlagFrame key={`${project}/${key}`} project={project} flag={flag.data} />;
}

function FlagNotFound({ project }: { project: string }) {
  return (
    <Page measure="form">
      <PageTitle>
        <Trans>Flag not found</Trans>
      </PageTitle>
      <p className="text-sm text-muted-foreground">
        <Trans>The project has no flag with this key. It may have been deleted.</Trans>
      </p>
      <Button className="self-start" asChild variant="outline">
        <Link to="/projects/$project/flags" params={{ project }}>
          <Trans>Go to the flags</Trans>
        </Link>
      </Button>
    </Page>
  );
}

/**
 * Where a key press is typing or choosing, which a page's shortcut leaves
 * alone. An open menu takes letters to jump to its items, so `t` there
 * moves within the menu rather than opening the tester.
 */
const typingPlaces = [
  "input",
  "textarea",
  "select",
  "[contenteditable='']",
  "[contenteditable=true]",
  "[role=dialog]",
  "[role=listbox]",
  "[role=combobox]",
  "[role=menu]",
].join(", ");

/**
 * The flag's header: its name, then its key, type, owner, lifetime and
 * tags on one line; the Tester, Edit, which opens Settings, and the rarer
 * actions in a menu. Under it the tabs, and the tab open.
 */
function FlagFrame({ project, flag }: { project: string; flag: Flag }) {
  const { i18n, t } = useLingui();
  const navigate = useNavigate();
  const matches = useMatches();
  const environments = useQuery(environmentsQuery(project));
  const nameOf = useNameOf(project);
  const testerButton = useRef<HTMLButtonElement>(null);
  const [comparing, setComparing] = useState(false);
  const [copying, setCopying] = useState(false);
  const canCopy = useCan("flag_configuration.update");
  const cannotCopy = useMissingPermissionReason("flag_configuration.update");
  const lifecycle = useFlagLifecycle(
    project,
    flag,
    protectedWhereOn(flag, environments.data ?? []),
  );

  // The tester belongs to the Targeting tab, beside the configuration it
  // can try with the unsaved draft; elsewhere the button opens that tab.
  const targeting = matches.find((match) => match.routeId === targetingRoute);
  const targetingSearch = targeting?.search as { environment?: string; tester?: true } | undefined;
  const testerOpen = targetingSearch?.tester === true;
  // The environment the address names, else the one shown last in the
  // project: the tester, a comparison and a copy start from it.
  const shown = matches.at(-1)?.search as Record<string, unknown> | undefined;
  const environment =
    typeof shown?.environment === "string"
      ? shown.environment
      : (lastEnvironment(project) ?? undefined);
  const params = useMemo(() => ({ project, flag: flag.key }), [project, flag.key]);

  const setTester = useCallback(
    (open: boolean) =>
      void navigate({
        to: "/projects/$project/flags/$flag/targeting",
        params,
        search: (prev: Record<string, unknown>) => ({
          environment: typeof prev.environment === "string" ? prev.environment : environment,
          tester: open ? (true as const) : undefined,
        }),
        replace: targeting !== undefined,
      }),
    [navigate, params, environment, targeting],
  );

  // `t` opens the tester from anywhere on the page but where it would be
  // typed or chosen: a field, a list, a menu, or a dialog over the page.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "t" || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(typingPlaces)) return;
      event.preventDefault();
      setTester(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setTester]);

  const archived = flag.archived_at !== null;
  const expected = flag.expected_removal_at
    ? formatDay(i18n, dayOf(flag.expected_removal_at))
    : undefined;
  const lifetime =
    flag.lifetime === "permanent" ? (
      <Trans>Permanent</Trans>
    ) : expected ? (
      <Trans>Temporary until {expected}</Trans>
    ) : (
      <Trans>Temporary</Trans>
    );
  const several = flag.environments.length > 1;
  const copyRefusal = archived
    ? t`The flag is archived. Restore it to change its configurations.`
    : canCopy
      ? undefined
      : cannotCopy;
  const page = useMemo(() => ({ project, flag, nameOf, testerButton }), [project, flag, nameOf]);

  return (
    <Page>
      <PageHeader
        title={flag.name}
        badge={
          archived ? (
            <Badge variant="muted">
              <ArchiveIcon aria-hidden className="size-3" />
              <Trans>Archived</Trans>
            </Badge>
          ) : undefined
        }
        meta={[
          <CopyKey key="key" value={flag.key} />,
          flagTypeName(i18n, flag.type),
          <span key="owner">{nameOf(flag.owner)}</span>,
          <span key="lifetime">{lifetime}</span>,
          flag.tags.length > 0 ? <FlagTags key="tags" tags={flag.tags} shown={headerTags} /> : null,
        ]}
        description={
          flag.description ? (
            <span className="whitespace-pre-wrap">{flag.description}</span>
          ) : undefined
        }
        actions={
          <>
            <Button
              variant="outline"
              ref={testerButton}
              aria-keyshortcuts="t"
              aria-pressed={testerOpen}
              onClick={() => setTester(!testerOpen)}
            >
              <FlaskConicalIcon aria-hidden />
              <Trans>Tester</Trans>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/projects/$project/flags/$flag/settings" params={params}>
                <PencilIcon aria-hidden />
                <Trans>Edit</Trans>
              </Link>
            </Button>
          </>
        }
        more={
          <>
            {several ? (
              <DropdownMenuItem onSelect={() => setComparing(true)}>
                <ArrowLeftRightIcon aria-hidden />
                <Trans>Compare environments</Trans>
              </DropdownMenuItem>
            ) : null}
            {several ? (
              // Marked disabled rather than made disabled, so its reason
              // can be reached by the keyboard and hovered.
              <DropdownMenuItem
                aria-disabled={copyRefusal ? true : undefined}
                title={copyRefusal}
                className={cn(copyRefusal && "opacity-50")}
                onSelect={(event) => {
                  if (copyRefusal) {
                    event.preventDefault();
                    return;
                  }
                  setCopying(true);
                }}
              >
                <CopyIcon aria-hidden />
                <Trans>Copy configuration from…</Trans>
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem asChild>
              <Link
                to="/projects/$project/flags/$flag/history"
                params={params}
                search={{ action: configurationActions }}
              >
                <Undo2Icon aria-hidden />
                <Trans>Revert…</Trans>
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {lifecycle.menu}
          </>
        }
      />
      <TabLinks
        label={t`Flag`}
        links={[
          { to: "/projects/$project/flags/$flag/targeting", params, label: t`Targeting` },
          { to: "/projects/$project/flags/$flag/environments", params, label: t`Environments` },
          { to: "/projects/$project/flags/$flag/evaluations", params, label: t`Evaluations` },
          { to: "/projects/$project/flags/$flag/history", params, label: t`History` },
          { to: "/projects/$project/flags/$flag/settings", params, label: t`Settings` },
        ]}
      />
      <FlagPageContext.Provider value={page}>
        <Outlet />
      </FlagPageContext.Provider>
      {lifecycle.dialogs}
      <CompareEnvironments
        project={project}
        flag={flag}
        environments={environments.data ?? []}
        open={comparing}
        onOpenChange={setComparing}
        initial={environment}
      />
      <CopyConfigurationDialog
        project={project}
        flag={flag}
        environments={environments.data ?? []}
        open={copying}
        onOpenChange={setCopying}
        into={environment}
      />
    </Page>
  );
}
