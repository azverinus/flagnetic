import type { AuthProvider } from "@flagnetic/api";
import { zodResolver } from "@hookform/resolvers/zod";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";

import { ExperimentalBadge } from "@/components/experimental-badge";
import { ProviderIcon } from "@/components/provider-icon";
import { ProviderTypeName } from "@/components/provider-facts";
import { type ChoiceCard, ChoiceCards } from "@/components/ui/choice-cards";
import { DialogForm } from "@/components/ui/dialog-form";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  authProviderApi,
  authProvidersKey,
  draftBody,
  featureOfType,
  isPreset,
  type NewProviderForm,
  newProviderSchema,
  presetTypes,
  protocolTypes,
  type ProviderType,
  shownAtFields,
  slugOf,
  violationWithin,
} from "@/lib/auth-providers";
import { ApiError } from "@/lib/errors";
import { useExperimentalFeatures } from "@/lib/experimental-features";
import { useListMutation } from "@/lib/mutations";

export type NewAuthProviderProps = {
  onCancel: () => void;
  /** The draft as it was created. */
  onSaved: (saved: AuthProvider) => void;
};

/** A name somebody might give a provider of a protocol; a preset brings its own. */
/* eslint-disable lingui/no-unlocalized-strings -- proper names */
const examples: Partial<Record<ProviderType, string>> = {
  oidc: "Okta",
  oauth2: "Acme ID",
  saml: "Entra ID",
};
/* eslint-enable lingui/no-unlocalized-strings */

/**
 * A new auth provider: what members will sign in with, its name and its
 * slug. Everything else is asked on the page of the draft this creates,
 * where there is room to explain it. What belongs to an experimental
 * feature is offered only while the feature is on.
 */
export function NewAuthProvider({ onCancel, onSaved }: NewAuthProviderProps) {
  const { i18n, t } = useLingui();
  const features = useExperimentalFeatures();
  const offered = (type: ProviderType) => {
    const feature = featureOfType(type);
    return feature === null || features.includes(feature);
  };
  const presets = presetTypes.filter(offered);
  const protocols = protocolTypes.filter(offered);

  const presetNames = { github: t`GitHub`, google: t`Google`, yandex: t`Yandex` };
  const suggested = (type: ProviderType): NewProviderForm =>
    isPreset(type)
      ? { display_name: presetNames[type], slug: type }
      : { display_name: "", slug: "" };

  const [type, setType] = useState<ProviderType>(presets[0] ?? "oidc");
  const form = useForm<NewProviderForm>({
    resolver: zodResolver(newProviderSchema(i18n)),
    defaultValues: suggested(type),
  });
  const { errors, dirtyFields, isDirty } = form.formState;
  const save = useListMutation(
    (values: NewProviderForm) => authProviderApi.create(draftBody(type, values)),
    authProvidersKey,
    onSaved,
  );
  const name = useWatch({ control: form.control, name: "display_name" }).trim();
  const button = name === "" ? "…" : name;

  const choose = (next: ProviderType) => {
    setType(next);
    save.reset();
    // What the admin typed is theirs; a name a preset brought goes with it.
    const kept = form.getValues();
    const fresh = suggested(next);
    form.reset(fresh);
    if (dirtyFields.display_name) {
      form.setValue("display_name", kept.display_name, { shouldDirty: true });
      form.setValue("slug", kept.slug, { shouldDirty: dirtyFields.slug === true });
    } else if (dirtyFields.slug) {
      form.setValue("slug", kept.slug, { shouldDirty: true });
    }
  };

  const descriptions: Record<ProviderType, string> = {
    github: t`Accounts of your GitHub organizations and teams`,
    google: t`Google Workspace accounts of your company`,
    yandex: t`Yandex ID accounts with your company's addresses`,
    oidc: t`Okta, Entra ID, Keycloak, GitLab and most company sign-ins. Try this first`,
    oauth2: t`A service with a sign-in but no OpenID Connect. You enter three addresses`,
    saml: t`When your identity provider or a policy asks for SAML 2.0`,
  };
  const card = (each: ProviderType): ChoiceCard => ({
    value: each,
    icon: <ProviderIcon icon={isPreset(each) ? each : each === "saml" ? "shield" : "key"} />,
    title: <ProviderTypeName type={each} />,
    badge: featureOfType(each) === null ? undefined : <ExperimentalBadge />,
    description: descriptions[each],
  });

  const refusal = save.error instanceof ApiError ? save.error : undefined;
  // A slug already taken has no violation to point at: say it under the slug.
  const taken = refusal?.code === "already_exists";
  const slug = form.register("slug");
  const displayName = form.register("display_name");
  return (
    <DialogForm
      dirty={isDirty}
      onSubmit={form.handleSubmit((values) => save.mutate(values))}
      onCancel={onCancel}
      submitLabel={<Trans>Create draft</Trans>}
      pending={save.isPending}
      refusal={taken || shownAtFields(refusal, ["/display_name", "/slug"]) ? undefined : save.error}
    >
      <ChoiceCards
        label={<Trans>What members sign in with</Trans>}
        columns={protocols.length === 2 && presets.length === 0 ? 2 : 3}
        value={type}
        onChange={(next) => choose(next as ProviderType)}
        options={
          presets.length === 0
            ? protocols.map(card)
            : [
                { label: <Trans>Ready-made</Trans>, options: presets.map(card) },
                {
                  label: <Trans>Any other, by the protocol it speaks</Trans>,
                  options: protocols.map(card),
                },
              ]
        }
      />
      <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
        <Field
          label={<Trans>Name</Trans>}
          hint={<Trans>What the button says: “Sign in with {button}”</Trans>}
          error={errors.display_name?.message}
          refusal={refusal}
          pointer="/display_name"
        >
          <Input
            autoComplete="off"
            placeholder={examples[type]}
            {...displayName}
            onChange={(event) => {
              void displayName.onChange(event);
              // The slug follows the name until the admin writes their own.
              if (!dirtyFields.slug) {
                form.resetField("slug", { defaultValue: slugOf(event.target.value) });
              }
            }}
          />
        </Field>
        <Field
          label={<Trans>Slug</Trans>}
          hint={<Trans>Part of the address you register at the provider; it never changes</Trans>}
          error={
            errors.slug?.message ??
            violationWithin(i18n, refusal, "/slug") ??
            (taken ? t`A provider with this slug already exists.` : undefined)
          }
        >
          <Input autoComplete="off" spellCheck={false} className="font-mono text-xs" {...slug} />
        </Field>
      </div>
    </DialogForm>
  );
}
