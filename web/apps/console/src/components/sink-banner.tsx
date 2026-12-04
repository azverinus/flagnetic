import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { attentionReasons, needsAttention, sinksQuery } from "@/lib/sinks";

/**
 * The sinks of a project that are stopped, at risk of losing events or
 * hold a gap nobody dismissed. They are read again when the change
 * stream tells of a sink, and every minute besides, since a sink also
 * comes to risk by the clock alone.
 */
function useSinksNeedingAttention(project: string, enabled: boolean) {
  const sinks = useQuery({ ...sinksQuery(project), enabled, refetchInterval: 60_000 });
  return (sinks.data ?? []).filter(needsAttention);
}

/**
 * The banner over a project's list of sinks naming each sink that needs
 * attention and why, with the way to open it.
 */
export function SinkAttentionBanner({ project }: { project: string }) {
  const { i18n, t } = useLingui();
  const attention = useSinksNeedingAttention(project, true);
  if (attention.length === 0) return null;
  return (
    <Banner
      tone="error"
      role="status"
      title={t`${plural(attention.length, {
        one: "# sink needs your attention",
        other: "# sinks need your attention",
      })}`}
    >
      <ul className="flex flex-col gap-2">
        {attention.map((sink) => {
          const { name } = sink;
          return (
            <li key={sink.id} className="flex flex-wrap items-center gap-3">
              <span>
                <span className="font-medium text-foreground">{name}</span>:{" "}
                {attentionReasons(i18n, sink).join(", ")}
              </span>
              <Button variant="outline" size="sm" asChild>
                <Link to="/projects/$project/sinks/$sink" params={{ project, sink: sink.id }}>
                  <Trans>Open {name}</Trans>
                </Link>
              </Button>
            </li>
          );
        })}
      </ul>
    </Banner>
  );
}

/**
 * The dot beside the Sinks item of the navigation while a sink needs
 * attention, said to a screen reader too.
 */
export function SinkAttentionMarker({ project }: { project: string }) {
  const { t } = useLingui();
  const attention = useSinksNeedingAttention(project, true);
  if (attention.length === 0) return null;
  const label = t`${plural(attention.length, {
    one: "# sink needs your attention",
    other: "# sinks need your attention",
  })}`;
  return (
    <span className="ml-auto size-2 shrink-0 rounded-full bg-destructive" title={label}>
      <span className="sr-only">{label}</span>
    </span>
  );
}
