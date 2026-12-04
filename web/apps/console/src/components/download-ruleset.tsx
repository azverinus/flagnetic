import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation } from "@tanstack/react-query";
import { DownloadIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { FormRefusal } from "@/components/ui/form-page";
import { downloadRuleset } from "@/lib/ruleset-file";

export type DownloadRulesetProps = {
  project: string;
  environment: string;
};

/**
 * Saves the environment's ruleset, the document a server SDK holds, as a
 * file for a test helper or an offline evaluation. A dialog first says what
 * the document is; a refusal is shown in it, and the dialog stays open so
 * the download can be asked again.
 */
export function DownloadRuleset({ project, environment }: DownloadRulesetProps) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const download = useMutation({
    mutationFn: () => downloadRuleset(project, environment),
    meta: { toast: false },
    onSuccess: () => setOpen(false),
  });
  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          download.reset();
          setOpen(true);
        }}
      >
        <DownloadIcon aria-hidden />
        <Trans>Download ruleset</Trans>
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={t`Download ruleset`}
        description={
          <Trans>
            The ruleset is the document a server SDK downloads from this environment: every flag's
            configuration here and the segments its rules name. Use it to bootstrap an SDK or to see
            exactly what is served.
          </Trans>
        }
      >
        <FormRefusal refusal={download.error} />
        <DialogActions>
          <Button variant="outline" onClick={() => setOpen(false)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button disabled={download.isPending} onClick={() => download.mutate()}>
            <DownloadIcon aria-hidden />
            <Trans>Download JSON</Trans>
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
