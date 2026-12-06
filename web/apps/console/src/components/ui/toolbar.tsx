import { Trans, useLingui } from "@lingui/react/macro";
import { XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { SearchField } from "@/components/search-field";
import { Button } from "@/components/ui/button";
import { Select, SelectItem } from "@/components/ui/select";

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
  /** Whether any of `facets` is set. */
  filtered?: boolean;
  /** Unsets every facet; offered while any is set. */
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
      {onReset && filtered ? (
        <Button variant="ghost" size="sm" onClick={onReset}>
          <Trans>Reset</Trans>
          <XIcon aria-hidden />
        </Button>
      ) : null}
      {actions ? <div className="ml-auto flex items-center gap-2">{actions}</div> : null}
    </div>
  );
}
