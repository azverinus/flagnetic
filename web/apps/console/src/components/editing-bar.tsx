import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { ArrowLeftRightIcon, ChevronDownIcon, CopyIcon, MoreHorizontalIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  EnvironmentChoices,
  EnvironmentName,
  type EnvironmentServing,
  type PickedEnvironment,
} from "@/components/ui/environment-picker";
import { Lamp } from "@/components/ui/lamp";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export type EditingBarProps = {
  /** The environment whose targeting is edited. */
  environment: PickedEnvironment;
  /** Whether the flag is on there, as saved. */
  on: boolean;
  /** The flag's environments, in the project's order, to switch to. */
  environments: readonly PickedEnvironment[];
  states: readonly EnvironmentServing[];
  onSwitch: (key: string) => void;
  /** How many changes the draft holds. */
  count: number;
  /** Saving or proposing, and Discard; absent where the targeting cannot be edited. */
  editing?: {
    proposes: boolean;
    pending: boolean;
    onSave: () => void;
    onDiscard: () => void;
  };
  /** Copy targeting from…, absent where it cannot be done. */
  onCopy?: () => void;
  /** Compare with another environment, absent when the flag has one environment. */
  onCompare?: () => void;
  /** Revert…: a link to the configuration's history, rendered as the menu's last item. */
  revert: ReactNode;
};

/**
 * The bar pinned at the top of the Targeting tab while it scrolls: which
 * environment is edited, with its state lamp and lock, a switcher to
 * another, the draft's change count, the rarer actions in a menu, and
 * Discard and Save, or Propose where the environment is protected.
 */
export function EditingBar({
  environment,
  on,
  environments,
  states,
  onSwitch,
  count,
  editing,
  onCopy,
  onCompare,
  revert,
}: EditingBarProps) {
  const { t } = useLingui();
  const [switching, setSwitching] = useState(false);
  const name = environment.name;
  const dirty = count > 0;

  return (
    <div
      role="region"
      aria-label={t`Editing ${name}`}
      className="sticky top-0 z-20 -mx-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-background/95 px-3 py-2 shadow-xs backdrop-blur"
    >
      <div className="flex min-w-0 items-center gap-1.5 text-sm">
        <span className="text-muted-foreground">
          <Trans>Editing</Trans>
        </span>
        <Lamp on={on} />
        <span className="flex min-w-0 items-center gap-1.5 font-medium">
          <EnvironmentName environment={environment} />
        </span>
      </div>
      {environments.length > 1 ? (
        <Popover open={switching} onOpenChange={setSwitching}>
          <PopoverTrigger asChild>
            <Button variant="outline" size="sm">
              <Trans>Switch environment</Trans>
              <ChevronDownIcon aria-hidden className="text-muted-foreground" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-72 p-1">
            <EnvironmentChoices
              environments={environments}
              value={environment.key}
              states={states}
              label={t`Environment to edit`}
              onChoose={(key) => {
                setSwitching(false);
                if (key !== environment.key) onSwitch(key);
              }}
            />
          </PopoverContent>
        </Popover>
      ) : null}
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {dirty ? (
          <span className="text-sm text-muted-foreground" aria-live="polite">
            {t`${plural(count, { one: "# unsaved change", other: "# unsaved changes" })}`}
          </span>
        ) : null}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" aria-label={t`More actions for ${name}`}>
              <MoreHorizontalIcon aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {onCopy ? (
              <DropdownMenuItem onSelect={onCopy}>
                <CopyIcon aria-hidden />
                <Trans>Copy targeting from…</Trans>
              </DropdownMenuItem>
            ) : null}
            {onCompare ? (
              <DropdownMenuItem onSelect={onCompare}>
                <ArrowLeftRightIcon aria-hidden />
                <Trans>Compare with another environment</Trans>
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem asChild>{revert}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {editing ? (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!dirty || editing.pending}
              onClick={editing.onDiscard}
            >
              <Trans>Discard</Trans>
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!dirty || editing.pending}
              onClick={editing.onSave}
            >
              {editing.proposes ? <Trans>Propose changes</Trans> : <Trans>Save changes</Trans>}
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}
