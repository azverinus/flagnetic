import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation } from "@tanstack/react-query";
import { ChevronDownIcon, DownloadIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { AuditSearch } from "@/lib/audit";
import { type AuditFileScope, type AuditFormat, downloadAudit } from "@/lib/audit-file";

export type DownloadAuditProps = {
  scope: AuditFileScope;
  /** The filters applied now; the page is ignored. */
  search: AuditSearch;
  /**
   * A "Download" menu, as a log's header holds it, or both formats as
   * buttons side by side, where the download is the point of the place,
   * such as before deleting a project.
   */
  as?: "menu" | "buttons";
};

/**
 * Downloads every entry the applied filters match, as JSON Lines or CSV,
 * from a "Download" menu or two buttons. A refusal, such as a filter matching more than
 * the server's cap, is toasted with the way out.
 */
export function DownloadAudit({ scope, search, as = "menu" }: DownloadAuditProps) {
  const { t } = useLingui();
  const download = useMutation({
    mutationFn: (format: AuditFormat) => downloadAudit(scope, search, format),
    // A download changes nothing, so the logs shown stay as they are.
    meta: { readsAuditAgain: false },
  });
  if (as === "buttons") {
    const button = (format: AuditFormat, label: ReactNode) => (
      <Button
        variant="outline"
        disabled={download.isPending}
        onClick={() => download.mutate(format)}
      >
        <DownloadIcon aria-hidden />
        {label}
      </Button>
    );
    return (
      <div
        role="group"
        aria-label={t`Download the audit log`}
        className="flex flex-wrap justify-end gap-2"
      >
        {button("jsonl", <Trans>Download JSON Lines</Trans>)}
        {button("csv", <Trans>Download CSV</Trans>)}
      </div>
    );
  }
  const item = (format: AuditFormat, label: ReactNode) => (
    <DropdownMenuItem onSelect={() => download.mutate(format)}>{label}</DropdownMenuItem>
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" disabled={download.isPending}>
          <DownloadIcon aria-hidden />
          <Trans>Download</Trans>
          <ChevronDownIcon aria-hidden className="text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {item("jsonl", <Trans>Download JSON Lines</Trans>)}
        {item("csv", <Trans>Download CSV</Trans>)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
