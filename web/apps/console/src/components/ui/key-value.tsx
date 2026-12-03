import { createContext, type ReactNode, useContext, useId } from "react";

import { cn } from "@/lib/cn";

type Layout = "rows" | "columns";

const Settings = createContext<{ layout: Layout; named: boolean }>({
  layout: "rows",
  named: false,
});

export type KeyValueProps = {
  /**
   * "rows" (the default) puts each term beside its value, the terms in one
   * column; "columns" puts each value under its term and flows the pairs
   * across the width, for a few short facts.
   */
  layout?: Layout;
  /**
   * Names each value by its term, so assistive technology and a test find
   * a value by what it is, as in a result read fact by fact. Off where a
   * term repeats the label of a field on the same page.
   */
  named?: boolean;
  className?: string;
  /** `KeyValueItem`s. */
  children: ReactNode;
};

/** Facts about one object as a definition list: a term and its value. */
export function KeyValue({ layout = "rows", named = false, className, children }: KeyValueProps) {
  return (
    <Settings.Provider value={{ layout, named }}>
      <dl
        className={cn(
          "text-sm",
          layout === "rows"
            ? "flex flex-col gap-3"
            : "grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-x-8 gap-y-3",
          className,
        )}
      >
        {children}
      </dl>
    </Settings.Provider>
  );
}

/** One term and its value. */
export function KeyValueItem({
  term,
  children,
  className,
}: {
  term: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const { layout, named } = useContext(Settings);
  const id = useId();
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-0.5",
        layout === "rows" && "sm:grid sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-4",
        className,
      )}
    >
      <dt id={named ? id : undefined} className="text-muted-foreground">
        {term}
      </dt>
      <dd aria-labelledby={named ? id : undefined} className="min-w-0 break-words">
        {children}
      </dd>
    </div>
  );
}
