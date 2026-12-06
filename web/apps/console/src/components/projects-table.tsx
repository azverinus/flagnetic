import type { Project } from "@flagnetic/api";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useMemo } from "react";

import { Table, type TableColumn } from "@/components/ui/table";
import { OneLine } from "@/components/ui/one-line";
import { opensRow } from "@/components/ui/row-open";
import { formatNumber } from "@/i18n/format";

export type ProjectsTableProps = {
  caption: string;
  projects: Project[];
  loading: boolean;
  /** What the table says when there is no project. */
  empty?: ReactNode;
};

/**
 * Projects by name, each opening its overview, with its description, its
 * key, and how many flags, environments and members it has.
 */
export function ProjectsTable({ caption, projects, loading, empty }: ProjectsTableProps) {
  const { i18n, t } = useLingui();
  const columns = useMemo<TableColumn<Project>[]>(
    () => [
      {
        id: "name",
        header: t`Name`,
        cell: ({ row }) => (
          <span className="flex flex-col">
            <Link
              {...opensRow}
              to="/projects/$project"
              params={{ project: row.original.key }}
              className="font-medium hover:underline"
            >
              {row.original.name}
            </Link>
            {row.original.description ? (
              <span className="text-xs text-muted-foreground">{row.original.description}</span>
            ) : null}
          </span>
        ),
      },
      {
        id: "key",
        header: t`Key`,
        // A key has no spaces, so it is cut on one line rather than broken at
        // every hyphen into a column of fragments.
        cell: ({ row }) => <OneLine text={row.original.key} mono />,
      },
      {
        id: "flags",
        header: t`Flags`,
        cell: ({ row }) => formatNumber(i18n, row.original.flag_count),
      },
      {
        id: "environments",
        header: t`Environments`,
        cell: ({ row }) => formatNumber(i18n, row.original.environment_count),
      },
      {
        id: "members",
        header: t`Members`,
        cell: ({ row }) => formatNumber(i18n, row.original.member_count),
      },
    ],
    [i18n, t],
  );
  return (
    <Table
      caption={caption}
      hideCaption
      columns={columns}
      data={projects}
      loading={loading}
      empty={empty}
      getRowId={(project) => project.id}
    />
  );
}
