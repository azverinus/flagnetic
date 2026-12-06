import { Trans } from "@lingui/react/macro";
import { useRouterState } from "@tanstack/react-router";
import { type ReactNode, useEffect } from "react";

import { Breadcrumb } from "@/components/breadcrumb";
import { InstanceNavigation, ProjectNavigation } from "@/components/navigation";
import { PersonalMenu } from "@/components/personal-menu";
import { ProjectSwitcher } from "@/components/project-switcher";
import {
  Sidebar,
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { useShellProject } from "@/lib/use-shell-project";

/**
 * The frame of every signed-in page: the floating sidebar, then the 48 px
 * header (the sidebar's toggle and the breadcrumb) over the page in its
 * frame. The page's column is positioned, so what anchors to it (the bar
 * of unsaved changes) never covers the sidebar.
 */
export function AppShell({ children }: { children: ReactNode }) {
  return (
    <SidebarProvider>
      <NavigationProgress />
      <div className="flex h-dvh overflow-hidden bg-background">
        <a
          href="#main"
          className="sr-only z-50 rounded-md bg-background px-3 py-2 focus:not-sr-only focus:absolute focus:top-2 focus:left-2"
        >
          <Trans>Skip to content</Trans>
        </a>
        <ShellSidebar />
        <SidebarInset
          header={
            <header className="flex h-12 shrink-0 items-center gap-2 px-2 md:px-0">
              <SidebarTrigger />
              <span aria-hidden className="h-4 w-px shrink-0 bg-border" />
              <Breadcrumb />
            </header>
          }
        >
          <main id="main" tabIndex={-1} className="relative min-w-0 flex-1 overflow-auto">
            {children}
          </main>
        </SidebarInset>
      </div>
    </SidebarProvider>
  );
}

/**
 * The line across the top of the window while a navigation waits for its
 * screen's data. The screen before stays until then, so without the line a
 * slow answer would look like a click that did nothing; a quick one opens
 * the screen before the line shows.
 */
function NavigationProgress() {
  const loading = useRouterState({ select: (state) => state.isLoading });
  if (!loading) return null;
  return (
    <div
      aria-hidden
      data-slot="navigation-progress"
      className="navigation-progress pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 bg-primary"
    />
  );
}

/**
 * What the sidebar holds, top to bottom: the project switcher, the
 * project's screens and the instance's, then the account row.
 */
function ShellSidebar() {
  const { collapsed, setDrawerOpen } = useSidebar();
  const { key: project } = useShellProject();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  // A drawer closes once a link has taken the member elsewhere.
  useEffect(() => {
    setDrawerOpen(false);
  }, [pathname, setDrawerOpen]);
  return (
    <Sidebar>
      <ProjectSwitcher />
      <div className="-mx-2 flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pt-2">
        {project ? <ProjectNavigation project={project} /> : null}
        <InstanceNavigation />
      </div>
      <PersonalMenu collapsed={collapsed} />
    </Sidebar>
  );
}
