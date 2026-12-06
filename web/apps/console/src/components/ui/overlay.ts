/**
 * What lies between the page and a modal surface over it (a dialog, a
 * sheet, the sidebar's drawer): the page blurred and slightly dimmed. A
 * browser that cannot blur dims it more instead, so the surface still
 * stands out.
 */
export const overlayClassName =
  "fixed inset-0 z-50 bg-black/50 supports-backdrop-filter:bg-black/10 supports-backdrop-filter:backdrop-blur-xs";
