import type { ProjectSummary } from "@flagnetic/api";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, type LinkProps } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useId } from "react";

import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { useCan } from "@/lib/access";
import { cn } from "@/lib/cn";
import { overdueExperimentsQuery } from "@/lib/queries";
import { needsAttention, sinksQuery } from "@/lib/sinks";
import { isPlatformDisabled, webhooksQuery } from "@/lib/webhooks";

/**
 * How pressing a row is, as the colour of its dot: `risk` for what is
 * late or left behind, `failure` for what stopped working, `waiting` for
 * what only waits on a decision. The sentence always says it too.
 */
type Tone = "waiting" | "risk" | "failure";

const dots: Record<Tone, string> = {
  waiting: "bg-muted-foreground/60",
  risk: "bg-state-risk",
  failure: "bg-destructive",
};

/** One row: a dot of its tone, the sentence, and a chevron saying it goes somewhere. */
function Row({ tone, text, link }: { tone: Tone; text: string; link: LinkProps }) {
  return (
    <li>
      <Link
        {...link}
        className="flex items-center gap-3 rounded-md px-3 py-2 text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span aria-hidden className={cn("size-2 shrink-0 rounded-full", dots[tone])} />
        <span className="min-w-0 flex-1">{text}</span>
        <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </Link>
    </li>
  );
}

/**
 * What waits on the member in the project, each as a row linking to the
 * screen that deals with it: stale flags, change requests awaiting their
 * decision, experiments running past their expected end, sinks that
 * need attention and webhooks the platform disabled. The first two are
 * figures of the project summary, read by the overview and passed in;
 * the others read the list their own screen reads, and only for a member
 * holding the permission that screen needs. A row with nothing to say,
 * or whose figure could not be read, is absent, and so is the card when
 * no row is left: attention that is not there is not worth a box.
 */
export function NeedsAttention({
  project,
  summary,
}: {
  project: string;
  /** The project summary, once read; its rows are absent until then. */
  summary: ProjectSummary | undefined;
}) {
  const { t } = useLingui();
  const heading = useId();
  const managesSinks = useCan("sink.manage");
  const managesWebhooks = useCan("webhook.manage");
  const overdue = useQuery(overdueExperimentsQuery(project));
  const sinks = useQuery({ ...sinksQuery(project), enabled: managesSinks });
  const webhooks = useQuery({ ...webhooksQuery({ project }), enabled: managesWebhooks });

  const rows: ReactNode[] = [];

  const staleCount = summary?.flags.stale ?? 0;
  if (staleCount > 0) {
    rows.push(
      <Row
        key="stale"
        tone="risk"
        link={{ to: "/projects/$project/flags", params: { project }, search: { view: "stale" } }}
        text={t`${plural(staleCount, {
          one: "# stale flag may be ready to remove",
          other: "# stale flags may be ready to remove",
        })}`}
      />,
    );
  }

  // Zero for a member who may not decide change requests, as their list is empty.
  const count = summary?.change_requests_awaiting_me ?? 0;
  if (count > 0) {
    rows.push(
      <Row
        key="awaiting"
        tone="waiting"
        link={{
          to: "/projects/$project/change-requests",
          params: { project },
          search: { tab: "awaiting" },
        }}
        text={t`${plural(count, {
          one: "# change request awaits your decision",
          other: "# change requests await your decision",
        })}`}
      />,
    );
  }

  const overdueCount = overdue.data?.items.length ?? 0;
  if (overdueCount > 0) {
    const more = overdue.data?.next_cursor != null;
    rows.push(
      <Row
        key="overdue"
        tone="risk"
        // The Needs attention view lists the overdue experiments among the
        // others that need a look.
        link={{
          to: "/projects/$project/experiments",
          params: { project },
          search: { view: "attention" },
        }}
        text={
          more
            ? t`${overdueCount}+ experiments are running past their expected end`
            : t`${plural(overdueCount, {
                one: "# experiment is running past its expected end",
                other: "# experiments are running past their expected end",
              })}`
        }
      />,
    );
  }

  const sinkCount = (sinks.data ?? []).filter(needsAttention).length;
  if (managesSinks && sinkCount > 0) {
    rows.push(
      <Row
        key="sinks"
        tone="failure"
        link={{ to: "/projects/$project/sinks", params: { project } }}
        text={t`${plural(sinkCount, {
          one: "# sink needs attention",
          other: "# sinks need attention",
        })}`}
      />,
    );
  }

  const webhookCount = (webhooks.data ?? []).filter(isPlatformDisabled).length;
  if (managesWebhooks && webhookCount > 0) {
    rows.push(
      <Row
        key="webhooks"
        tone="failure"
        link={{ to: "/projects/$project/webhooks", params: { project } }}
        text={t`${plural(webhookCount, {
          one: "# webhook disabled by the platform",
          other: "# webhooks disabled by the platform",
        })}`}
      />,
    );
  }

  if (rows.length === 0) return null;
  return (
    <Card aria-labelledby={heading}>
      <CardHeader title={t`Needs attention`} titleId={heading} />
      <CardContent className="pt-3">
        <ul aria-label={t`Needs attention`} className="-mx-3 flex flex-col">
          {rows}
        </ul>
      </CardContent>
    </Card>
  );
}
