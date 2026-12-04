import type { Environment } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { ChevronDownIcon, LockIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Lamp } from "@/components/ui/lamp";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/cn";

/** An environment as a picker shows it. */
export type PickedEnvironment = Pick<Environment, "key" | "name" | "protected">;

/** Whether an object serves in an environment, for the lamp beside its name. */
export type EnvironmentServing = { environment: string; on: boolean };

/**
 * An environment's name and, when it is protected, a lock read out as
 * "Protected", since a member choosing where to look or write should know
 * where changes are reviewed. It truncates to the room it is given; in a
 * table cell, which grows with its content instead, it wraps.
 */
export function EnvironmentName({
  environment,
  wrap = false,
}: {
  environment: PickedEnvironment;
  wrap?: boolean;
}) {
  return (
    <>
      <span className={wrap ? "min-w-0 break-words" : "truncate"}>{environment.name}</span>
      {environment.protected ? (
        <>
          {" "}
          <LockIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          <span className="sr-only">
            <Trans>Protected</Trans>
          </span>
        </>
      ) : null}
    </>
  );
}

/** The state lamp of an environment, where the serving state applies. */
function ServingLamp({
  environment,
  states,
}: {
  environment: string;
  states: readonly EnvironmentServing[] | undefined;
}) {
  const state = states?.find((entry) => entry.environment === environment);
  return state ? (
    <>
      {" "}
      <Lamp on={state.on} className="text-xs" />
    </>
  ) : null;
}

export type EnvironmentChoicesProps = {
  /** The environments offered, in the project's order. */
  environments: readonly PickedEnvironment[];
  /** The key of the environment in force, checked in the list. */
  value: string | undefined;
  onChoose: (key: string) => void;
  /** Names the list of choices. */
  label: string;
  states?: readonly EnvironmentServing[];
};

/**
 * A searchable list of environments to choose one from: a search above,
 * then a radio per environment with its lock and, where it applies, its
 * state lamp. Choosing applies at once.
 */
export function EnvironmentChoices({
  environments,
  value,
  onChoose,
  label,
  states,
}: EnvironmentChoicesProps) {
  const { t } = useLingui();
  const [query, setQuery] = useState("");
  const name = useId();
  const words = query.trim().toLocaleLowerCase();
  const shown = words
    ? environments.filter(
        (environment) =>
          environment.name.toLocaleLowerCase().includes(words) ||
          environment.key.toLocaleLowerCase().includes(words),
      )
    : environments;

  return (
    <div className="flex flex-col gap-1">
      <Input
        type="search"
        aria-label={t`Find environment`}
        placeholder={t`Find environment`}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        className="mb-1"
      />
      <div
        role="radiogroup"
        aria-label={label}
        className="flex max-h-72 flex-col gap-0.5 overflow-y-auto"
      >
        {shown.map((environment) => (
          <label
            key={environment.key}
            className="flex min-h-8 items-center gap-2 rounded-sm px-2 py-1 text-sm hover:bg-accent"
          >
            <input
              type="radio"
              name={name}
              checked={environment.key === value}
              onChange={() => onChoose(environment.key)}
              // A click on the one in force chooses it again, closing the list.
              onClick={() => {
                if (environment.key === value) onChoose(environment.key);
              }}
              className="size-4 shrink-0 accent-primary"
            />
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              <EnvironmentName environment={environment} />
            </span>
            <ServingLamp environment={environment.key} states={states} />
          </label>
        ))}
        {shown.length === 0 ? (
          <p className="px-2 py-1.5 text-sm text-muted-foreground">
            <Trans>No environment matches.</Trans>
          </p>
        ) : null}
      </div>
    </div>
  );
}

export type EnvironmentPickerProps = {
  /** The project's environments, in the project's order. */
  environments: readonly PickedEnvironment[];
  /** The key of the environment in force. */
  value: string | undefined;
  onChange: (key: string) => void;
  /** What the button calls the choice; "Environment" by default. */
  label?: string;
  /** Where an object is shown in the environment: its state, for a lamp beside each name. */
  states?: readonly EnvironmentServing[];
  className?: string;
};

/**
 * The environment a page shows, as a button naming it ("Environment:
 * Production", a lock when it is protected, the lamp where a state
 * applies) that opens a searchable list of every environment. Pair it with
 * `useEnvironmentInAddress`, which keeps the choice in the address and
 * remembers it for the project.
 */
export function EnvironmentPicker({
  environments,
  value,
  onChange,
  label,
  states,
  className,
}: EnvironmentPickerProps) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const current = environments.find((environment) => environment.key === value);
  const named = label ?? t`Environment`;

  let shown: ReactNode = <span className="text-muted-foreground">—</span>;
  if (current) {
    shown = (
      <>
        <EnvironmentName environment={current} />
        <ServingLamp environment={current.key} states={states} />
      </>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className={cn("max-w-full min-w-0", className)}>
          <span className="text-muted-foreground">{named}:</span>{" "}
          <span className="flex min-w-0 items-center gap-1.5">{shown}</span>
          <ChevronDownIcon aria-hidden className="text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-1">
        <EnvironmentChoices
          environments={environments}
          value={value}
          label={named}
          states={states}
          onChoose={(key) => {
            setOpen(false);
            if (key !== value) onChange(key);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
