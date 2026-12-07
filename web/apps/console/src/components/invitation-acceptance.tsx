import {
  acceptInvitation,
  acceptInvitationWithPasskey,
  beginInvitationPasskey,
  type Invitation,
  type Me,
} from "@flagnetic/api";
import { zodResolver } from "@hookform/resolvers/zod";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { UserRoundKeyIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { QueryError } from "@/components/query-error";
import { OrDivider } from "@/components/or-divider";
import { PendingSignInStep, type PendingSignInStepProps } from "@/components/pending-sign-in-step";
import { PasskeyRefusal } from "@/components/passkey-refusal";
import { ProviderButton } from "@/components/provider-button";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { FormRefusal } from "@/components/ui/form-page";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime } from "@/i18n/format";
import { signInStartPath } from "@/lib/auth-providers";
import { roleName } from "@/lib/access-names";
import { ApiError, unwrap } from "@/lib/errors";
import { suggestedPasskeyName } from "@/lib/passkeys";
import { type OwedPasskey, owedPasskey } from "@/lib/pending-sign-in";
import { formRefusal } from "@/lib/problem-messages";
import { invitationQuery } from "@/lib/queries";
import { forgetsSecret } from "@/lib/mutations";
import { createPasskey } from "@/lib/webauthn";
import { PageTitle } from "@/components/ui/page-header";

export type InvitationAcceptanceProps = {
  /** The invitation's secret, the last segment of its link. */
  secret: string;
  /** Called with the new member once they are signed in. */
  onAccepted: (me: Me) => void;
  /** Called to sign in from the start, when the passkey their password owes is not given. */
  onStartOver: PendingSignInStepProps["onStartOver"];
};

function isGone(error: unknown): boolean {
  return error instanceof ApiError && error.code === "invitation_gone";
}

/**
 * What an invitation's link opens: whose invitation it is, and the ways to
 * join it: the member's first password, which signs them in, or a passkey
 * created in its stead, where the instance allows one, and signing in
 * through an identity provider that vouches for their email. Where a passkey
 * is owed with a password, it is given before they are signed in. A link that
 * opens nothing any more says why, whether it was used, replaced or expired,
 * alike.
 */
export function InvitationAcceptance({
  secret,
  onAccepted,
  onStartOver,
}: InvitationAcceptanceProps) {
  const invitation = useQuery(invitationQuery(secret));
  if (invitation.data === undefined) {
    if (isGone(invitation.error)) return <InvitationGone />;
    if (invitation.isError) {
      return <QueryError error={invitation.error} onRetry={() => void invitation.refetch()} />;
    }
    return (
      <div className="flex flex-col gap-3" aria-busy>
        <Skeleton className="h-7 w-2/3" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }
  return (
    <AcceptForm
      secret={secret}
      invitation={invitation.data}
      onAccepted={onAccepted}
      onStartOver={onStartOver}
    />
  );
}

/** The refusals that say the instance's rules changed since the page was read. */
const notAllowedNow = [
  "experimental_feature_disabled",
  "local_login_disabled",
  "passkey_sign_in_disabled",
  "passkeys_unavailable",
  "sso_required",
];

/** The fields whose refusals are shown under them. */
const fieldPointers = ["/password"];

function AcceptForm({
  secret,
  invitation,
  onAccepted,
  onStartOver,
}: { invitation: Invitation } & InvitationAcceptanceProps) {
  const { i18n } = useLingui();
  const queryClient = useQueryClient();
  // Accepting found the link no longer works: the page says so in place of the form.
  const [gone, setGone] = useState(false);
  // Accepted with a password that a passkey must follow.
  const [owed, setOwed] = useState<OwedPasskey>();
  const { display_name: name, email, password_allowed: passwordAllowed, providers } = invitation;
  const passkey = useMutation({
    mutationFn: async () => {
      const options = await unwrap(beginInvitationPasskey({ path: { secret }, body: {} }));
      const credential = await createPasskey(options);
      const body = { credential, name: suggestedPasskeyName(i18n, navigator.userAgent) };
      return unwrap(acceptInvitationWithPasskey({ path: { secret }, body }));
    },
    meta: { toast: false, readsAuditAgain: false },
    onSuccess: (me) => onAccepted(me),
    onError: (error) => {
      if (isGone(error)) {
        setGone(true);
      } else if (error instanceof ApiError && notAllowedNow.includes(error.code)) {
        // The page then offers the ways to join there are now.
        void queryClient.invalidateQueries({ queryKey: invitationQuery(secret).queryKey });
      }
    },
  });
  const until = formatDateTime(i18n, invitation.expires_at);
  if (gone) return <InvitationGone />;
  if (owed) {
    return (
      <PendingSignInStep
        owed={owed}
        source="invitation"
        onSignedIn={onAccepted}
        onStartOver={onStartOver}
      />
    );
  }
  const passkeyAllowed = invitation.passkey_allowed;
  const throughProvider = providers.length > 0;
  const withoutPassword = passkeyAllowed || throughProvider;
  const choices = passwordAllowed
    ? withoutPassword
      ? "both"
      : "password"
    : throughProvider
      ? "providers"
      : "none";

  return (
    <div className="flex flex-col gap-4">
      <PageTitle>
        <Trans>Accept your invitation</Trans>
      </PageTitle>
      <InvitedBy invitation={invitation} />
      <p className="text-sm text-muted-foreground">
        {choices === "password" ? (
          <Trans>
            You are invited to this Flagnetic instance as {name} ({email}). Choose a password to
            join; the link works until {until}.
          </Trans>
        ) : choices === "providers" ? (
          <Trans>
            You are invited to this Flagnetic instance as {name} ({email}). Sign in through your
            identity provider to join; the link works until {until}.
          </Trans>
        ) : choices === "both" ? (
          <Trans>
            You are invited to this Flagnetic instance as {name} ({email}). Choose a password, or
            join without one; the link works until {until}.
          </Trans>
        ) : (
          <Trans>
            You are invited to this Flagnetic instance as {name} ({email}), but no way to join it is
            available now: this instance accepts no password and none of its identity providers
            vouches for your email address. Ask an instance admin.
          </Trans>
        )}
      </p>
      {passwordAllowed ? (
        <PasswordForm
          secret={secret}
          onAccepted={onAccepted}
          onOwed={setOwed}
          onGone={() => setGone(true)}
        />
      ) : null}
      {passwordAllowed && withoutPassword ? (
        <OrDivider>
          <Trans>or join without a password</Trans>
        </OrDivider>
      ) : null}
      <PasskeyRefusal error={passkey.error} doing="creating" />
      {withoutPassword ? (
        <div className="flex flex-col gap-2">
          {passkeyAllowed ? (
            <Button
              variant="outline"
              className="w-full"
              disabled={passkey.isPending}
              onClick={() => passkey.mutate()}
            >
              <UserRoundKeyIcon aria-hidden />
              <Trans>Create a passkey</Trans>
            </Button>
          ) : null}
          {throughProvider ? <ProviderButtons providers={providers} /> : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Joining through an identity provider: signing in at one whose domains
 * hold the invited email activates the member and makes the grant the
 * invitation carries, with no password ever set.
 */
function ProviderButtons({ providers }: { providers: Invitation["providers"] }) {
  const { t } = useLingui();
  return (
    <ul aria-label={t`Accept with a provider`} className="flex flex-col gap-2">
      {providers.map((provider) => {
        const name = provider.display_name;
        return (
          <li key={provider.slug}>
            <ProviderButton icon={provider.icon} href={signInStartPath(provider.slug)}>
              <Trans>Sign in with {name}</Trans>
            </ProviderButton>
          </li>
        );
      })}
    </ul>
  );
}

function PasswordForm({
  secret,
  onAccepted,
  onOwed,
  onGone,
}: {
  onOwed: (owed: OwedPasskey) => void;
  onGone: () => void;
} & Pick<InvitationAcceptanceProps, "secret" | "onAccepted">) {
  const { i18n } = useLingui();
  const schema = z
    .object({
      password: z.string().min(1, i18n._(msg`Choose a password.`)),
      confirm_password: z.string(),
    })
    .refine((values) => values.password === values.confirm_password, {
      path: ["confirm_password"],
      message: i18n._(msg`The passwords do not match.`),
    });
  type Values = z.infer<typeof schema>;
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { password: "", confirm_password: "" },
  });
  const accept = useMutation({
    mutationFn: ({ password }: Values) =>
      unwrap(acceptInvitation({ path: { secret }, body: { password } })),
    // The password chosen is in the variables.
    ...forgetsSecret,
    meta: { toast: false, readsAuditAgain: false },
    onSuccess: (me) => onAccepted(me),
    onError: (error) => {
      const owed = owedPasskey(error);
      if (owed) onOwed(owed);
      else if (isGone(error)) onGone();
    },
  });

  const { errors } = form.formState;
  const refusal = formRefusal(accept.error, fieldPointers);

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={form.handleSubmit((values) => accept.mutate(values))}
    >
      <Field
        label={<Trans>Password</Trans>}
        hint={<Trans>At least 12 characters, or as many as this instance asks for</Trans>}
        error={errors.password?.message}
        refusal={accept.error}
        pointer="/password"
      >
        <Input
          type="password"
          autoComplete="new-password"
          autoFocus
          {...form.register("password")}
        />
      </Field>
      <Field label={<Trans>Confirm the password</Trans>} error={errors.confirm_password?.message}>
        <Input type="password" autoComplete="new-password" {...form.register("confirm_password")} />
      </Field>
      <FormRefusal refusal={refusal} />
      <Button type="submit" disabled={accept.isPending}>
        {accept.isPending ? <Trans>Joining…</Trans> : <Trans>Accept invitation</Trans>}
      </Button>
    </form>
  );
}

/**
 * Who invited the person and, while the invitation still grants one, the
 * role it grants in which project, so they know what they accept. An
 * invitation of the instance alone, or whose grant was dropped, names no
 * project.
 */
function InvitedBy({ invitation }: { invitation: Invitation }) {
  const { i18n } = useLingui();
  const { project, invited_by: inviter } = invitation;
  const role = invitation.role === undefined ? undefined : roleName(i18n, invitation.role);
  let sentence: ReactNode = null;
  if (project && role !== undefined) {
    const projectName = project.name;
    sentence = inviter ? (
      <Trans>
        {inviter} invites you to the project {projectName} as {role}. Accepting grants you that role
        there.
      </Trans>
    ) : (
      <Trans>
        You are invited to the project {projectName} as {role}. Accepting grants you that role
        there.
      </Trans>
    );
  } else if (inviter) {
    sentence = <Trans>{inviter} invites you to this instance.</Trans>;
  }
  if (sentence === null) return null;
  return <p className="text-sm">{sentence}</p>;
}

function InvitationGone() {
  return (
    <div className="flex flex-col gap-3">
      <PageTitle>
        <Trans>This invitation no longer works</Trans>
      </PageTitle>
      <p className="text-sm text-muted-foreground">
        <Trans>
          An invitation link works once, for seven days, and only until a newer one replaces it. Ask
          an instance admin for a new link, or sign in if you have already joined.
        </Trans>
      </p>
      <Button asChild variant="outline" className="self-center">
        <Link to="/sign-in">
          <Trans>Sign in</Trans>
        </Link>
      </Button>
    </div>
  );
}
