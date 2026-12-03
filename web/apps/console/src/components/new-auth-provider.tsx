import type { AuthProvider, AuthProviderKind } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";

import { AuthProviderForm } from "@/components/auth-provider-form";
import { SamlProviderForm } from "@/components/saml-provider-form";
import { ChoiceCards } from "@/components/ui/choice-cards";

export type NewAuthProviderProps = {
  onCancel: () => void;
  /** The provider as it was created. */
  onSaved: (saved: AuthProvider) => void;
};

/**
 * A new auth provider, of the protocol the identity provider speaks: the
 * choice comes first, and the form below asks what that protocol needs.
 * The choice sits outside the form, so changing it keeps the focus on it.
 */
export function NewAuthProvider({ onCancel, onSaved }: NewAuthProviderProps) {
  const { t } = useLingui();
  const [kind, setKind] = useState<AuthProviderKind>("oidc");
  // The form takes the focus when the dialog opens, and leaves it on the
  // choice once the member changes the protocol.
  const [chosen, setChosen] = useState(false);
  return (
    <div className="flex flex-col gap-5">
      <ChoiceCards
        label={<Trans>Protocol</Trans>}
        columns={2}
        value={kind}
        onChange={(value) => {
          setKind(value as AuthProviderKind);
          setChosen(true);
        }}
        options={[
          {
            value: "oidc",
            title: t`OpenID Connect`,
            description: t`Okta, Entra ID, Google Workspace, Keycloak and most others. You enter an issuer URL, a client ID and a secret.`,
          },
          {
            value: "saml",
            title: t`SAML`,
            description: t`For an identity provider or a policy that asks for SAML 2.0. You exchange metadata documents.`,
          },
        ]}
      />
      {kind === "oidc" ? (
        <AuthProviderForm
          layout="dialog"
          autoFocus={!chosen}
          onCancel={onCancel}
          onSaved={onSaved}
        />
      ) : (
        <SamlProviderForm
          layout="dialog"
          autoFocus={!chosen}
          onCancel={onCancel}
          onSaved={onSaved}
        />
      )}
    </div>
  );
}
