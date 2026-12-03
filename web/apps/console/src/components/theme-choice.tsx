import { Trans, useLingui } from "@lingui/react/macro";

import { SegmentedControl } from "@/components/ui/segmented-control";
import { isTheme, type Theme, themes } from "@/lib/theme";
import { useTheme } from "@/lib/use-theme";

/**
 * The theme, as a segmented control: the same choice as the personal
 * menu's, kept in this browser so the sign-in page shows it too.
 */
export function ThemeChoice() {
  const { t } = useLingui();
  const [theme, setTheme] = useTheme();
  const names: Record<Theme, string> = {
    light: t`Light`,
    dark: t`Dark`,
    // Told apart from the audit log's actor of the same name, which reads differently in Russian.
    system: t({ message: "System", context: "theme" }),
  };

  return (
    <div className="flex flex-col gap-2">
      <span aria-hidden className="text-sm font-medium">
        <Trans>Theme</Trans>
      </span>
      <SegmentedControl
        label={t`Theme`}
        options={themes.map((value) => ({ value, label: names[value] }))}
        value={theme}
        onValueChange={(value) => {
          if (isTheme(value)) setTheme(value);
        }}
      />
      <p className="text-sm text-muted-foreground">
        <Trans>System follows your device's setting.</Trans>
      </p>
    </div>
  );
}
