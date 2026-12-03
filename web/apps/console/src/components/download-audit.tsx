import { Trans } from "@lingui/react/macro";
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
};

/**
 * Downloads every entry the applied filters match, as JSON Lines or CSV,
 * from a "Download" menu. A refusal, such as a filter matching more than
 * the server's cap, is toasted with the way out.
 */
export function DownloadAudit({ scope, search }: DownloadAuditProps) {
  const download = useMutation({
    mutationFn: (format: AuditFormat) => downloadAudit(scope, search, format),
    // A download changes nothing, so the logs shown stay as they are.
    meta: { readsAuditAgain: false },
  });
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
