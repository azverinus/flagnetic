import { useLingui } from "@lingui/react/macro";
import {
  ChevronRightIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PanelLeftIcon,
} from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import {
  createContext,
  type ComponentProps,
  type ReactNode,
  useCallback,
  useContext,
  useId,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";

import { Button } from "@/components/ui/button";
import { overlayClassName } from "@/components/ui/overlay";
import { cn } from "@/lib/cn";
import {
  rememberSidebarCollapsed,
  rememberSidebarGroupOpen,
  sidebarCollapsed,
  sidebarGroupOpen,
} from "@/lib/preferences";
import { useReturnFocus } from "@/lib/return-focus";

/** Under this width the sidebar is a drawer instead of a column. */
// eslint-disable-next-line lingui/no-unlocalized-strings -- a media query, not text
const drawerQuery = "(max-width: 767px)";

function subscribeToDrawerWidth(notify: () => void): () => void {
  const query = typeof window.matchMedia === "function" ? window.matchMedia(drawerQuery) : null;
  query?.addEventListener("change", notify);
  return () => query?.removeEventListener("change", notify);
}

function isDrawerWidth(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(drawerQuery).matches;
}

type SidebarState = {
  /** Whether the sidebar is a drawer, because the window is narrow. */
  drawer: boolean;
  /** Whether the column is the icon rail. A drawer is never one. */
  collapsed: boolean;
  /** Whether the drawer is open. */
  drawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;
  /** Collapses or expands the column, and remembers the choice in this browser. */
  toggleCollapsed: () => void;
};

const SidebarContext = createContext<SidebarState | null>(null);

/** The sidebar's state, for what is rendered inside a `SidebarProvider`. */
export function useSidebar(): SidebarState {
  const state = useContext(SidebarContext);
  if (state === null) throw new Error("useSidebar needs a SidebarProvider around it.");
  return state;
}

/**
 * Holds what the sidebar and the controls around it share: whether the
 * column is the icon rail, which this browser remembers, and whether the
 * drawer a narrow window has instead is open.
 */
export function SidebarProvider({ children }: { children: ReactNode }) {
  const drawer = useSyncExternalStore(subscribeToDrawerWidth, isDrawerWidth, () => false);
  const [collapsed, setCollapsed] = useState(sidebarCollapsed);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // A window widened past the drawer's width closes the drawer for good,
  // so narrowing it again does not bring the drawer back over the page.
  const [wasDrawer, setWasDrawer] = useState(drawer);
  if (drawer !== wasDrawer) {
    setWasDrawer(drawer);
    if (!drawer) setDrawerOpen(false);
  }
  const toggleCollapsed = useCallback(() => {
    setCollapsed((was) => {
      rememberSidebarCollapsed(!was);
      return !was;
    });
  }, []);
  const state = useMemo<SidebarState>(
    () => ({
      drawer,
      collapsed: collapsed && !drawer,
      drawerOpen: drawer && drawerOpen,
      setDrawerOpen,
      toggleCollapsed,
    }),
    [drawer, collapsed, drawerOpen, toggleCollapsed],
  );
  return <SidebarContext.Provider value={state}>{children}</SidebarContext.Provider>;
}

/**
 * The sidebar: a panel floating 8 px inside the window's edge, raised on
 * its own surface with a hairline and a small shadow, 296 px wide and a
 * 64 px icon rail when collapsed. Under 768 px it is a drawer from the left
 * edge that traps focus while open and gives it back to what opened it.
 */
export function Sidebar({ children, className }: { children: ReactNode; className?: string }) {
  const { t } = useLingui();
  const { drawer, collapsed, drawerOpen, setDrawerOpen } = useSidebar();
  const focus = useReturnFocus();
  const column = (
    <aside
      aria-label={t`Sidebar`}
      data-collapsed={collapsed ? "" : undefined}
      className={cn(
        "flex h-full min-h-0 flex-col gap-1 bg-sidebar p-2",
        !drawer && "rounded-lg border shadow-card",
        className,
      )}
    >
      {children}
    </aside>
  );
  if (drawer) {
    return (
      <DialogPrimitive.Root open={drawerOpen} onOpenChange={setDrawerOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className={overlayClassName} />
          <DialogPrimitive.Content
            {...focus}
            aria-describedby={undefined}
            className="fixed inset-y-0 left-0 z-50 w-74 max-w-[85vw] bg-sidebar text-foreground shadow-lg"
          >
            <DialogPrimitive.Title className="sr-only">{t`Menu`}</DialogPrimitive.Title>
            {column}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    );
  }
  return (
    <div
      data-collapsed={collapsed ? "" : undefined}
      className={cn("shrink-0 p-2", collapsed ? "w-16" : "w-74")}
    >
      {column}
    </div>
  );
}

/**
 * The rest of the window beside the sidebar: the header, then the page in
 * a frame, an outer band on the sidebar's surface around an inner panel on
 * the page's surface with a shadow. Under 768 px, where the sidebar is not
 * beside it, the frame drops away and the page meets the window's edges.
 */
export function SidebarInset({
  header,
  children,
  className,
}: {
  header: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-1 flex-col overflow-hidden md:pr-2 md:pb-2", className)}>
      {header}
      <div className="flex min-h-0 flex-1 flex-col md:rounded-lg md:border md:bg-sidebar md:p-2.5">
        <div className="flex min-h-0 flex-1 overflow-hidden bg-background md:rounded-lg md:shadow-panel md:dark:border">
          {children}
        </div>
      </div>
    </div>
  );
}

/**
 * The header's button for the sidebar: it collapses the column to its
 * rail and expands it again, and in a narrow window opens the drawer.
 */
export function SidebarTrigger() {
  const { t } = useLingui();
  const { drawer, collapsed, drawerOpen, setDrawerOpen, toggleCollapsed } = useSidebar();
  if (drawer) {
    return (
      <Button
        variant="ghost"
        size="icon"
        className="shrink-0"
        aria-label={t`Open the sidebar`}
        aria-expanded={drawerOpen}
        onClick={() => setDrawerOpen(true)}
      >
        <PanelLeftIcon aria-hidden />
      </Button>
    );
  }
  return (
    <Button
      variant="ghost"
      size="icon"
      className="shrink-0"
      aria-label={collapsed ? t`Expand the sidebar` : t`Collapse the sidebar`}
      aria-expanded={!collapsed}
      onClick={toggleCollapsed}
    >
      {collapsed ? <PanelLeftOpenIcon aria-hidden /> : <PanelLeftCloseIcon aria-hidden />}
    </Button>
  );
}

/**
 * A labelled group of links, its label 32 px tall, sentence case and gone
 * from the rail.
 */
export function SidebarGroup({
  label,
  children,
  className,
}: {
  label?: string;
  children: ReactNode;
  className?: string;
}) {
  const { collapsed } = useSidebar();
  return (
    <div className={cn("flex flex-col gap-0.5 pt-3 first:pt-0", className)}>
      {label ? (
        <div
          className={cn(
            "flex h-8 items-center px-2 text-xs font-medium text-muted-foreground",
            collapsed && "sr-only",
          )}
        >
          {label}
        </div>
      ) : null}
      {children}
    </div>
  );
}

/**
 * A group of links that folds under its label, for screens set once and
 * visited rarely, such as settings. It opens by itself while one of its
 * screens is open, and otherwise stays as the member last left it in this
 * browser. In the rail there is no label to fold: its links stand as icons.
 */
export function SidebarCollapsibleGroup({
  id,
  label,
  current,
  attention,
  children,
}: {
  /** What this browser remembers the group's state under. */
  id: string;
  label: string;
  /** Whether one of the group's screens is open. */
  current: boolean;
  /** What waits in the group, shown beside its label while it is folded. */
  attention?: ReactNode;
  children: ReactNode;
}) {
  const { collapsed } = useSidebar();
  // One of its screens opens it whatever the member last chose; the
  // remembered state only decides elsewhere.
  const [open, setOpen] = useState(() => current || (sidebarGroupOpen(id) ?? false));
  const [wasCurrent, setWasCurrent] = useState(current);
  if (current !== wasCurrent) {
    setWasCurrent(current);
    if (current) setOpen(true);
  }
  const regionId = useId();
  if (collapsed) return <div className="flex flex-col gap-0.5 pt-3">{children}</div>;
  return (
    <div className="flex flex-col gap-0.5 pt-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={() => {
          setOpen(!open);
          rememberSidebarGroupOpen(id, !open);
        }}
        className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        <span className="flex-1 truncate">{label}</span>
        {open ? null : attention}
        <ChevronRightIcon
          aria-hidden
          className={cn("size-4 shrink-0 transition-transform", open && "rotate-90")}
        />
      </button>
      <div id={regionId} hidden={!open} className="ml-4 flex flex-col gap-0.5 border-l pl-2">
        {open ? children : null}
      </div>
    </div>
  );
}

/**
 * The look of a sidebar link, a row of 32 px: an icon, a name that the
 * rail keeps for screen readers only, and what waits there beside it. The
 * current one sits on a grey fill.
 */
export function sidebarLinkClassName(collapsed: boolean): string {
  return cn(
    "relative flex h-8 items-center gap-2 rounded-md px-2 text-sm text-foreground transition-colors hover:bg-foreground/[0.05] aria-[current=page]:bg-foreground/[0.08] aria-[current=page]:font-medium [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground aria-[current=page]:[&_svg]:text-foreground",
    collapsed && "justify-center px-0",
  );
}

/** The name of a sidebar link: shown in the column, read out in the rail. */
export function SidebarLinkLabel(props: ComponentProps<"span">) {
  const { collapsed } = useSidebar();
  return <span {...props} className={cn("truncate", collapsed && "sr-only", props.className)} />;
}
