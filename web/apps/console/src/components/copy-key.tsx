import { useLingui } from "@lingui/react/macro";
import { CopyIcon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";

/**
 * A key as code shows it, with a small button that puts it on the
 * clipboard and says so; a browser that refuses the clipboard is said to,
 * and the key stays on the screen to select.
 */
export function CopyKey({ value }: { value: string }) {
  const { t } = useLingui();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t`Copied to the clipboard.`);
    } catch {
      toast.error(t`The browser refused the clipboard. Select the key and copy it by hand.`);
    }
  };
  return (
    <span className="inline-flex min-w-0 items-center gap-0.5">
      <code className="truncate font-mono text-[12.5px] text-foreground">{value}</code>
      <Button
        variant="ghost"
        size="icon"
        className="size-6 text-muted-foreground"
        aria-label={t`Copy key`}
        title={t`Copy key`}
        onClick={() => void copy()}
      >
        <CopyIcon aria-hidden className="size-3.5" />
      </Button>
    </span>
  );
}
