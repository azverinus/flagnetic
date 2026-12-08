import { Trans, useLingui } from "@lingui/react/macro";
import { Fragment, type ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import type { GuideStepNumber, ProviderState, ProviderType } from "@/lib/auth-providers";

/** Where the provider is in its life, and whether the sign-in page offers it. */
export function ProviderStateBadge({ state }: { state: ProviderState }) {
  switch (state) {
    case "enabled":
      return (
        <Badge>
          <Trans>Enabled</Trans>
        </Badge>
      );
    case "draft":
      return (
        <Badge variant="muted">
          <Trans context="auth provider">Draft</Trans>
        </Badge>
      );
    case "disabled":
      return (
        <Badge variant="muted">
          <Trans>Disabled</Trans>
        </Badge>
      );
    case "feature_off":
      return (
        <Badge variant="warning">
          <Trans>Feature off</Trans>
        </Badge>
      );
  }
}

/** What the provider was created as: its preset, or the protocol it speaks. */
export function ProviderTypeName({ type }: { type: ProviderType }) {
  switch (type) {
    case "github":
      return <Trans>GitHub</Trans>;
    case "google":
      return <Trans>Google</Trans>;
    case "yandex":
      return <Trans>Yandex</Trans>;
    case "oidc":
      return <Trans>OpenID Connect</Trans>;
    case "oauth2":
      return <Trans>OAuth 2.0</Trans>;
    case "saml":
      return <Trans>SAML</Trans>;
  }
}

/** A name another system gives something, such as a domain or a group, in mono. */
export function Code({ children }: { children: ReactNode }) {
  return <code className="font-mono text-xs wrap-anywhere">{children}</code>;
}

/** Names of that kind one after another, as a list that is no part of a sentence. */
export function Codes({ values }: { values: readonly string[] }) {
  return values.map((value, index) => (
    <span key={value}>
      {index > 0 ? ", " : null}
      <Code>{value}</Code>
    </span>
  ));
}

/** A few things inside a sentence, joined as the member's language joins a list. */
export function Listed({ items, or = false }: { items: readonly ReactNode[]; or?: boolean }) {
  const { i18n } = useLingui();
  const format = new Intl.ListFormat(i18n.locale, { type: or ? "disjunction" : "conjunction" });
  // The format takes strings, so it is given the positions and answers where
  // each goes between the words that join them.
  const parts = format.formatToParts(items.map((_, index) => String(index)));
  return parts.map((part, at) => (
    <Fragment key={at}>{part.type === "element" ? items[Number(part.value)] : part.value}</Fragment>
  ));
}

/** Words of a sentence that open the step they name. */
export function StepLink({
  step,
  onGo,
  children,
}: {
  step: GuideStepNumber;
  onGo: (step: GuideStepNumber) => void;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      className="cursor-pointer text-foreground underline"
      onClick={() => onGo(step)}
    >
      {children}
    </button>
  );
}
