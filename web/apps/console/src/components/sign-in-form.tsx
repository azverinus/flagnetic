import { type AuthMethods, getAuthMethods, signIn, type Me, zSignInRequest } from "@flagnetic/api";
import { zodResolver } from "@hookform/resolvers/zod";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CircleAlertIcon, InfoIcon, UserRoundKeyIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { OrDivider } from "@/components/or-divider";
import { ProviderButton } from "@/components/provider-button";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { signInStartPath } from "@/lib/auth-providers";
import { cn } from "@/lib/cn";
import { ApiError, unwrap } from "@/lib/errors";
import { passkeyPromptMessage } from "@/lib/passkeys";
import { problemMessage, retryWait } from "@/lib/problem-messages";
import { authMethodsQuery, domainOnly } from "@/lib/queries";
import { forgetsSecret } from "@/lib/mutations";
import { ssoErrorMessage } from "@/lib/sso-errors";
import { usePasskeySignIn } from "@/lib/use-passkey-sign-in";
import { PasskeyPromptError } from "@/lib/webauthn";

/** What the page asks for: with auth providers the email first, and the password once it is known to need one. */
export type SignInStep = "email" | "password";

export type SignInFormProps = {
  /** Set when the member was sent here because their session ended. */
  ended?: boolean;
  /** Where to go once signed in, kept through a provider's sign-in. */
  returnTo?: string;
  /** The code a failed single sign-on sent the member back with. */
  error?: string;
  /** The slug of the provider the error names. */
  errorProvider?: string;
  /** The address the error refuses. */
  errorEmail?: string;
  /** Called when the form goes on to the password, and back to the email. */
  onStep?: (step: SignInStep) => void;
  /** Called with the caller once the session is open. */
  onSignedIn: (me: Me) => void;
  /**
   * Called with the address of a provider's sign-in when the email typed is
   * sent there. A full page navigation, since the provider is another site.
   */
  onRedirect?: (href: string) => void;
};

const leaveFor = (href: string) => window.location.assign(href);

/**
 * The ways to sign in: email and password when the instance allows them,
 * with the forgotten-password page when the instance mails resets, a passkey
 * where the instance takes one alone, and a link to each enabled auth
 * provider's sign-in. The passkey comes before the providers: it works for
 * everybody who holds one, whichever provider they use. While providers exist the
 * email comes first: an address in an enforced domain is sent to its
 * provider, any other is asked for its password. The reason for a
 * refusal, or for a single sign-on that failed, is given in the member's
 * language. Every refusal the server gives is explained here rather than
 * toasted, because the member has nothing else on the page.
 */
export function SignInForm({
  ended,
  returnTo,
  error,
  errorProvider,
  errorEmail,
  onStep,
  onSignedIn,
  onRedirect = leaveFor,
}: SignInFormProps) {
  const { i18n, t } = useLingui();
  const methods = useQuery(authMethodsQuery);
  const refusalId = useId();
  // With providers the email is asked first; `known` is what the instance
  // answered for it: where it signs in.
  const [step, setStep] = useState<SignInStep>("email");
  const [known, setKnown] = useState<AuthMethods>();
  const [leaving, setLeaving] = useState<string>();
  const goTo = (next: SignInStep) => {
    setStep(next);
    onStep?.(next);
  };

  const providers = methods.data?.providers ?? [];
  const localLogin = methods.data?.local_login_enabled ?? true;
  const byPasskey = methods.data?.passkey_sign_in_available ?? false;
  const emailFirst = localLogin && providers.length > 0;
  const asksEmail = emailFirst && step === "email";

  // The generated schema gives the shape the server reads; the console adds
  // what a member must fill in, in their language.
  const schema = useMemo(
    () =>
      zSignInRequest.extend({
        email: z
          .string()
          .trim()
          .min(1, t(msg`Enter your email.`)),
        password: z.string().min(1, t(msg`Enter your password.`)),
      }),
    [t],
  );
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { email: "", password: "" },
  });
  const submit = useMutation({
    mutationFn: (body: z.infer<typeof schema>) => unwrap(signIn({ body })),
    // The password is in the variables.
    ...forgetsSecret,
    meta: { toast: false, readsAuditAgain: false },
    onSuccess: onSignedIn,
  });
  const lookup = useMutation({
    mutationFn: (email: string) => unwrap(getAuthMethods({ query: { email: domainOnly(email) } })),
    meta: { toast: false, readsAuditAgain: false },
    onSuccess: (answer) => {
      const enforced = answer.enforced_provider;
      if (enforced) {
        setLeaving(enforced.display_name);
        onRedirect(signInStartPath(enforced.slug, returnTo));
        return;
      }
      setKnown(answer);
      goTo("password");
    },
  });
  const passkey = usePasskeySignIn({
    // Once the email is settled its field suggests nothing.
    autofill: byPasskey && localLogin && !leaving && (asksEmail || !emailFirst),
    onStart: () => {
      submit.reset();
      lookup.reset();
    },
    onSignedIn,
  });
  // Coming back from the provider with the browser's back button can show
  // this page as it was left, saying it is taking the member away: the
  // email is asked again instead, so the page is never a dead end.
  const resetLookup = lookup.reset;
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setLeaving(undefined);
      resetLookup();
    };
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, [resetLookup]);
  // The field to type in is focused once the form is there, and again when
  // the step changes.
  const ready = !methods.isPending;
  useEffect(() => {
    if (ready) form.setFocus(step === "password" ? "password" : "email");
  }, [form, step, ready]);

  if (methods.data && !localLogin && !byPasskey && providers.length === 0) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        <Trans>No way to sign in is enabled on this instance. Ask its operator.</Trans>
      </p>
    );
  }

  // One way in is tried at a time, and starting one forgets how another ended.
  const refusal = [submit.error, lookup.error, passkey.error].find(
    (failure) => failure instanceof ApiError || failure instanceof PasskeyPromptError,
  );
  const { errors } = form.formState;
  const nameOf = (slug: unknown) =>
    providers.find((provider) => provider.slug === slug)?.display_name;
  const busy = submit.isPending || lookup.isPending || passkey.pending;
  // The sentence names the provider, which the list of methods knows; it is
  // said once that list is read, not first without the name.
  const namesProvider = errorProvider !== undefined && methods.isPending;
  return (
    <div className="flex flex-col gap-4">
      {ended && !refusal && !error ? (
        <Notice>
          <Trans>Your session has ended. Sign in again to continue.</Trans>
        </Notice>
      ) : null}
      {error && !refusal && !namesProvider ? (
        <SsoRefusal code={error} provider={nameOf(errorProvider)} email={errorEmail} />
      ) : null}
      {refusal ? (
        <Notice tone="error" id={refusalId}>
          {refusal instanceof PasskeyPromptError
            ? passkeyPromptMessage(i18n, refusal, "asking")
            : signInRefusalMessage(
                i18n,
                refusal,
                refusal === passkey.error ? "passkey" : "password",
                nameOf(refusal.problem.provider),
              )}
        </Notice>
      ) : null}
      {methods.isPending ? (
        <Skeleton aria-busy className="h-40 w-full" />
      ) : leaving ? (
        <Notice>
          <Trans>Taking you to {leaving} to sign in…</Trans>
        </Notice>
      ) : localLogin ? (
        <form
          noValidate
          className="flex flex-col gap-4"
          aria-describedby={refusal ? refusalId : undefined}
          onSubmit={
            asksEmail
              ? (event) => {
                  // Only the email is asked for yet: the password has no field.
                  event.preventDefault();
                  void form.trigger("email").then((valid) => {
                    if (!valid) return;
                    passkey.reset();
                    lookup.mutate(form.getValues("email").trim());
                  });
                }
              : form.handleSubmit((values) => {
                  passkey.reset();
                  submit.mutate(values);
                })
          }
        >
          <Field label={<Trans>Email</Trans>} error={errors.email?.message}>
            <Input
              type="email"
              // With "webauthn" the browser suggests passkeys here too.
              autoComplete={byPasskey ? "username webauthn" : "username"}
              readOnly={emailFirst && step === "password"}
              {...form.register("email")}
            />
          </Field>
          {emailFirst && step === "password" ? (
            <div className="-mt-2 self-start">
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto p-0"
                onClick={() => {
                  form.resetField("password");
                  submit.reset();
                  passkey.reset();
                  setKnown(undefined);
                  goTo("email");
                }}
              >
                <Trans>Use another email</Trans>
              </Button>
            </div>
          ) : null}
          {asksEmail ? null : (
            <Field label={<Trans>Password</Trans>} error={errors.password?.message}>
              <Input
                type="password"
                autoComplete="current-password"
                {...form.register("password")}
              />
            </Field>
          )}
          <Button type="submit" disabled={busy}>
            {asksEmail ? (
              <Trans>Continue</Trans>
            ) : submit.isPending ? (
              <Trans>Signing in…</Trans>
            ) : (
              <Trans>Sign in</Trans>
            )}
          </Button>
          {(
            emailFirst ? known?.password_reset_available : methods.data?.password_reset_available
          ) ? (
            <Link
              to="/forgot-password"
              className="self-center text-sm text-primary-ink underline-offset-4 hover:underline"
            >
              <Trans>Forgot your password?</Trans>
            </Link>
          ) : null}
        </form>
      ) : null}
      {(byPasskey || providers.length > 0) && !leaving ? (
        <>
          {localLogin ? <OrDivider /> : null}
          <div className="flex flex-col gap-2">
            {byPasskey ? (
              <Button
                variant="outline"
                className="w-full"
                disabled={busy}
                onClick={() => passkey.start(form.getValues("email").trim())}
              >
                <UserRoundKeyIcon aria-hidden />
                <Trans>Sign in with a passkey</Trans>
              </Button>
            ) : null}
            {providers.length > 0 ? (
              <ul aria-label={t`Sign in with a provider`} className="flex flex-col gap-2">
                {providers.map((provider) => {
                  const name = provider.display_name;
                  return (
                    <li key={provider.slug}>
                      <ProviderButton
                        icon={provider.icon}
                        href={signInStartPath(provider.slug, returnTo)}
                      >
                        <Trans>Sign in with {name}</Trans>
                      </ProviderButton>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

/** A notice above the ways in: why the last one did not work, or what is going on. */
function Notice({
  tone = "info",
  id,
  title,
  children,
}: {
  tone?: "info" | "error";
  id?: string;
  /** What happened, when the text under it says what to do. */
  title?: ReactNode;
  children: ReactNode;
}) {
  const failed = tone === "error";
  const Icon = failed ? CircleAlertIcon : InfoIcon;
  return (
    <div
      id={id}
      role={failed ? "alert" : "status"}
      className={cn(
        "flex items-start gap-2 rounded-md border p-3 text-sm",
        failed ? "border-destructive/40 bg-destructive/5" : "bg-muted",
      )}
    >
      <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", failed && "text-destructive")} />
      <div className="min-w-0 flex-1">
        {title ? <p className="font-medium">{title}</p> : null}
        <p>{children}</p>
      </div>
    </div>
  );
}

/**
 * Why a single sign-on sent the person back. The two refusals of somebody
 * the provider knows say what to do about it: which account was used, since
 * a browser often picks a personal one by itself, or whom to ask for the
 * group. Neither the provider's domains nor its groups are named, because
 * anybody can open this page.
 */
function SsoRefusal({
  code,
  provider,
  email,
}: {
  code: string;
  provider?: string;
  email?: string;
}) {
  const { i18n } = useLingui();
  if (code === "email_not_allowed") {
    return (
      <Notice tone="error" title={<Trans>Only work addresses can sign in this way</Trans>}>
        {email ? (
          <Trans>
            You used <span className="font-medium wrap-anywhere">{email}</span>. Try again and
            choose your work account, or ask an instance admin to invite you.
          </Trans>
        ) : (
          <Trans>
            Try again and choose your work account, or ask an instance admin to invite you.
          </Trans>
        )}
      </Notice>
    );
  }
  if (code === "group_not_allowed") {
    return (
      <Notice
        tone="error"
        title={
          provider ? (
            <Trans>Your {provider} account is not in a group that may sign in here</Trans>
          ) : (
            <Trans>Your account is not in a group that may sign in here</Trans>
          )
        }
      >
        <Trans>Ask an instance admin which group you need to be in, then sign in again.</Trans>
      </Notice>
    );
  }
  return <Notice tone="error">{ssoErrorMessage(i18n, code, provider)}</Notice>;
}

/**
 * The line under the sign-in page's title: what the page asks for at this
 * step, given the ways in the instance allows. Nothing while those are read,
 * and nothing when there is no way in, which the form explains itself.
 */
export function SignInLead({ step = "email" }: { step?: SignInStep }) {
  const methods = useQuery(authMethodsQuery);
  if (!methods.data) return null;
  const local = methods.data.local_login_enabled;
  const passkey = methods.data.passkey_sign_in_available;
  const providers = methods.data.providers.length > 0;
  let lead: ReactNode;
  if (local) {
    if (step === "password") lead = <Trans>Enter your password.</Trans>;
    else if (providers) lead = <Trans>Enter your email, or choose another way.</Trans>;
    else if (passkey) lead = <Trans>Enter your email and password, or use a passkey.</Trans>;
    else lead = <Trans>Enter your email and password.</Trans>;
  } else if (passkey) {
    lead = providers ? (
      <Trans>Use a passkey, or choose your identity provider.</Trans>
    ) : (
      <Trans>Use a passkey you added to your account.</Trans>
    );
  } else if (providers) {
    lead = <Trans>Choose your identity provider.</Trans>;
  } else {
    return null;
  }
  return <p className="text-sm text-muted-foreground">{lead}</p>;
}

/**
 * A refusal of sign-in, in the words of the way in that was tried. The
 * address throttle refuses only sign-ins, so here it can say whose attempts
 * were too many; elsewhere the same code reads as too many requests.
 */
function signInRefusalMessage(
  i18n: I18n,
  refusal: ApiError,
  by: "password" | "passkey",
  provider?: string,
): string {
  switch (refusal.code) {
    case "rate_limited": {
      const retry = retryWait(i18n, refusal);
      return retry
        ? i18n._(msg`Too many sign-in attempts from your network. Try again in ${retry}.`)
        : i18n._(msg`Too many sign-in attempts from your network. Try again later.`);
    }
    case "sso_required":
      // The provider to use is offered as a way in below.
      if (by === "passkey" || provider) return ssoErrorMessage(i18n, "sso_required", provider);
      break;
    case "invalid_credentials":
      // The server does not say which: the passkey is unknown to it, or the
      // answer came too late.
      if (by === "passkey") {
        return i18n._(
          msg`That passkey was not accepted. It may have been removed from your account, or this page waited too long. Try again, or sign in another way.`,
        );
      }
      break;
    case "member_deactivated":
      if (by === "passkey") return ssoErrorMessage(i18n, "member_deactivated");
      break;
    case "experimental_feature_disabled":
    case "passkeys_unavailable":
      return i18n._(
        msg`This instance signs nobody in with a passkey alone. Sign in another way instead.`,
      );
  }
  return problemMessage(i18n, refusal);
}
