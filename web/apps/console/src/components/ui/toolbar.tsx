import { Trans, useLingui } from "@lingui/react/macro";
import { XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { SearchField } from "@/components/search-field";
import { Button } from "@/components/ui/button";
import { Select, SelectItem } from "@/components/ui/select";

/** A facet in force that the toolbar does not hold itself, as a chip. */
export type ToolbarChip = {
  /** What identifies the facet to `onRemoveChip`. */
  id: string;
  /** The facet and its choice in words, such as "Type: String". */
  label: string;
};

export type FacetSortOption = { value: string; label: string };

export type ToolbarProps = {
  search?: {
    value: string;
    onChange: (q: string) => void;
    placeholder: string;
  };
  sort?: {
    value: string;
    options: readonly FacetSortOption[];
    onChange: (value: string) => void;
  };
  /** The list's facets after the search, each a `FacetFilter`. */
  facets?: ReactNode;
  /**
   * Facets in force that live outside the toolbar, such as in a context
   * panel, each a chip that removes it.
   */
  chips?: readonly ToolbarChip[];
  onRemoveChip?: (id: string) => void;
  /** Whether any of `facets` is set. */
  filtered?: boolean;
  /** Unsets every facet, the chips' included; offered while any is set. */
  onReset?: () => void;
  /** Controls at the toolbar's end, such as a download or a view switch. */
  actions?: ReactNode;
};

/**
 * A list's one-row toolbar: search first, then the facets, then "Reset"
 * while any facet is set, and the list's own controls at the end. It wraps
 * onto a second line rather than widen the page.
 */
export function Toolbar({
  search,
  sort,
  facets,
  chips = [],
  onRemoveChip,
  filtered = false,
  onReset,
  actions,
}: ToolbarProps) {
  const { t } = useLingui();
  return (
    <div className="flex flex-wrap items-center gap-2">
      {search ? (
        <SearchField
          hideLabel
          value={search.value}
          onChange={search.onChange}
          placeholder={search.placeholder}
        />
      ) : null}
      {sort ? (
        <Select
          aria-label={t`Sort by`}
          className="w-44"
          value={sort.value}
          onValueChange={sort.onChange}
        >
          {sort.options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </Select>
      ) : null}
      {facets}
      {chips.length > 0 ? (
        <ul aria-label={t`Filters in force`} className="flex flex-wrap items-center gap-1.5">
          {chips.map((chip) => {
            const { label } = chip;
            return (
              <li
                key={chip.id}
                className="flex h-7 items-center gap-1 rounded-md border bg-card pr-0.5 pl-2 text-xs"
              >
                <span className="truncate">{chip.label}</span>
                {onRemoveChip ? (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-6"
                    aria-label={t`Remove the filter ${label}`}
                    onClick={() => onRemoveChip(chip.id)}
                  >
                    <XIcon aria-hidden className="size-3.5" />
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {onReset && (filtered || chips.length > 0) ? (
        <Button variant="ghost" size="sm" onClick={onReset}>
          <Trans>Reset</Trans>
          <XIcon aria-hidden />
        </Button>
      ) : null}
      {actions ? <div className="ml-auto flex items-center gap-2">{actions}</div> : null}
    </div>
  );
}
