import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { CirclePlusIcon } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { valuesOf } from "@/lib/search-params";

/** A choice of a facet: the value the address holds and the words for it. */
export type FacetFilterOption = { value: string; label: string };

/** Past this many options the popover offers a search above them. */
const searchPast = 8;

export type FacetFilterProps = {
  /** The facet's name, such as "Type", on the button and naming its options. */
  label: string;
  options: readonly FacetFilterOption[];
  /**
   * "multiple" (the default) takes any number of options, a checklist;
   * "single" takes one, a radio list that closes once one is picked.
   */
  mode?: "multiple" | "single";
  /** The options in force; none is the facet unset. */
  value: readonly string[];
  /** Applies the options now in force, at once. */
  onChange: (value: string[]) => void;
};

/**
 * One facet of a list in its toolbar: a dashed button with the facet's
 * name that opens its options, and that shows, once set, the option in
 * force or how many are. The options apply at once; "Clear" unsets the
 * facet. A long list of options gets a search.
 */
export function FacetFilter({
  label,
  options,
  mode = "multiple",
  value,
  onChange,
}: FacetFilterProps) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const name = useId();
  const held = options.filter((option) => value.includes(option.value));
  const shown = query.trim()
    ? options.filter((option) =>
        option.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
      )
    : options;
  const count = held.length;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="border-dashed">
          <CirclePlusIcon aria-hidden className="text-muted-foreground" />
          {label}
          {count > 0 ? (
            <>
              <span aria-hidden className="h-4 w-px bg-border" />
              <span className="sr-only">: </span>
              <span className="max-w-40 truncate rounded-sm bg-muted px-1.5 text-xs font-normal">
                {count === 1
                  ? held[0]!.label
                  : t`${plural(count, { one: "# selected", other: "# selected" })}`}
              </span>
            </>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="flex w-60 flex-col gap-1 p-1">
        {options.length > searchPast ? (
          <Input
            type="search"
            aria-label={t`Search ${label}`}
            placeholder={label}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="mb-1"
          />
        ) : null}
        <div
          role={mode === "single" ? "radiogroup" : "group"}
          aria-label={label}
          className="flex max-h-72 flex-col gap-0.5 overflow-y-auto"
        >
          {shown.map((option) => {
            const checked = value.includes(option.value);
            return (
              <label
                key={option.value}
                className="flex min-h-8 items-center gap-2 rounded-sm px-2 py-1 text-sm hover:bg-accent"
              >
                <input
                  type={mode === "single" ? "radio" : "checkbox"}
                  name={name}
                  checked={checked}
                  onChange={(event) => {
                    if (mode === "single") {
                      onChange([option.value]);
                      setOpen(false);
                      return;
                    }
                    onChange(
                      event.target.checked
                        ? options
                            .map((o) => o.value)
                            .filter((v) => v === option.value || value.includes(v))
                        : value.filter((v) => v !== option.value),
                    );
                  }}
                  className="size-4 shrink-0 accent-primary"
                />
                <span className="min-w-0 truncate">{option.label}</span>
              </label>
            );
          })}
          {shown.length === 0 ? (
            <p className="px-2 py-1.5 text-sm text-muted-foreground">
              <Trans>No option matches.</Trans>
            </p>
          ) : null}
        </div>
        {count > 0 ? (
          <>
            <div aria-hidden className="-mx-1 my-0.5 h-px bg-border" />
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                onChange([]);
                setOpen(false);
              }}
            >
              <Trans>Clear</Trans>
            </Button>
          </>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

export type SearchFacetOptions = {
  /** Other parameters a change of the facet drops, such as a page's cursor; `cursor` by default. */
  resets?: readonly string[];
};

/**
 * A facet held in one search parameter of the address, for `FacetFilter`'s
 * `value` and `onChange`: one value is the plain parameter, several are
 * the parameter repeated, none removes it. A change replaces the history
 * entry, so Back leaves the list rather than stepping through its filters,
 * and drops the page's cursor, since the old page means nothing under the
 * new filter.
 */
export function useSearchFacet(
  param: string,
  { resets = ["cursor"] }: SearchFacetOptions = {},
): Pick<FacetFilterProps, "value" | "onChange"> {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  return {
    value: valuesOf(search[param]),
    onChange: (values) =>
      void navigate({
        to: ".",
        search: (prev: Record<string, unknown>) => ({
          ...prev,
          ...Object.fromEntries(resets.map((reset) => [reset, undefined])),
          [param]: values.length === 0 ? undefined : values.length === 1 ? values[0] : values,
        }),
        replace: true,
      } as never),
  };
}

/**
 * Whether any of a list's facets is set, and how to unset them all, for
 * the toolbar's Reset: the same history entry is replaced and the page's
 * cursor dropped, as a single facet does.
 */
export function useSearchFacetsReset(
  params: readonly string[],
  { resets = ["cursor"] }: SearchFacetOptions = {},
): { filtered: boolean; onReset: () => void } {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  return {
    filtered: params.some((param) => valuesOf(search[param]).length > 0),
    onReset: () =>
      void navigate({
        to: ".",
        search: (prev: Record<string, unknown>) => ({
          ...prev,
          ...Object.fromEntries([...resets, ...params].map((key) => [key, undefined])),
        }),
        replace: true,
      } as never),
  };
}
