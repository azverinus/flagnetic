import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, type LinkProps, useRouterState } from "@tanstack/react-router";
import { RotateCwIcon } from "lucide-react";
import type { ReactNode } from "react";

import {
  activityScreens,
  dailyScreens,
  instanceScreens,
  isProjectSettingsPath,
  openableSettingsScreens,
  type ProjectScreen,
} from "@/components/area-screens";
import { SinkAttentionMarker } from "@/components/sink-banner";
import { Skeleton } from "@/components/ui/skeleton";
import {
  SidebarCollapsibleGroup,
  SidebarGroup,
  SidebarLinkLabel,
  sidebarLinkClassName,
  useSidebar,
} from "@/components/ui/sidebar";
import { WebhookAttentionMarker } from "@/components/webhook-disabled-banner";
import { cn } from "@/lib/cn";
import { ApiError } from "@/lib/errors";
import { awaitingCountLimit, awaitingDecisionQuery, meQuery, projectMeQuery } from "@/lib/queries";

/**
 * How many open change requests await the caller's decision, beside the
 * change requests screen; nothing when none does. Past the count it reads,
 * it says there are more. In the rail it is a dot on the icon.
 */
function AwaitingDecisionCount({ project }: { project: string }) {
  const { t } = useLingui();
  const { collapsed } = useSidebar();
  const awaiting = useQuery(awaitingDecisionQuery(project));
  const count = awaiting.data?.items.length ?? 0;
  if (count === 0) return null;
  const more = count > awaitingCountLimit;
  const shown = more ? `${awaitingCountLimit}+` : String(count);
  const label = more
    ? t`More than ${awaitingCountLimit} change requests await your decision`
    : t`${plural(count, {
        one: "# change request awaits your decision",
        other: "# change requests await your decision",
      })}`;
  return (
    <span
      className={cn(
        "text-xs leading-5 font-medium text-muted-foreground tabular-nums",
        collapsed ? "absolute top-0.5 right-0.5 size-2 rounded-full bg-foreground" : "ml-auto px-1",
      )}
      title={label}
    >
      <span aria-hidden className={cn(collapsed && "sr-only")}>
        {shown}
      </span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** Puts what waits at a link on its icon in the rail, and at its end in the column. */
function Attention({ children }: { children: ReactNode }) {
  const { collapsed } = useSidebar();
  return <span className={cn(collapsed ? "absolute top-1 right-1" : "ml-auto")}>{children}</span>;
}

function ScreenLink({
  screen,
  project,
  held,
}: {
  screen: ProjectScreen;
  project: string;
  held: ReadonlySet<string>;
}) {
  const { i18n } = useLingui();
  const { collapsed } = useSidebar();
  const Icon = screen.icon;
  const name = i18n._(screen.label);
  // A member who decides change requests is taken to those awaiting their
  // decision, which the counter beside it counts.
  const decides =
    screen.to === "/projects/$project/change-requests" && held.has("change_request.approve");
  return (
    <Link
      to={screen.to}
      params={{ project }}
      {...(decides ? { search: { tab: "awaiting" } } : {})}
      activeOptions={{ exact: screen.exact ?? false, includeSearch: false }}
      title={collapsed ? name : undefined}
      className={sidebarLinkClassName(collapsed)}
    >
      <Icon aria-hidden />
      <SidebarLinkLabel>{name}</SidebarLinkLabel>
      {decides ? <AwaitingDecisionCount project={project} /> : null}
    </Link>
  );
}

/**
 * A link inside a folding group: its name alone in the column, where the
 * group's rule stands in for icons, and its icon in the rail.
 */
function GroupLink({
  icon: Icon,
  name,
  attention,
  ...link
}: {
  icon: ProjectScreen["icon"];
  name: string;
  attention?: ReactNode;
} & Omit<LinkProps, "children" | "className" | "title">) {
  const { collapsed } = useSidebar();
  return (
    <Link
      {...link}
      title={collapsed ? name : undefined}
      className={sidebarLinkClassName(collapsed)}
    >
      {collapsed ? <Icon aria-hidden /> : null}
      <SidebarLinkLabel>{name}</SidebarLinkLabel>
      {attention ? <Attention>{attention}</Attention> : null}
    </Link>
  );
}

/**
 * The project's settings, a folding group of their screens the caller may
 * open. What waits at the sinks and the webhooks shows beside them, and
 * beside the group's name while it is folded.
 */
function ProjectSettingsGroup({ project, held }: { project: string; held: ReadonlySet<string> }) {
  const { i18n, t } = useLingui();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const screens = openableSettingsScreens(held);
  if (screens.length === 0) return null;
  const sinks = held.has("sink.manage") ? <SinkAttentionMarker project={project} /> : null;
  const webhooks = held.has("webhook.manage") ? <WebhookAttentionMarker project={project} /> : null;
  return (
    <nav aria-label={t`Settings`}>
      <SidebarCollapsibleGroup
        id="project-settings"
        label={t`Settings`}
        current={isProjectSettingsPath(project, pathname)}
        attention={
          <span className="flex items-center gap-1">
            {sinks}
            {webhooks}
          </span>
        }
      >
        {screens.map((screen) => (
          <GroupLink
            key={screen.to}
            to={screen.to}
            params={{ project }}
            icon={screen.icon}
            name={i18n._(screen.label)}
            attention={
              screen.to === "/projects/$project/sinks"
                ? sinks
                : screen.to === "/projects/$project/webhooks"
                  ? webhooks
                  : undefined
            }
          />
        ))}
      </SidebarCollapsibleGroup>
    </nav>
  );
}

/**
 * The screens of the project in the sidebar, by the permissions the server
 * answers for them there: the project's own, its activity, and its
 * settings folded under their name. With no `current` project the screens
 * are those of the project this browser showed last, none of them current.
 */
export function ProjectNavigation({ project }: { project: string }) {
  const { t } = useLingui();
  const { collapsed } = useSidebar();
  const me = useQuery(projectMeQuery(project));
  if (me.data === undefined) {
    // A first read that failed is announced by the page, with its own way
    // to ask again; the navigation says in place that its screens are
    // missing and offers to read them again, without a second alert. An
    // unknown project and one the caller holds no grant in have no screens
    // to list.
    if (me.isError) {
      const refused =
        me.error instanceof ApiError && (me.error.status === 403 || me.error.status === 404);
      if (refused) return null;
      return (
        <nav aria-label={t`Project`} className="flex flex-col gap-1">
          <p className={cn("px-2 text-xs text-muted-foreground", collapsed && "sr-only")}>
            {t`The project's screens could not be read.`}
          </p>
          <button
            type="button"
            title={t`Try again`}
            onClick={() => void me.refetch()}
            className={sidebarLinkClassName(collapsed)}
          >
            <RotateCwIcon aria-hidden />
            <SidebarLinkLabel>{t`Try again`}</SidebarLinkLabel>
          </button>
        </nav>
      );
    }
    return (
      <div className="flex flex-col gap-1" aria-busy>
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
      </div>
    );
  }
  const held = new Set<string>(me.data.permissions);
  const listed = (screens: ProjectScreen[]) =>
    screens
      .filter((screen) => held.has(screen.permission))
      .map((screen) => (
        <ScreenLink key={screen.to} screen={screen} project={project} held={held} />
      ));
  const activity = listed(activityScreens);
  return (
    <>
      <nav aria-label={t`Project`} className="flex flex-col">
        <SidebarGroup label={t`Project`}>{listed(dailyScreens)}</SidebarGroup>
        {activity.length > 0 ? <SidebarGroup label={t`Activity`}>{activity}</SidebarGroup> : null}
      </nav>
      <ProjectSettingsGroup project={project} held={held} />
    </>
  );
}

/** The instance's screens, a folding group for an instance admin only. */
export function InstanceNavigation() {
  const { i18n, t } = useLingui();
  const { data: me } = useSuspenseQuery(meQuery);
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  if (!me.member?.instance_admin) return null;
  return (
    <nav aria-label={t`Instance`}>
      <SidebarCollapsibleGroup
        id="instance"
        label={t`Instance`}
        current={pathname === "/admin" || pathname.startsWith("/admin/")}
      >
        {instanceScreens.map((screen) => (
          <GroupLink
            key={screen.to}
            to={screen.to}
            icon={screen.icon}
            name={i18n._(screen.label)}
          />
        ))}
      </SidebarCollapsibleGroup>
    </nav>
  );
}
