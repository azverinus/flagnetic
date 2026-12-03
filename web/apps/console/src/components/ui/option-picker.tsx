import { ChevronDownIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export type OptionPickerOption = { value: string; label: string };

export type OptionPickerProps = {
  /** What is picked, such as "Range", before the choice on the button. */
  label: string;
  value: string;
  options: readonly OptionPickerOption[];
  onChange: (value: string) => void;
};

/**
 * One choice among a few that changes what a page or card shows, such as
 * a chart's range: a button reading "Range: Last 30 days" that opens the
 * choices as a radio menu. It takes the height of the buttons beside it.
 */
export function OptionPicker({ label, value, options, onChange }: OptionPickerProps) {
  const current = options.find((option) => option.value === value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm">
          <span className="text-muted-foreground">{label}:</span>{" "}
          {current ? <span>{current.label}</span> : null}
          <ChevronDownIcon aria-hidden className="text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" aria-label={label}>
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
