import {
  type AuthMethodProvider,
  linkMyIdentity,
  type LinkedIdentity,
  removeMyPassword,
  unlinkMyIdentity,
} from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { IdentityList, UnlinkIdentityDialog } from "@/components/identity-list";
import { MyPasskeys } from "@/components/my-passkeys";
import { PasswordForm } from "@/components/password-form";
import { ProviderIcon } from "@/components/provider-icon";
import { QueryError } from "@/components/query-error";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormRefusal } from "@/components/ui/form-page";
import { SettingsSection } from "@/components/ui/settings-section";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime } from "@/i18n/format";
import { unwrap } from "@/lib/errors";
import { useExperimentalFeature } from "@/lib/experimental-features";
import { useListMutation } from "@/lib/mutations";
import { formRefusal } from "@/lib/problem-messages";
import { authMethodsQuery, myIdentitiesQuery } from "@/lib/queries";
import {
  forgetReauthenticating,
  type PasskeyResume,
  wasReauthenticating,
} from "@/lib/reauthentication";
import { linkErrorMessage, reauthenticationErrorMessage } from "@/lib/sso-errors";

/** Where linking returns the browser to: the page the member started it from. */
const signInMethodsPath = "/settings/sign-in-methods";

export type SignInMethodsProps = {
  /** The code a failed linking or re-authentication sent the member back with. */
  error?: string;
  /** The slug of the provider the error names. */
  errorProvider?: string;
  /** What to pick up after a provider confirmed who the member is. */
  resume?: PasskeyResume;
  /** Sends the browser to the provider; replaced in tests, since a page cannot leave one. */
  navigate?: (url: string) => void;
};

/**
 * The member's ways in: their passkeys, whether they hold a password, which
 * they may change or remove, and the identities they linked at auth providers,
 * which they may unlink, with the providers they may still link. Removing
 * the password or an identity is refused while it is their last usable way
 * in, and the page says why rather than leaving it to a toast. Nothing
 * speaks of passkeys while the instance has them switched off.
 */
export function SignInMethods({
  error,
  errorProvider,
  resume,
  navigate = (url) => window.location.assign(url),
}: SignInMethodsProps) {
  const { i18n, t } = useLingui();
  const passkeys = useExperimentalFeature("passkeys");
  const methods = useQuery(myIdentitiesQuery);
  const offered = useQuery(authMethodsQuery);
  const refusedBy = offered.data?.providers.find(({ slug }) => slug === errorProvider);
  const [unlinking, setUnlinking] = useState<LinkedIdentity>();
  // Kept while the address still says the error, so that a reload words it
  // the same; a linking forgets it as it starts.
  const [confirming] = useState(wasReauthenticating);
  useEffect(() => {
    if (!error) forgetReauthenticating();
  }, [error]);

  if (methods.isError) {
    return <QueryError error={methods.error} onRetry={() => void methods.refetch()} />;
  }
  const password = methods.data?.password;
  const identities = methods.data?.identities;

  return (
    <div className="flex flex-col gap-5">
      {error ? (
        <Banner
          tone="error"
          role="alert"
          title={
            confirming
              ? reauthenticationErrorMessage(i18n, error, refusedBy?.display_name)
              : linkErrorMessage(i18n, error, refusedBy?.display_name)
          }
        />
      ) : null}
      <MyPasskeys resume={resume} />
      <SettingsSection
        title={<Trans>Password</Trans>}
        description={
          // A member without a password has nothing to change.
          password?.set ? (
            <Trans>
              Changing it signs out every other device you are signed in on; this one stays signed
              in.
            </Trans>
          ) : undefined
        }
      >
        {password === undefined ? (
          <Skeleton className="h-24 w-full" aria-busy />
        ) : password.set ? (
          <PasswordSet setAt={password.set_at} />
        ) : (
          // The server mails no password reset to a member who holds no password,
          // so only the link an instance admin issues lets them set one.
          <p className="text-sm text-muted-foreground">
            {passkeys ? (
              <Trans>
                You have no password, so you sign in with a passkey or through a provider you
                linked. To set a password, ask an instance admin for a password reset link.
              </Trans>
            ) : (
              <Trans>
                You have no password, so you sign in through a provider you linked. To set a
                password, ask an instance admin for a password reset link.
              </Trans>
            )}
          </p>
        )}
      </SettingsSection>
      <SettingsSection
        title={<Trans>Linked identities</Trans>}
        description={
          <Trans>
            An identity is the account an identity provider knows you by. Signing in through a
            provider you linked opens your account here; an identity at a disabled provider is no
            way in until the provider is enabled again.
          </Trans>
        }
      >
        <IdentityList
          identities={identities}
          caption={t`The identities you linked`}
          empty={<Trans>You have linked no identity.</Trans>}
          onUnlink={setUnlinking}
        />
      </SettingsSection>
      <SettingsSection
        title={<Trans>Link a provider</Trans>}
        description={
          <Trans>
            Sign in at the provider once to link the account you choose there, whatever its email.
            You come back to this page.
          </Trans>
        }
      >
        <LinkableProviders linked={identities} navigate={navigate} />
      </SettingsSection>
      <UnlinkIdentityDialog
        identity={unlinking}
        onClose={() => setUnlinking(undefined)}
        unlink={(identity) => unwrap(unlinkMyIdentity({ path: { identity: identity.id } }))}
        list={myIdentitiesQuery.queryKey}
      >
        {(identity) => {
          const name = identity.provider_name;
          return (
            <p>
              <Trans>
                You will no longer be able to sign in through {name} with this account. You, and
                everything you hold here, stay. You can link it again later.
              </Trans>
            </p>
          );
        }}
      </UnlinkIdentityDialog>
    </div>
  );
}

/** The password is set: when, how to change it, and how to remove it. */
function PasswordSet({ setAt }: { setAt?: string }) {
  const { i18n, t } = useLingui();
  const passkeys = useExperimentalFeature("passkeys");
  const [removing, setRemoving] = useState(false);
  const remove = useListMutation(
    (_: void) => unwrap(removeMyPassword()),
    myIdentitiesQuery.queryKey,
    () => {
      setRemoving(false);
      toast.success(t`Your password is removed.`);
    },
  );
  const setOn = setAt ? formatDateTime(i18n, setAt) : "";
  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-muted-foreground">
        {setAt ? (
          <Trans>
            Your password was set on <time dateTime={setAt}>{setOn}</time>.
          </Trans>
        ) : (
          <Trans>You have a password.</Trans>
        )}
      </p>
      <PasswordForm
        secondaryAction={
          <Button type="button" variant="outline" onClick={() => setRemoving(true)}>
            <Trans>Remove password</Trans>
          </Button>
        }
      />
      <ConfirmDialog
        open={removing}
        onOpenChange={(open) => {
          if (!open) {
            remove.reset();
            setRemoving(false);
          }
        }}
        title={t`Remove your password`}
        confirmLabel={<Trans>Remove password</Trans>}
        destructive
        pending={remove.isPending}
        refusal={remove.error}
        onConfirm={() => remove.mutate()}
      >
        <p>
          {passkeys ? (
            <Trans>
              You will sign in with your passkeys and through the providers you linked. Any
              invitation link or password reset link still open for you stops working. This device
              and your other sessions stay signed in. It is refused while neither would let you in.
            </Trans>
          ) : (
            <Trans>
              You will sign in through the providers you linked. Any invitation link or password
              reset link still open for you stops working. This device and your other sessions stay
              signed in. It is refused while none of them would let you in.
            </Trans>
          )}
        </p>
      </ConfirmDialog>
    </div>
  );
}

/**
 * A button for each enabled provider the member has not linked yet, which
 * asks the server to start linking and sends the browser where it says.
 */
function LinkableProviders({
  linked,
  navigate,
}: {
  linked: readonly LinkedIdentity[] | undefined;
  navigate: (url: string) => void;
}) {
  const { t } = useLingui();
  const methods = useQuery(authMethodsQuery);
  const link = useMutation({
    mutationFn: async (provider: AuthMethodProvider) =>
      unwrap(
        linkMyIdentity({
          path: { provider: provider.slug },
          body: { return_to: signInMethodsPath },
        }),
      ),
    meta: { toast: false, readsAuditAgain: false },
    onSuccess: ({ start_url }) => {
      // Going back from a provider may show this page as it was left, still
      // remembering a re-authentication that was given up.
      forgetReauthenticating();
      navigate(start_url);
    },
  });

  if (methods.isError) {
    return <QueryError error={methods.error} onRetry={() => void methods.refetch()} />;
  }
  if (methods.data === undefined || linked === undefined) {
    return <Skeleton className="h-9 w-48" aria-busy />;
  }
  const held = new Set(linked.map((identity) => identity.provider));
  const providers = methods.data.providers.filter((provider) => !held.has(provider.slug));
  if (providers.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {methods.data.providers.length === 0 ? (
          <Trans>No provider is enabled on this instance.</Trans>
        ) : (
          <Trans>You have linked every enabled provider.</Trans>
        )}
      </p>
    );
  }
  const refusal = formRefusal(link.error, []);
  return (
    <div className="flex flex-col gap-3">
      <ul aria-label={t`Providers you can link`} className="flex flex-wrap gap-2">
        {providers.map((provider) => {
          const name = provider.display_name;
          return (
            <li key={provider.slug}>
              <Button
                variant="outline"
                disabled={link.isPending}
                onClick={() => link.mutate(provider)}
              >
                <ProviderIcon icon={provider.icon} />
                <Trans>Link {name}</Trans>
              </Button>
            </li>
          );
        })}
      </ul>
      <FormRefusal refusal={refusal} />
    </div>
  );
}
