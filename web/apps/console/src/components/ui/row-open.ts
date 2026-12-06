import type { MouseEvent } from "react";

/**
 * Marks the link or button of a table's row that opens what the row is
 * about: spread on it, and a click anywhere in the row presses it. The
 * link stays what the keyboard and a screen reader use, so the row itself
 * is no control and takes no focus.
 */
export const opensRow = { "data-opens-row": "" };

/** What in a row acts on its own: a click on it is never the row's. */
const controls = [
  "a",
  "button",
  "input",
  "select",
  "textarea",
  "label",
  "summary",
  "[role=button]",
  "[role=switch]",
  "[tabindex]",
].join(",");

function openerFor(event: MouseEvent<HTMLTableRowElement>): HTMLElement | null {
  const row = event.currentTarget;
  const target = event.target as Element;
  // React also bubbles here the clicks in a menu or a dialog the row
  // opened, which are elsewhere in the document.
  if (event.defaultPrevented || !row.contains(target)) return null;
  const control = target.closest(controls);
  if (control && row.contains(control)) return null;
  return row.querySelector<HTMLElement>("[data-opens-row]");
}

/**
 * The handlers and the class of a row that opens from anywhere in it. A
 * row without an element marked by {@link opensRow} does nothing and shows
 * no pointer. Selecting text in the row does not open it; the modifier
 * keys and the middle button open a link in a new tab, as on the link.
 */
export const rowOpenProps = {
  className: "has-data-opens-row:cursor-pointer",
  onClick: (event: MouseEvent<HTMLTableRowElement>) => {
    const opener = openerFor(event);
    if (!opener || window.getSelection()?.type === "Range") return;
    // Focused first, so a sheet or a dialog gives focus back to it.
    opener.focus({ preventScroll: true });
    const { ctrlKey, metaKey, shiftKey } = event;
    opener.dispatchEvent(
      new window.MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        ctrlKey,
        metaKey,
        shiftKey,
      }),
    );
  },
  onAuxClick: (event: MouseEvent<HTMLTableRowElement>) => {
    const opener = event.button === 1 ? openerFor(event) : null;
    if (opener instanceof HTMLAnchorElement) window.open(opener.href, "_blank", "noopener");
  },
};
