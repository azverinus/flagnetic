import {
  type ExperimentalFeature,
  type ExperimentalFeatureName,
  switchExperimentalFeature,
} from "@flagnetic/api";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { UserRoundKeyIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { toast } from "sonner";

import { ProviderIcon } from "@/components/provider-icon";
import { QueryError } from "@/components/query-error";
import { useReauthentication } from "@/components/reauthentication";
import { Banner } from "@/components/ui/banner";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { RefusalNotice } from "@/components/ui/form-page";
import { IconTile } from "@/components/ui/icon-tile";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { SwitchField } from "@/components/ui/switch-field";
import { ApiError, unwrap } from "@/lib/errors";
import { experimentalFeaturesQuery, followSwitch } from "@/lib/experimental-features";
import { problemMessage } from "@/lib/problem-messages";
import { readAhead } from "@/lib/read-ahead";

/** The page, which a provider that confirmed who the member is sends them back to. */
const page = "/admin/experimental-features";

type Described = { name: MessageDescriptor; hint: MessageDescriptor; icon: ReactNode };

const described: Record<ExperimentalFeatureName, Described> = {
  passkeys: {
    name: msg`Passkeys`,
    hint: msg`Sign in and confirm a password with a fingerprint, a face or a PIN`,
    icon: <UserRoundKeyIcon aria-hidden />,
  },
  github: {
    name: msg`GitHub`,
    hint: msg`Sign in with a GitHub account and check its organization or team`,
    icon: <ProviderIcon icon="github" />,
  },
  google: {
    name: msg`Google`,
    hint: msg`Sign in with an account of your company's Google Workspace`,
    icon: <ProviderIcon icon="google" />,
  },
  yandex: {
    name: msg`Yandex ID`,
    hint: msg`Sign in with a Yandex account, a personal or a work one`,
    icon: <ProviderIcon icon="yandex" />,
  },
  oauth2: {
    name: msg`OAuth 2.0`,
    hint: msg`Sign in through a provider that speaks OAuth 2.0, not OpenID Connect`,
    icon: <ProviderIcon icon="key" />,
  },
};

export type ExperimentalFeaturesScreenProps = {
  /** The feature the member was switching off when they left to confirm who they are. */
  switchingOff?: ExperimentalFeatureName;
};

/**
 * The instance's experimental features, each with its switch. One is
 * switched on at once and off only after a dialog that says who loses what.
 * A switch moves once the server has answered, so it never claims what the
 * instance does not do.
 */
export function ExperimentalFeaturesScreen({ switchingOff }: ExperimentalFeaturesScreenProps) {
  const { i18n, t } = useLingui();
  const queryClient = useQueryClient();
  const router = useRouter();
  const features = useQuery(experimentalFeaturesQuery);
  const [asking, setAsking] = useState(switchingOff);
  const counting = useRef(false);
  const { confirmed, dialog } = useReauthentication(
    <Trans>
      With passkeys off a password alone signs members in again, so confirm first that it is you.
    </Trans>,
  );

  const change = useMutation({
    mutationFn: ({ feature, enabled }: { feature: ExperimentalFeatureName; enabled: boolean }) =>
      confirmed(
        () => unwrap(switchExperimentalFeature({ path: { feature }, body: { enabled } })),
        `${page}?switch_off=${feature}`,
      ),
    meta: { toast: false },
    onSuccess: async (switched) => {
      await followSwitch(queryClient, switched);
      // The router shows a page it has shown before at once and reads for it
      // afterwards. What those pages read has just been forgotten, so they
      // are opened as new ones, once it is read.
      router.clearCache();
      setAsking(undefined);
      toast.success(switchedMessage(i18n, switched));
    },
  });

  const onSwitch = async (feature: ExperimentalFeatureName, enabled: boolean) => {
    // One at a time: a dialog about to open must not turn into another's.
    if (change.isPending || counting.current) return;
    setAsking(undefined);
    if (enabled) {
      change.mutate({ feature, enabled });
      return;
    }
    change.reset();
    // Who uses it may have changed since the screen opened, and the dialog
    // is there to say it.
    counting.current = true;
    await readAhead({ queryClient }, () => [features.refetch()]);
    counting.current = false;
    setAsking(feature);
  };

  const asked = features.data?.find((each) => each.feature === asking && each.enabled);
  const refused = change.variables?.enabled && change.error instanceof ApiError && change.error;

  return (
    <Page measure="form">
      <PageHeader
        title={t`Experimental features`}
        description={
          <Trans>
            They are not proven on real deployments yet and may still change between minor versions.
            Each is off until you switch it on.
          </Trans>
        }
      />
      {features.data ? (
        <Card aria-label={t`Experimental features`}>
          <CardContent>
            <ul className="flex flex-col divide-y">
              {features.data.map(({ feature, enabled }) => (
                <li key={feature} className="flex items-start gap-3 py-4 first:pt-0 last:pb-0">
                  <IconTile>{described[feature].icon}</IconTile>
                  <div className="flex min-w-0 flex-1 flex-col gap-3">
                    <SwitchField
                      label={i18n._(described[feature].name)}
                      hint={i18n._(described[feature].hint)}
                      checked={enabled}
                      onCheckedChange={(checked) => void onSwitch(feature, checked)}
                    />
                    {refused && change.variables?.feature === feature ? (
                      <RefusalNotice>{switchOnRefusal(i18n, refused)}</RefusalNotice>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : features.isError ? (
        <QueryError error={features.error} onRetry={() => void features.refetch()} />
      ) : (
        <Skeleton className="h-96 w-full" aria-busy />
      )}
      <ConfirmDialog
        open={asked !== undefined}
        onOpenChange={(open) => {
          if (open) return;
          change.reset();
          setAsking(undefined);
        }}
        title={asked ? switchOffTitle(i18n, asked.feature) : ""}
        confirmLabel={<Trans>Switch off</Trans>}
        destructive
        pending={change.isPending}
        refusal={change.error}
        refusalBanner={switchOffRefusal}
        onConfirm={() => asked && change.mutate({ feature: asked.feature, enabled: false })}
      >
        {asked ? (
          <Consequences
            feature={asked}
            // A refusal that can be tried again leaves the warning standing.
            refused={change.error instanceof ApiError && Boolean(switchOffRefusal(change.error))}
          />
        ) : null}
      </ConfirmDialog>
      {dialog}
    </Page>
  );
}

function switchedMessage(i18n: I18n, { feature, enabled }: ExperimentalFeature): string {
  if (feature === "passkeys") {
    return enabled ? i18n._(msg`Passkeys are on.`) : i18n._(msg`Passkeys are off.`);
  }
  const name = i18n._(described[feature].name);
  return enabled
    ? i18n._(msg`Sign-in through ${name} is on.`)
    : i18n._(msg`Sign-in through ${name} is off.`);
}

function switchOffTitle(i18n: I18n, feature: ExperimentalFeatureName): string {
  if (feature === "passkeys") return i18n._(msg`Switch passkeys off`);
  const name = i18n._(described[feature].name);
  return i18n._(msg`Switch sign-in through ${name} off`);
}

/** Who uses the feature, what they lose, and who is left with no way in. */
function Consequences({ feature, refused }: { feature: ExperimentalFeature; refused: boolean }) {
  const { i18n, t } = useLingui();
  const name = i18n._(described[feature.feature].name);
  const { members, members_without_other_way_in: stranded } = feature;
  return (
    <>
      {feature.feature === "passkeys" ? (
        <>
          <p>
            {members === 0
              ? t`No member holds a passkey.`
              : t`${plural(members, {
                  one: "# member holds a passkey.",
                  other: "# members hold a passkey.",
                })}`}{" "}
            <Trans>
              A password alone signs members in again, even where a passkey was required.
            </Trans>
          </p>
          <p>
            <Trans>
              Sessions opened with a passkey end at once, this one too if you used one. Passkeys are
              kept and work again when you switch them back on.
            </Trans>
          </p>
        </>
      ) : (
        <>
          <p>
            {members === 0
              ? t`No member signs in through ${name}.`
              : t`${plural(members, {
                  one: `# member signs in through ${name} and will no longer be able to.`,
                  other: `# members sign in through ${name} and will no longer be able to.`,
                })}`}
          </p>
          <p>
            <Trans>
              Sessions opened this way end at once, this one too if you used it. Providers and
              linked accounts are kept and work again when you switch it back on.
            </Trans>
          </p>
        </>
      )}
      {stranded > 0 && !refused ? (
        <Banner
          tone="warning"
          title={t`${plural(stranded, {
            one: "# member is left without a way in",
            other: "# members are left without a way in",
          })}`}
          // Apart from the dialog's paragraphs, and not as quiet as they are.
          className="mt-2 text-foreground"
        >
          <Trans>
            Nothing else they hold signs them in. While local login is on, a password reset link
            from their page under Members lets them back in.
          </Trans>
        </Banner>
      ) : null}
    </>
  );
}

/** Why a feature stays on, where the general message speaks of other screens. */
function switchOffRefusal(error: ApiError): ReactNode {
  switch (error.code) {
    case "identity_required":
      return (
        <Banner
          tone="error"
          role="alert"
          title={<Trans>Not switched off: you would be locked out</Trans>}
        >
          <Trans>
            Nothing else you hold signs you in. First link a provider that stays on in your personal
            settings, or set a password with a password reset link.
          </Trans>
        </Banner>
      );
    case "provider_in_use": {
      const uses = Array.isArray(error.problem.used_by) ? error.problem.used_by : [];
      return (
        <Banner
          tone="error"
          role="alert"
          title={<Trans>Not switched off: the instance depends on it</Trans>}
        >
          {uses.includes("only way in") ? (
            <p>
              <Trans>
                Local login is off and no other provider is enabled. Switch local login on in Auth
                settings, or enable another provider first.
              </Trans>
            </p>
          ) : null}
          {uses.includes("only way in") && uses.length === 1 ? null : (
            <p>
              <Trans>
                An enforced domain signs in through one of its providers. Remove the domain in Auth
                settings first.
              </Trans>
            </p>
          )}
        </Banner>
      );
    }
    default:
      return undefined;
  }
}

/** Why a feature stays off. */
function switchOnRefusal(i18n: I18n, error: ApiError): string {
  return error.code === "base_url_required"
    ? i18n._(
        msg`Not switched on: members hold passkeys or must have one, and this instance has no address a passkey can belong to. Set FLAGNETIC_BASE_URL to an address with a domain name first.`,
      )
    : problemMessage(i18n, error);
}
