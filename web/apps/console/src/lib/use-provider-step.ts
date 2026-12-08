import type { AuthProvider, AuthProviderPatchWritable } from "@flagnetic/api";
import { zodResolver } from "@hookform/resolvers/zod";
import type { I18n } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { type DefaultValues, type FieldValues, useForm } from "react-hook-form";
import type { ZodType } from "zod";

import {
  authProviderApi,
  authProviderQuery,
  authProvidersKey,
  changedFieldNames,
  shownAtFields,
} from "./auth-providers";
import { ApiError } from "./errors";
import { useListMutation } from "./mutations";
import { useFormConflict, useNewerArrival } from "./use-form-conflict";

/** One step of a provider's page that edits a part of the provider. */
export type ProviderStep<Values> = {
  /** The part of the provider the step shows. */
  formOf: (provider: AuthProvider) => Values;
  /** What a save sends: only what differs, nothing when nothing does. */
  patchOf: (provider: AuthProvider, values: Values) => AuthProviderPatchWritable;
  schemaOf: (i18n: I18n, stored: AuthProvider) => ZodType<Values, Values>;
  /** The JSON Pointers of the fields that say the server's violations under themselves. */
  pointers: readonly string[];
};

export type ProviderStepProps = {
  provider: AuthProvider;
  /** Whether the provider is being set up, so a save goes on to the next step. */
  draft: boolean;
  /** The provider as it was saved; none where the step held nothing new to save. */
  onSaved: (saved: AuthProvider | undefined) => void;
  /** Told whether the step holds edits not saved yet. */
  onDirty: (dirty: boolean) => void;
};

/**
 * The form of one step. Every step saves its own part of one provider, and
 * every save makes a new version of the whole: a version that left this
 * step's part as it was is taken over without a word when it arrives, and one
 * that changed it, or that a save ran into, is put to the member.
 */
export function useProviderStep<Values extends FieldValues>(
  step: ProviderStep<Values>,
  { provider, onSaved, onDirty }: Omit<ProviderStepProps, "draft">,
) {
  const { i18n } = useLingui();
  const queryClient = useQueryClient();
  const { formOf, patchOf, schemaOf } = step;
  const conflicts = useFormConflict({
    project: undefined,
    kind: "auth_provider",
    initial: provider,
    read: () => authProviderApi.get(provider.slug),
  });
  const { base, conflict } = conflicts;
  const form = useForm<Values>({
    resolver: zodResolver(schemaOf(i18n, base)),
    defaultValues: formOf(provider) as DefaultValues<Values>,
  });
  const save = useListMutation(
    ({ patch, at }: { patch: AuthProviderPatchWritable; at: number }) =>
      authProviderApi.update({ slug: provider.slug, version: at }, patch),
    authProvidersKey,
    (saved) => {
      form.reset(formOf(saved));
      conflicts.restart(saved);
      onSaved(saved);
    },
    // The variables may carry the client secret.
    { secret: true },
  );

  const startOver = (from: AuthProvider) => {
    form.reset(formOf(from));
    conflicts.restart(from);
    save.reset();
  };
  const sameStep = (a: AuthProvider, b: AuthProvider) =>
    a.client_secret_set === b.client_secret_set &&
    JSON.stringify(formOf(a)) === JSON.stringify(formOf(b));
  const { isDirty, errors } = form.formState;
  useNewerArrival(
    provider,
    { version: conflicts.version, dirty: isDirty, saving: save.isPending },
    {
      clean: startOver,
      dirty: (fresh) =>
        sameStep(base, fresh) ? conflicts.restart(fresh) : void conflicts.offer(fresh),
    },
  );

  useEffect(() => onDirty(isDirty), [isDirty, onDirty]);

  const send = (at: number) =>
    form.handleSubmit((values) => {
      conflicts.clear();
      const patch = patchOf(base, values);
      if (Object.keys(patch).length === 0) {
        form.reset(formOf(base));
        onSaved(undefined);
        return;
      }
      save.mutate({ patch, at }, { onError: (error) => void conflicts.meet(error) });
    });

  const refusal = save.error instanceof ApiError ? save.error : undefined;
  return {
    form,
    errors,
    dirty: isDirty,
    pending: save.isPending,
    submit: send(conflicts.version),
    /** The server's refusal, for the fields to say what it found wrong with them. */
    refusal,
    /** What is left of the refusal for the form to say, once the fields said theirs. */
    formRefusal: shownAtFields(refusal, step.pointers) ? undefined : conflicts.refusal(save.error),
    /** A newer version the member has to decide about, and the two ways on from it. */
    conflict: conflict && {
      entry: conflict.entry,
      names: changedFieldNames(i18n, base, conflict.current),
      pending: save.isPending,
      onReload: () => {
        startOver(conflict.current);
        // The page's title and its other steps go on from that version too.
        queryClient.setQueryData(authProviderQuery(provider.slug).queryKey, (held) =>
          held && held.version > conflict.current.version ? held : conflict.current,
        );
      },
      onKeep: () => void send(conflicts.keep(conflict.current))(),
    },
  };
}
