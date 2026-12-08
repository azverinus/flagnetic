import { useLingui } from "@lingui/react/macro";
import { XIcon } from "lucide-react";
import { type Ref, useEffect, useImperativeHandle, useRef } from "react";

import { cn } from "@/lib/cn";

/** A list as it is being typed: what is in it, and the text not added to it yet. */
export type TagsValue = { items: string[]; typing: string };

export type TagsInputProps = {
  value: TagsValue;
  onChange: (value: TagsValue) => void;
  /** What a typed or pasted text holds, in the form it is stored in. */
  split: (text: string) => string[];
  /** What is wrong with one item, as a sentence; the text then stays to be corrected. */
  check?: (item: string) => string | undefined;
  /** Told what `check` found when a text was about to be added, and nothing once it was. */
  onChecked?: (problem: string | undefined) => void;
  /** Whether a space or a comma ends an item, for items that hold neither. */
  words?: boolean;
  /** An example, shown while the list is empty. */
  placeholder?: string;
  onBlur?: () => void;
  ref?: Ref<{ focus: () => void }>;
  id?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
};

/**
 * A short list typed into one field: Enter or leaving the field adds what
 * was typed, Backspace in the empty text takes the last item back to be
 * corrected, and each item has a button that removes it. What is not added
 * yet is part of the value, so a form saved with the text still standing
 * there saves that too.
 */
export function TagsInput({
  value,
  onChange,
  split,
  check,
  onChecked,
  words = false,
  placeholder,
  onBlur,
  ref,
  id,
  "aria-describedby": describedBy,
  "aria-invalid": invalid,
}: TagsInputProps) {
  const { t } = useLingui();
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus() }), []);
  const { items, typing } = value;

  const add = (text: string) => {
    const added = split(text);
    if (added.length === 0) {
      if (text !== "") onChange({ items, typing: "" });
      return;
    }
    const problem = added.map((item) => check?.(item)).find(Boolean);
    onChange(
      problem
        ? { items, typing: text.trim() }
        : { items: [...new Set([...items, ...added])], typing: "" },
    );
    // After the change, which a form takes as the old problem being gone.
    onChecked?.(problem);
  };

  // A list that grows moves what is under it. When a press of the mouse is
  // what leaves the field, the item is added once the press has become a
  // click, or the button pressed would move away and never be clicked.
  const pressed = useRef(false);
  const left = useRef(false);
  const latest = useRef({ add, typing });
  useEffect(() => {
    latest.current = { add, typing };
  });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const press = () => {
      pressed.current = true;
    };
    const release = () => {
      pressed.current = false;
      if (!left.current) return;
      left.current = false;
      // The click follows the release, and may have saved or cleared the text.
      timer = setTimeout(() => {
        if (latest.current.typing !== "") latest.current.add(latest.current.typing);
      });
    };
    document.addEventListener("mousedown", press, true);
    document.addEventListener("mouseup", release, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("mousedown", press, true);
      document.removeEventListener("mouseup", release, true);
    };
  }, []);

  return (
    <div
      // A click beside the text lands in the field, as in any other input.
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        input.current?.focus();
      }}
      className={cn(
        "flex min-h-9 w-full cursor-text flex-wrap items-center gap-1.5 rounded-md border border-input bg-background px-2 py-1 text-sm shadow-xs transition-colors has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-ring",
        invalid && "border-destructive",
      )}
    >
      {items.map((item) => (
        <span
          key={item}
          className="flex min-w-0 items-center gap-0.5 rounded-sm border bg-muted/60 py-0.5 pl-1.5 font-mono text-xs"
        >
          <span className="min-w-0 break-all">{item}</span>
          <button
            type="button"
            aria-label={t`Remove ${item}`}
            onClick={() => {
              onChange({ items: items.filter((other) => other !== item), typing });
              input.current?.focus();
            }}
            className="grid size-6 shrink-0 -my-1 cursor-pointer place-items-center rounded-sm text-muted-foreground hover:text-foreground"
          >
            <XIcon aria-hidden className="size-3" />
          </button>
        </span>
      ))}
      <input
        ref={input}
        id={id}
        type="text"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        aria-describedby={describedBy}
        aria-invalid={invalid}
        placeholder={items.length === 0 ? placeholder : undefined}
        value={typing}
        onChange={(event) => {
          const text = event.target.value;
          if (words && /\S[\s,]$/.test(text)) add(text);
          else onChange({ items, typing: text });
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && typing.trim() !== "") {
            // Adds the item in place of sending the form.
            event.preventDefault();
            add(typing);
          } else if (event.key === "Backspace" && typing === "" && items.length > 0) {
            event.preventDefault();
            onChange({ items: items.slice(0, -1), typing: items[items.length - 1]! });
          }
        }}
        onPaste={(event) => {
          // The browser drops the line breaks of what is pasted into one
          // line, which would join the items of a list.
          const text = event.clipboardData.getData("text");
          if (split(text).length < 2) return;
          event.preventDefault();
          add(`${typing}${text}`);
        }}
        onBlur={() => {
          if (pressed.current) left.current = true;
          else if (typing !== "") add(typing);
          onBlur?.();
        }}
        className="h-6 min-w-32 flex-1 bg-transparent px-1 font-mono text-xs outline-none placeholder:text-muted-foreground"
      />
    </div>
  );
}
