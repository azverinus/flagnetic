import type { AuthProvider, AuthProviderIcon } from "@flagnetic/api";
import { zodResolver } from "@hookform/resolvers/zod";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { z } from "zod";

import { ProviderIcon } from "@/components/provider-icon";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { DialogForm } from "@/components/ui/dialog-form";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  authProviderApi,
  authProvidersKey,
  displayNameSchema,
  shownAtFields,
} from "@/lib/auth-providers";
import { useListMutation } from "@/lib/mutations";

/** Every icon a provider can have, the marks people know by sight first. */
const icons: Record<AuthProviderIcon, MessageDescriptor> = {
  github: msg`GitHub`,
  google: msg`Google`,
  yandex: msg`Yandex`,
  gitlab: msg`GitLab`,
  microsoft: msg`Microsoft`,
  okta: msg`Okta`,
  keycloak: msg`Keycloak`,
  authentik: msg`Authentik`,
  key: msg({ message: "Key", context: "icon" }),
  shield: msg({ message: "Shield", context: "icon" }),
  building: msg({ message: "Building", context: "icon" }),
};

const iconNames = Object.keys(icons) as AuthProviderIcon[];

type AppearanceForm = { display_name: string; icon: AuthProviderIcon };

/** How members meet the provider: its name and icon, with the button they make. */
export function ProviderAppearance({
  provider,
  open,
  onOpenChange,
  onSaved,
}: {
  provider: AuthProvider;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (saved: AuthProvider) => void;
}) {
  const { t } = useLingui();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t`Name and icon`}
      description={
        <Trans>
          How the provider looks on the sign-in page, on invitations and in Personal settings.
        </Trans>
      }
    >
      <AppearanceFields
        provider={provider}
        onCancel={() => onOpenChange(false)}
        onSaved={onSaved}
      />
    </Dialog>
  );
}

function AppearanceFields({
  provider,
  onCancel,
  onSaved,
}: {
  provider: AuthProvider;
  onCancel: () => void;
  onSaved: (saved: AuthProvider) => void;
}) {
  const { i18n } = useLingui();
  const group = useId();
  const form = useForm<AppearanceForm>({
    resolver: zodResolver(
      z.object({ display_name: displayNameSchema(i18n), icon: z.enum(iconNames) }),
    ),
    defaultValues: { display_name: provider.display_name, icon: provider.icon },
  });
  const save = useListMutation(
    (values: AppearanceForm) => {
      const name = values.display_name.trim();
      return authProviderApi.update(provider, {
        ...(name === provider.display_name ? {} : { display_name: name }),
        ...(values.icon === provider.icon ? {} : { icon: values.icon }),
      });
    },
    authProvidersKey,
    onSaved,
  );
  const { display_name: typed, icon } = useWatch({ control: form.control }) as AppearanceForm;
  const name = typed.trim();
  return (
    <DialogForm
      dirty={form.formState.isDirty}
      onSubmit={form.handleSubmit((values) => save.mutate(values))}
      onCancel={onCancel}
      submitLabel={<Trans>Save</Trans>}
      pending={save.isPending}
      refusal={shownAtFields(save.error, ["/display_name"]) ? undefined : save.error}
    >
      <Field
        label={<Trans>Name</Trans>}
        error={form.formState.errors.display_name?.message}
        refusal={save.error}
        pointer="/display_name"
      >
        <Input autoFocus autoComplete="off" {...form.register("display_name")} />
      </Field>
      <Controller
        control={form.control}
        name="icon"
        render={({ field }) => (
          <fieldset className="min-w-0">
            <legend className="mb-2 text-sm font-medium">
              <Trans>Icon</Trans>
            </legend>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
              {iconNames.map((each) => (
                <label
                  key={each}
                  className="relative flex min-w-0 cursor-pointer flex-col items-center gap-2 rounded-md border px-1 py-3 text-xs transition-colors hover:bg-accent/50 has-checked:border-foreground has-checked:bg-accent has-focus-visible:ring-2 has-focus-visible:ring-ring [&_svg]:size-5"
                >
                  <input
                    type="radio"
                    name={group}
                    value={each}
                    checked={field.value === each}
                    onChange={() => field.onChange(each)}
                    className="absolute inset-0 size-full cursor-pointer appearance-none opacity-0"
                  />
                  <ProviderIcon icon={each} />
                  {i18n._(icons[each])}
                </label>
              ))}
            </div>
          </fieldset>
        )}
      />
      <figure className="flex flex-col gap-2">
        <figcaption className="text-sm font-medium">
          <Trans>The button</Trans>
        </figcaption>
        {/* A picture of the button, which nobody can press here. */}
        <Button variant="outline" className="pointer-events-none w-full" asChild>
          <span>
            <ProviderIcon icon={icon} />
            <span className="truncate">
              <Trans>Sign in with {name}</Trans>
            </span>
          </span>
        </Button>
      </figure>
    </DialogForm>
  );
}
