import type { Environment, FlagState } from "@flagnetic/api";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";

import { Lamp } from "@/components/ui/lamp";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { environmentLabel } from "@/lib/environments";

/**
 * How a flag serves in one environment beyond on or off, in the words of
 * what the list's answer carries: rules, a rollout, an experiment.
 */
function howItServes(i18n: I18n, state: FlagState): string[] {
  return [
    state.has_rules ? i18n._(msg`Rules`) : null,
    state.has_rollout ? i18n._(msg`Rollout`) : null,
    state.has_experiment ? i18n._(msg`Experiment`) : null,
  ].filter((word) => word !== null);
}

/**
 * What a flag serves in one environment at a glance: the state lamp, then
 * in muted words how: rules, a rollout, an experiment, or "No rules" when
 * the fallthrough serves everyone.
 */
export function StateCell({ state }: { state: FlagState | undefined }) {
  const { i18n } = useLingui();
  if (!state) return <span className="text-muted-foreground">—</span>;
  const how = howItServes(i18n, state);
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <Lamp on={state.on} />
      <span className="truncate pl-3.5 text-xs text-muted-foreground">
        {how.length > 0 ? how.join(" · ") : <Trans>No rules</Trans>}
      </span>
    </span>
  );
}

export type EnvironmentStripProps = {
  /** The project's environments, in the project's order. */
  environments: readonly Pick<Environment, "key" | "name" | "protected">[];
  /** The flag's state in each environment, in any order. */
  states: readonly FlagState[];
};

/**
 * A flag's state in every environment on one line: a dot per environment
 * in the project's order, filled where it serves and hollow where it does
 * not, each naming its environment and state in a tooltip and to a screen
 * reader. It shows the whole picture beside the one environment a list is
 * read in, without a column per environment.
 */
export function EnvironmentStrip({ environments, states }: EnvironmentStripProps) {
  const { i18n, t } = useLingui();
  return (
    <ul aria-label={t`All environments`} className="flex items-center gap-0.5">
      {environments.map((environment) => {
        const state = states.find((entry) => entry.environment === environment.key);
        const said = [environmentLabel(i18n, environment)];
        if (state) {
          said.push(state.on ? t`On` : t`Off`);
          const how = howItServes(i18n, state);
          if (how.length > 0) said.push(how.join(", "));
        } else {
          said.push("—");
        }
        const text = said.join(" · ");
        return (
          <li key={environment.key} className="flex">
            <Tooltip content={text}>
              <span
                role="img"
                aria-label={text}
                data-state={state ? (state.on ? "on" : "off") : "none"}
                className={cn(
                  "block size-2 shrink-0 rounded-full",
                  !state
                    ? "border border-dashed border-muted-foreground/40"
                    : state.on
                      ? "bg-foreground/70"
                      : "border-[1.5px] border-muted-foreground/60",
                )}
              />
            </Tooltip>
          </li>
        );
      })}
    </ul>
  );
}
