import { Trans, useLingui } from "@lingui/react/macro";
import { XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { Button } from "@/components/ui/button";
import { overlayClassName } from "@/components/ui/overlay";
import { cn } from "@/lib/cn";
import { useReturnFocus } from "@/lib/return-focus";

/**
 * How wide a dialog is: `md` (32rem) for a confirmation or a short form,
 * `lg` (42rem) for a form of several fields, `2xl` (48rem) for creating
 * an object whose form has sections. Each stays inside a phone's width.
 */
export type DialogSize = "md" | "lg" | "2xl";

export type DialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The dialog's accessible name, rendered as its heading. */
  title: string;
  /** A sentence under the heading, read out as the dialog's description. */
  description?: ReactNode;
  size?: DialogSize;
  /**
   * Whether the member has entered something the dialog would lose: Escape,
   * the close button and Cancel then ask "Discard changes?" first. A
   * `DialogForm` inside reports its own form's state, so this is for a
   * dialog without one.
   */
  dirty?: boolean;
  /**
   * False for a dialog the member must act on before it goes: Escape is
   * refused and the frame has no close button. The one-time reveal of a
   * secret is one.
   */
  dismissible?: boolean;
  className?: string;
  children: ReactNode;
};

type Guard = {
  /** Records whether a form inside holds unsaved input. */
  setDirty: (dirty: boolean) => void;
  /** Runs `then`, after asking first while there is input to lose. */
  requestClose: (then: () => void) => void;
};

const GuardContext = createContext<Guard | null>(null);

/**
 * The guard of the dialog around the caller, for a form inside it whose
 * Cancel should ask before dropping input; null outside a dialog.
 */
export function useDialogGuard(): Guard | null {
  return useContext(GuardContext);
}

/**
 * Reports a form's unsaved input to the dialog around it, for as long as
 * the form is mounted.
 */
export function useDialogDirty(dirty: boolean): void {
  const guard = useDialogGuard();
  useEffect(() => {
    if (!guard) return;
    guard.setDirty(dirty);
    return () => guard.setDirty(false);
  }, [guard, dirty]);
}

const widths: Record<DialogSize, string> = {
  md: "w-[min(32rem,calc(100vw-2rem))]",
  lg: "w-[min(42rem,calc(100vw-2rem))]",
  "2xl": "w-[min(48rem,calc(100vw-2rem))]",
};

/**
 * The control a member fills first: the first one in the body that takes
 * input, or the chosen option when that is a group of radio buttons.
 */
function firstControl(body: HTMLElement | null): HTMLElement | null {
  const first = body?.querySelector<HTMLElement>(
    "input:not([type=hidden], :disabled, [readonly]), textarea:not(:disabled, [readonly]), [role=combobox]:not(:disabled)",
  );
  if (!(first instanceof HTMLInputElement) || first.type !== "radio") return first ?? null;
  const group = first.closest("fieldset") ?? first.parentElement;
  return group?.querySelector<HTMLElement>("input[type=radio]:checked:not(:disabled)") ?? first;
}

/**
 * A modal dialog, centred: focus moves in, to the first control when there
 * is one to fill, since the close button comes before it in the document;
 * it is trapped there, and comes back to what opened it. Its heading stays in place while the body
 * scrolls inside it, the actions pinned at the bottom. A click outside
 * never closes it, since a stray click must not lose what was typed;
 * Escape and the close button do, and ask first while there is unsaved
 * input.
 */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  size = "md",
  dirty = false,
  dismissible = true,
  className,
  children,
}: DialogProps) {
  const { t } = useLingui();
  const focus = useReturnFocus();
  const body = useRef<HTMLDivElement>(null);
  const [formDirty, setFormDirty] = useState(false);
  // What closing goes on to do once the member agrees to discard.
  const [asking, setAsking] = useState<(() => void) | null>(null);
  const unsaved = dirty || formDirty;
  const requestClose = (then: () => void) => {
    if (unsaved) setAsking(() => then);
    else then();
  };
  // The form inside asks through a guard that stays the same object, so
  // its effects do not run again on every render of the dialog.
  const latest = useRef(requestClose);
  useEffect(() => {
    latest.current = requestClose;
  });
  const guard = useMemo<Guard>(
    () => ({ setDirty: setFormDirty, requestClose: (then) => latest.current(then) }),
    [],
  );
  const close = () => requestClose(() => onOpenChange(false));

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        // Radix closes only on Escape and outside clicks, both handled below.
        if (next) onOpenChange(true);
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={overlayClassName} />
        <DialogPrimitive.Content
          {...focus}
          onOpenAutoFocus={(event) => {
            focus.onOpenAutoFocus();
            const control = firstControl(body.current);
            if (!control) return;
            event.preventDefault();
            control.focus();
          }}
          onEscapeKeyDown={(event) => {
            event.preventDefault();
            if (dismissible) close();
          }}
          onPointerDownOutside={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
          className={cn(
            "fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border bg-background text-foreground shadow-lg",
            widths[size],
            className,
          )}
        >
          <div className="flex shrink-0 items-start justify-between gap-4 px-6 pt-6 max-sm:px-4 max-sm:pt-4">
            <div className="flex min-w-0 flex-col gap-1">
              <DialogPrimitive.Title className="text-lg font-medium">{title}</DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="text-sm text-muted-foreground">
                  {description}
                </DialogPrimitive.Description>
              ) : null}
            </div>
            {dismissible ? (
              <button
                type="button"
                aria-label={t`Close`}
                onClick={close}
                className="-mt-1 -mr-2 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              >
                <XIcon aria-hidden className="size-4" />
              </button>
            ) : null}
          </div>
          <div
            ref={body}
            className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 pt-4 pb-6 max-sm:px-4 max-sm:pb-4"
          >
            <GuardContext.Provider value={guard}>{children}</GuardContext.Provider>
          </div>
          {asking ? (
            <Dialog
              open
              onOpenChange={(next) => {
                if (!next) setAsking(null);
              }}
              title={t`Discard changes?`}
              description={<Trans>What you entered here will be lost.</Trans>}
            >
              <DialogActions>
                <Button variant="outline" onClick={() => setAsking(null)}>
                  <Trans>Keep editing</Trans>
                </Button>
                <Button
                  variant="destructiveFilled"
                  onClick={() => {
                    const then = asking;
                    setAsking(null);
                    setFormDirty(false);
                    then();
                  }}
                >
                  <Trans>Discard</Trans>
                </Button>
              </DialogActions>
            </Dialog>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/**
 * The bottom of a dialog's body, where its actions sit: pinned while the
 * body scrolls, right-aligned, the one the dialog came for rightmost. It
 * sticks as far below the body's edge as the body's bottom padding, which
 * a sticky box keeps clear, so nothing scrolls into view under it.
 */
export const dialogFooterClassName =
  "sticky -bottom-6 z-10 -mx-6 mt-auto -mb-6 flex flex-wrap justify-end gap-2 border-t bg-background px-6 py-4 max-sm:-bottom-4 max-sm:-mx-4 max-sm:-mb-4 max-sm:px-4";

/** Where a dialog's actions sit: pinned at its bottom, the one it came for rightmost. */
export function DialogActions({ children }: { children: ReactNode }) {
  return <div className={dialogFooterClassName}>{children}</div>;
}
