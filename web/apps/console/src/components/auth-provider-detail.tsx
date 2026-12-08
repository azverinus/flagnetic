import type { AuthProvider } from "@flagnetic/api";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { CheckIcon, PaletteIcon, Trash2Icon } from "lucide-react";
import { type ReactElement, useCallback, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";

import { DisabledAction } from "@/components/can";
import { ExperimentalBadge } from "@/components/experimental-badge";
import { AccessSummary, ProviderAccess } from "@/components/group-mappings";
import { Moment } from "@/components/moment";
import { AdmissionSummary, ProviderAdmission } from "@/components/provider-admission";
import { ProviderAppearance } from "@/components/provider-appearance";
import {
  ConnectionDescription,
  ConnectionSummary,
  ProviderConnection,
} from "@/components/provider-connection";
import { Code, ProviderStateBadge, ProviderTypeName, StepLink } from "@/components/provider-facts";
import { ProviderIcon } from "@/components/provider-icon";
import {
  ProviderRegistration,
  RegistrationDescription,
  RegistrationSummary,
  RegistrationTitle,
} from "@/components/provider-registration";
import { ActionRow, TestConnection } from "@/components/provider-test";
import { QueryError } from "@/components/query-error";
import { RowMenuItem } from "@/components/row-dialogs";
import { SamlCertificates } from "@/components/saml-certificates";
import { type TestSignInStart, TestSignInStep } from "@/components/test-sign-in";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DangerZone, DangerZoneRow } from "@/components/ui/danger-zone";
import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Guide, GuideStep } from "@/components/ui/guide-step";
import { LeaveGuard } from "@/components/ui/leave-guard";
import { Page } from "@/components/ui/page";
import { PageHeader, PageTitle } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import {
  admitsNobodyNew,
  authProviderApi,
  authProviderQuery,
  authProvidersKey,
  connected,
  firstStep,
  type GuideStepNumber,
  neededFields,
  providerState,
  providerType,
  stepOfField,
} from "@/lib/auth-providers";
import { ApiError } from "@/lib/errors";
import { useExperimentalFeatures } from "@/lib/experimental-features";
import { groupMappingsQuery } from "@/lib/group-mappings";
import { providerFieldLabel } from "@/lib/problem-messages";
import { stepLacks } from "@/lib/provider-settings";
import { authMethodsQuery } from "@/lib/queries";
import { beginTestSignIn, testSignInQuery } from "@/lib/test-sign-in";

export type AuthProviderScreenProps = {
  slug: string;
  /** The test sign-in the browser came back from, whose result the page shows. */
  test?: string;
  /** Takes the test out of the address, once its result speaks of settings that changed. */
  onTestOutdated?: () => void;
  /** Sends the browser to the identity provider; replaced in tests, since a page cannot leave one. */
  leave?: (url: string) => void;
};

/** One auth provider's page, or why there is none. */
export function AuthProviderScreen({ slug, ...rest }: AuthProviderScreenProps) {
  const provider = useQuery(authProviderQuery(slug));
  // A failed read of a provider already held keeps it on screen, with the
  // edits in its form; only one that is gone, or never read, replaces it.
  if (provider.isError) {
    const missing = provider.error instanceof ApiError && provider.error.status === 404;
    if (missing) return <AuthProviderNotFound />;
    if (provider.data === undefined) {
      return (
        <Page>
          <QueryError error={provider.error} onRetry={() => void provider.refetch()} />
        </Page>
      );
    }
  }
  if (provider.data === undefined) {
    return (
      <Page aria-busy>
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-24 w-full" />
      </Page>
    );
  }
  // Another provider starts over: the open step and the edits are this one's.
  return (
    <AuthProviderPage
      key={provider.data.id}
      provider={provider.data}
      onReload={() => void provider.refetch()}
      {...rest}
    />
  );
}

function AuthProviderNotFound() {
  const navigate = useNavigate();
  return (
    <Page measure="form">
      <PageTitle>
        <Trans>Auth provider not found</Trans>
      </PageTitle>
      <p className="text-sm text-muted-foreground">
        <Trans>It does not exist here, or it was deleted.</Trans>
      </p>
      <Button
        className="self-start"
        variant="outline"
        onClick={() => void navigate({ to: "/admin/auth-providers" })}
      >
        <Trans>Go to the auth providers</Trans>
      </Button>
    </Page>
  );
}

const noEdits: Record<2 | 3 | 4, boolean> = { 2: false, 3: false, 4: false };

const headingId = (step: GuideStepNumber) => `provider-step-${step}`;

/**
 * A provider's page: its setup as five steps, one open at a time. A draft
 * opens on the first step with something left and each save goes on to the
 * next; one in use starts folded, each step saying on a line what is set. A
 * test sign-in comes back to the last step, which shows its result.
 */
function AuthProviderPage({
  provider,
  onReload,
  test: tested,
  onTestOutdated,
  leave = (url) => window.location.assign(url),
}: Omit<AuthProviderScreenProps, "slug"> & {
  provider: AuthProvider;
  onReload: () => void;
}) {
  const { i18n, t } = useLingui();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { slug, display_name: name, missing } = provider;
  const type = providerType(provider);
  const features = useExperimentalFeatures();
  const state = providerState(provider, features);
  const draft = state === "draft";
  const off = state === "feature_off";

  const [open, setOpen] = useState(() => (tested ? 5 : firstStep(provider, state)));
  const [edited, setEdited] = useState(noEdits);
  const [dialog, setDialog] = useState<"appearance" | "delete">();
  const gone = useRef(false);

  const mark = useCallback(
    (step: 2 | 3 | 4, dirty: boolean) =>
      setEdited((was) => (was[step] === dirty ? was : { ...was, [step]: dirty })),
    [],
  );
  const markConnection = useCallback((dirty: boolean) => mark(2, dirty), [mark]);
  const markAdmission = useCallback((dirty: boolean) => mark(3, dirty), [mark]);
  const markAccess = useCallback((dirty: boolean) => mark(4, dirty), [mark]);

  /** Opens a step and moves the focus to it, so the keyboard goes on from there. */
  const goTo = (step: GuideStepNumber) => {
    flushSync(() => setOpen(step));
    const heading = document.getElementById(headingId(step));
    heading?.focus({ preventScroll: true });
    heading?.closest("section")?.scrollIntoView({ block: "nearest" });
  };

  /** Puts the provider a write answered in place of the one read. */
  const remember = (saved: AuthProvider) => {
    queryClient.setQueryData(authProviderQuery(saved.slug).queryKey, saved);
    void queryClient.invalidateQueries({ queryKey: authProvidersKey, exact: true });
    // The sign-in page offers what is enabled.
    void queryClient.invalidateQueries({ queryKey: authMethodsQuery.queryKey });
  };
  const test = useMutation({
    mutationFn: () => authProviderApi.test(slug),
    meta: { toast: false },
  });
  const signIn = useMutation({
    mutationFn: () => beginTestSignIn(slug),
    // Nothing of it is in the audit log.
    meta: { toast: false, readsAuditAgain: false },
    onSuccess: (url) => leave(url),
    onError: () => {
      // The refusal is said in the last step, wherever the test was started,
      // and what it refuses may have changed since the page was read.
      goTo(5);
      onReload();
    },
  });
  const result = useQuery({
    ...testSignInQuery(slug, tested ?? ""),
    enabled: tested !== undefined && !off,
  });
  const passed = result.data !== undefined && result.data.verdict.outcome !== "refuse";
  /** Forgets what the tests answered, which was of the settings before a save. */
  const forgetTests = () => {
    test.reset();
    signIn.reset();
    if (tested) onTestOutdated?.();
  };
  const toggle = useMutation({
    mutationFn: (enable: boolean) =>
      enable ? authProviderApi.enable(slug) : authProviderApi.disable(slug),
    onSuccess: (saved) => {
      remember(saved);
      if (saved.enabled) setOpen(null);
      toast.success(
        saved.enabled
          ? t`${name} is enabled. Its button is on the sign-in page.`
          : t`${name} is disabled.`,
      );
    },
    // What was missing may have changed since the page was read.
    onError: onReload,
  });
  const remove = useMutation({
    mutationFn: () => authProviderApi.remove(slug),
    meta: { toast: false },
    onSuccess: async () => {
      gone.current = true;
      // Leave the page before forgetting the provider: reading it again
      // while it is shown would answer 404 and say it was not found.
      await navigate({ to: "/admin/auth-providers" });
      queryClient.removeQueries({ queryKey: authProviderQuery(slug).queryKey, exact: true });
      void queryClient.invalidateQueries({ queryKey: authProvidersKey, exact: true });
      void queryClient.invalidateQueries({ queryKey: authMethodsQuery.queryKey });
    },
  });

  const saved = (step: 2 | 3) => (answer: AuthProvider | undefined) => {
    if (answer) {
      remember(answer);
      forgetTests();
      const lacks = stepLacks(answer, step);
      toast.success(
        draft && lacks ? t`Saved. This step still lacks something.` : t`${name} is saved.`,
      );
      if (lacks) return;
    }
    if (draft) goTo(step === 2 ? 3 : 4);
  };

  const missingIn = (step: GuideStepNumber) =>
    missing.filter((field) => stepOfField(field) === step).length;
  const missingNames = new Intl.ListFormat(i18n.locale, { type: "conjunction" }).format(
    missing.map((field) => providerFieldLabel(i18n, field)),
  );
  const enable = (variant: "default" | "outline") => (
    <MissingReason reason={missing.length > 0 ? t`Missing: ${missingNames}` : undefined}>
      <Button variant={variant} disabled={toggle.isPending} onClick={() => toggle.mutate(true)}>
        <Trans>Enable</Trans>
      </Button>
    </MissingReason>
  );
  const mappings = useQuery(groupMappingsQuery(slug));
  // Called as the page of the switches calls it, where the banner leads.
  const feature = type === "yandex" ? <Trans>Yandex ID</Trans> : <ProviderTypeName type={type} />;
  const inUse =
    provider.member_count > 0
      ? t`Members have signed in through it, so it cannot be deleted. Disable it instead.`
      : undefined;

  /** What every step takes from the page: its number, and whether it is open. */
  const step = (number: GuideStepNumber) => ({
    number,
    open: open === number,
    onToggle: () => setOpen((was) => (was === number ? null : number)),
    headingId: headingId(number),
  });
  const access = (
    <GuideStep
      {...step(4)}
      title={<Trans context="auth provider">Access</Trans>}
      optional
      done={(mappings.data?.items.length ?? 0) > 0}
      unsaved={edited[4]}
      summary={<AccessSummary provider={provider} />}
      description={
        <Trans>
          The provider's group mappings: what people may do once they are in. Without a row here, a
          new member sees no project until somebody gives them a role.
        </Trans>
      }
    >
      <ProviderAccess
        provider={provider}
        draft={draft}
        onDirty={markAccess}
        onSaved={(changed) => {
          if (changed) forgetTests();
          if (draft) goTo(5);
        }}
      />
    </GuideStep>
  );

  return (
    <Page measure="form">
      <LeaveGuard
        when={Object.values(edited).some(Boolean)}
        // Taking an outdated test out of the address leaves nothing behind.
        keeps={(from, to) => gone.current || from.pathname === to.pathname}
      />
      <PageHeader
        title={name}
        icon={<ProviderIcon icon={provider.icon} />}
        badge={provider.experimental_feature === null ? undefined : <ExperimentalBadge />}
        meta={[
          <ProviderStateBadge state={state} />,
          <ProviderTypeName type={type} />,
          <Code>{slug}</Code>,
          state === "enabled" && provider.enabled_at !== undefined && (
            <span>
              <Trans>
                Since <Moment value={provider.enabled_at} day />
              </Trans>
            </span>
          ),
          // None, when nobody has signed in, says the same twice.
          !draft && (provider.member_count > 0 || provider.last_sign_in_at !== undefined) && (
            <Plural value={provider.member_count} one="# member" other="# members" />
          ),
          !draft &&
            (provider.last_sign_in_at === undefined ? (
              <Trans>Nobody has signed in yet</Trans>
            ) : (
              <span>
                <Trans>
                  Last sign-in <Moment value={provider.last_sign_in_at} relative />
                </Trans>
              </span>
            )),
        ]}
        actions={
          provider.enabled ? (
            <Button
              variant="outline"
              disabled={toggle.isPending}
              onClick={() => toggle.mutate(false)}
            >
              <Trans>Disable</Trans>
            </Button>
          ) : off ? undefined : (
            enable("default")
          )
        }
        more={
          <>
            {off ? null : (
              <>
                <RowMenuItem
                  label={t`Name and icon`}
                  icon={PaletteIcon}
                  onSelect={() => setDialog("appearance")}
                >
                  <Trans>Name and icon</Trans>
                </RowMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            <RowMenuItem
              label={t`Delete`}
              icon={Trash2Icon}
              destructive
              refused={inUse}
              onSelect={() => setDialog("delete")}
            >
              <Trans>Delete</Trans>
            </RowMenuItem>
          </>
        }
      />
      {draft ? <Checklist provider={provider} signIn={signIn} onGo={goTo} /> : null}
      {state === "disabled" ? (
        <Banner title={<Trans>This provider is disabled</Trans>}>
          <p>
            <Trans>
              It is not on the sign-in page and its sign-ins are refused. Its members, linked
              accounts and roles are kept.
            </Trans>
          </p>
        </Banner>
      ) : null}
      {off ? (
        <>
          <Banner
            tone="warning"
            title={<Trans>The experimental feature {feature} is off</Trans>}
            action={
              <Button variant="outline" asChild>
                <Link to="/admin/experimental-features">
                  <Trans>Experimental features</Trans>
                </Link>
              </Button>
            }
          >
            <p>
              <Trans>
                Nobody can sign in through this provider, and its setup cannot be changed, until the
                feature is switched on. Its members, linked accounts and roles are kept.
              </Trans>
            </p>
            {tested ? (
              <p>
                <Trans>The result of your test sign-in cannot be read until then either.</Trans>
              </p>
            ) : null}
          </Banner>
          <Guide>{access}</Guide>
        </>
      ) : (
        <Guide>
          <GuideStep
            {...step(1)}
            title={<RegistrationTitle provider={provider} />}
            done={connected(provider)}
            summary={<RegistrationSummary provider={provider} />}
            description={<RegistrationDescription provider={provider} />}
          >
            <ProviderRegistration provider={provider} />
            {draft ? (
              <div className="flex justify-end">
                <Button onClick={() => goTo(2)}>
                  {type === "saml" ? (
                    <Trans>I have the metadata</Trans>
                  ) : (
                    <Trans>I have the client ID and secret</Trans>
                  )}
                </Button>
              </div>
            ) : null}
          </GuideStep>
          <GuideStep
            {...step(2)}
            title={<Trans>Connection</Trans>}
            done={missingIn(2) === 0}
            missing={missingIn(2)}
            unsaved={edited[2]}
            summary={<ConnectionSummary provider={provider} />}
            description={<ConnectionDescription provider={provider} />}
          >
            <ProviderConnection
              provider={provider}
              draft={draft}
              onSaved={saved(2)}
              onDirty={markConnection}
            />
          </GuideStep>
          <GuideStep
            {...step(3)}
            title={<Trans>Who may sign in</Trans>}
            done={missingIn(3) === 0}
            missing={missingIn(3)}
            unsaved={edited[3]}
            summary={<AdmissionSummary provider={provider} />}
            description={
              <Trans>
                Which accounts this provider lets in, and what happens the first time one of them
                signs in.
              </Trans>
            }
          >
            <ProviderAdmission
              provider={provider}
              draft={draft}
              onSaved={saved(3)}
              onDirty={markAdmission}
            />
          </GuideStep>
          {access}
          <GuideStep
            {...step(5)}
            title={
              provider.enabled ? <Trans context="step">Test</Trans> : <Trans>Test and enable</Trans>
            }
            done={provider.enabled || passed}
            summary={
              provider.enabled ? (
                <Trans>Check the connection, or try a sign-in that changes nothing</Trans>
              ) : (
                <Trans>Try a sign-in that changes nothing, then enable</Trans>
              )
            }
            description={<Trans>See what members will meet before they do.</Trans>}
          >
            <TestConnection provider={provider} test={test} />
            <div className="flex min-w-0 flex-col gap-5 border-t pt-5">
              <TestSignInStep provider={provider} start={signIn} test={tested} onGo={goTo} />
            </div>
            {provider.enabled ? null : (
              <div className="border-t pt-5">
                <ActionRow title={<Trans>Enable</Trans>} action={enable("default")}>
                  {missing.length === 0 ? (
                    <Trans>Puts “Sign in with {name}” on the sign-in page.</Trans>
                  ) : (
                    <Trans>Still missing: {missingNames}.</Trans>
                  )}
                </ActionRow>
              </div>
            )}
          </GuideStep>
        </Guide>
      )}
      {provider.kind === "saml" && (!draft || provider.rotation_pending) ? (
        <SamlCertificates provider={provider} onChanged={remember} onReload={onReload} />
      ) : null}
      <DangerZone>
        <DangerZoneRow
          title={<Trans>Delete this provider</Trans>}
          description={inUse ?? <Trans>Its settings and its button are gone for good.</Trans>}
          action={
            <MissingReason reason={inUse}>
              <Button variant="destructive" onClick={() => setDialog("delete")}>
                <Trans>Delete provider</Trans>
              </Button>
            </MissingReason>
          }
        />
      </DangerZone>
      <ProviderAppearance
        provider={provider}
        open={dialog === "appearance"}
        onOpenChange={(shown) => setDialog(shown ? "appearance" : undefined)}
        onSaved={(answer) => {
          remember(answer);
          setDialog(undefined);
          const { display_name: savedName } = answer;
          toast.success(t`${savedName} is saved.`);
        }}
      />
      <ConfirmDialog
        open={dialog === "delete"}
        onOpenChange={(shown) => {
          if (!shown) {
            remove.reset();
            setDialog(undefined);
          }
        }}
        title={t`Delete ${name}`}
        confirmLabel={<Trans>Delete provider</Trans>}
        destructive
        pending={remove.isPending}
        refusal={remove.error}
        onConfirm={() => remove.mutate()}
      >
        <p>
          <Trans>
            Members can no longer sign in through it. A provider that members have signed in
            through, or that granted access through its group mappings, cannot be deleted; disable
            it instead. This cannot be undone.
          </Trans>
        </p>
      </ConfirmDialog>
    </Page>
  );
}

/** An action as it is, or shown off with the reason it cannot be taken yet. */
function MissingReason({
  reason,
  children,
}: {
  reason: string | undefined;
  children: ReactElement<{ className?: string }>;
}) {
  return reason === undefined ? (
    children
  ) : (
    <DisabledAction reason={reason}>{children}</DisabledAction>
  );
}

/** What a draft still needs before it can be enabled, each leading to the step that asks for it. */
function Checklist({
  provider,
  signIn,
  onGo,
}: {
  provider: AuthProvider;
  signIn: TestSignInStart;
  onGo: (step: GuideStepNumber) => void;
}) {
  const { i18n } = useLingui();
  const { missing } = provider;
  const type = providerType(provider);
  return (
    <Card
      aria-labelledby="checklist"
      className="grid items-center gap-x-8 gap-y-4 bg-muted/50 px-5 py-4 text-sm sm:grid-cols-[1fr_auto]"
    >
      <div role="status" className="flex flex-col gap-0.5">
        <h2 id="checklist" className="font-medium">
          {missing.length === 0 ? (
            <Trans>Nothing is missing</Trans>
          ) : (
            <Plural
              value={missing.length}
              one="# thing left before you can enable it"
              other="# things left before you can enable it"
            />
          )}
        </h2>
        <p className="text-muted-foreground">
          {missing.length > 0 ? (
            <Trans>What you save is kept, and members do not see the provider yet.</Trans>
          ) : admitsNobodyNew(provider) ? (
            <Trans>
              But as set in{" "}
              <StepLink step={3} onGo={onGo}>
                step 3
              </StepLink>
              , nobody new gets in.
            </Trans>
          ) : (
            <Trans>Run a test sign-in to see what members will meet, then enable it.</Trans>
          )}
        </p>
      </div>
      {missing.length === 0 ? (
        <Button
          variant="outline"
          className="justify-self-start"
          disabled={signIn.isPending}
          onClick={() => signIn.mutate()}
        >
          <Trans>Test sign-in</Trans>
        </Button>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {neededFields(type).map((field) => {
            const left = missing.includes(field);
            const step = stepOfField(field);
            return (
              <li key={field} className="flex items-center gap-2">
                {left ? (
                  <span
                    aria-hidden
                    className="size-3.5 shrink-0 rounded-full border-[1.5px] border-state-risk"
                  />
                ) : (
                  <CheckIcon aria-hidden className="size-3.5 shrink-0 text-primary-ink" />
                )}
                <button
                  type="button"
                  onClick={() => onGo(step)}
                  className={
                    left ? "cursor-pointer underline" : "cursor-pointer text-muted-foreground"
                  }
                >
                  {providerFieldLabel(i18n, field)}
                  <span className="sr-only">
                    {left ? <Trans>, missing</Trans> : <Trans>, set</Trans>}
                  </span>
                </button>
                <span className="text-muted-foreground">
                  <Trans>step {step}</Trans>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
