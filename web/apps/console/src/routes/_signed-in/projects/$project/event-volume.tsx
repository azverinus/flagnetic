import type { EventType } from "@flagnetic/api";
import { Page } from "@/components/ui/page";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useId, useMemo } from "react";

import { DailyChart, DayRangePicker } from "@/components/daily-chart";
import { Gaps, VolumeTable } from "@/components/event-volume";
import { QueryError } from "@/components/query-error";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import {
  dayRangeOf,
  type DaysSearch,
  daysSearchOf,
  rangeOf,
  validateDaysSearch,
} from "@/lib/daily-counts";
import { eventTypeName, gapDays, volumeSeries } from "@/lib/event-volume";
import { eventVolumeQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

/** What the page keeps in its address: the range, and the table in place of the chart. */
type EventVolumeSearch = DaysSearch & { view?: "table" };

export const Route = createFileRoute("/_signed-in/projects/$project/event-volume")({
  validateSearch: (search: Record<string, unknown>): EventVolumeSearch => ({
    ...validateDaysSearch(search),
    ...(search.view === "table" ? { view: "table" as const } : {}),
  }),
  staticData: { crumb: msg`Event volume` },
  loader: ({ context, params: { project }, location }) =>
    readAhead(context, (read) => [
      read(
        eventVolumeQuery(
          project,
          rangeOf(
            new Date(),
            dayRangeOf(validateDaysSearch(location.search as Record<string, unknown>)),
          ),
        ),
      ),
    ]),
  component: EventVolume,
});

/**
 * What the project's event store received per UTC day and type of event,
 * and what retention dropped before the rollups read it: a gap, whose
 * events are missing from every count read from them.
 */
function EventVolume() {
  const { i18n, t } = useLingui();
  const { project } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const days = dayRangeOf(search);
  // The range ends on the UTC day the page opened on.
  const range = useMemo(() => rangeOf(new Date(), days), [days]);
  const volume = useQuery(eventVolumeQuery(project, range));
  const series = useMemo(
    () => volumeSeries(volume.data?.days ?? [], range.days),
    [volume.data, range],
  );
  const touched = useMemo(() => gapDays(volume.data?.gaps ?? [], range.days), [volume.data, range]);
  const typeName = (key: string) => eventTypeName(i18n, key as EventType);
  const chartHeading = useId();

  return (
    <Page>
      <PageHeader
        title={t`Event volume`}
        description={
          <Trans>
            The events SDKs posted to the project per UTC day they were received, as the rollups
            counted them. The counts stay after retention drops the events themselves.
          </Trans>
        }
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <DayRangePicker
          value={days}
          onChange={(next) =>
            void navigate({
              search: (current) => ({ ...current, days: daysSearchOf(next) }),
              replace: true,
            })
          }
        />
        <SegmentedControl
          label={t`View`}
          param="view"
          resets={[]}
          options={[
            { value: "chart", label: t`Chart` },
            { value: "table", label: t`Table` },
          ]}
        />
      </div>
      {volume.isError ? (
        <QueryError error={volume.error} onRetry={() => void volume.refetch()} />
      ) : volume.data === undefined ? (
        <div className="flex flex-col gap-3" aria-busy>
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : (
        <>
          {search.view === "table" ? (
            <VolumeTable days={series.days} touched={touched} />
          ) : (
            <Card aria-labelledby={chartHeading}>
              <CardHeader
                title={<Trans>Events per day</Trans>}
                titleId={chartHeading}
                description={<Trans>Stacked by type of event; a day with a gap is marked.</Trans>}
              />
              <CardContent>
                <DailyChart
                  label={t`Events per day`}
                  stacked={series}
                  nameOf={typeName}
                  marked={{ days: touched, name: t`Days with a gap` }}
                  empty={<Trans>The project received no event in these days.</Trans>}
                  everyDay="table-view"
                />
              </CardContent>
            </Card>
          )}
          <Gaps gaps={volume.data.gaps} />
        </>
      )}
    </Page>
  );
}
