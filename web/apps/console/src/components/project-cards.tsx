import type { Project } from "@flagnetic/api";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

const gridClassName = "grid grid-cols-[repeat(auto-fill,minmax(min(18rem,100%),1fr))] gap-5";

export type ProjectCardsProps = {
  /** The list's accessible name. */
  label: string;
  projects: Project[];
  loading: boolean;
  /** What stands in the grid's place when there is no project to show. */
  empty?: ReactNode;
};

/**
 * Projects as a grid of cards, each opening the project's overview: its
 * name, key and description, how many flags and environments it has, and
 * how many members.
 */
export function ProjectCards({ label, projects, loading, empty }: ProjectCardsProps) {
  const { t } = useLingui();
  if (loading) {
    return (
      <div className={gridClassName}>
        {[0, 1, 2].map((index) => (
          <Skeleton key={index} className="h-40 rounded-xl" />
        ))}
      </div>
    );
  }
  if (projects.length === 0) return <>{empty}</>;
  return (
    <ul aria-label={label} className={gridClassName}>
      {projects.map((project) => {
        const flags = project.flag_count;
        const environments = project.environment_count;
        const members = project.member_count;
        return (
          <li key={project.id} className="min-w-0">
            <Card className="relative h-full min-h-40 transition-colors focus-within:outline-2 focus-within:outline-ring hover:bg-accent/40">
              <CardContent className="gap-2">
                <h2 className="text-base font-medium break-words">
                  {/* The whole card is the link's target, its name the project's. */}
                  <Link
                    to="/projects/$project"
                    params={{ project: project.key }}
                    className="outline-none after:absolute after:inset-0 after:rounded-xl"
                  >
                    {project.name}
                  </Link>
                </h2>
                <code className="font-mono text-xs break-all text-muted-foreground">
                  {project.key}
                </code>
                {project.description ? (
                  <p className="text-sm break-words text-muted-foreground">{project.description}</p>
                ) : null}
                <p className="mt-auto flex flex-wrap justify-between gap-x-4 gap-y-1 pt-4 text-xs text-muted-foreground">
                  <span>
                    {t`${plural(flags, { one: "# flag", other: "# flags" })}`} ·{" "}
                    {t`${plural(environments, {
                      one: "# environment",
                      other: "# environments",
                    })}`}
                  </span>
                  <span>{t`${plural(members, { one: "# member", other: "# members" })}`}</span>
                </p>
              </CardContent>
            </Card>
          </li>
        );
      })}
    </ul>
  );
}
