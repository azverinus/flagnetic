import type { PasskeyRequirement } from "@flagnetic/api";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ExternalLinkIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { type Control, Controller } from "react-hook-form";

import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { ChoiceCards } from "@/components/ui/choice-cards";
import { Details } from "@/components/ui/details";
import { SwitchField } from "@/components/ui/switch-field";
import { type AuthSettingsValues, passkeyRequirements } from "@/lib/auth-settings";
import type { ApiError } from "@/lib/errors";
import { myPasskeysQuery } from "@/lib/queries";

const requirements: Record<
  PasskeyRequirement,
  { title: MessageDescriptor; description: MessageDescriptor }
> = {
  off: {
    title: msg({ message: "Off", context: "passkey requirement" }),
    description: msg`A password is enough for a member who holds no passkey`,
  },
  instance_admins: {
    title: msg`Instance admins`,
    description: msg`Whoever administers the instance confirms a password with a passkey`,
  },
  everyone: {
    title: msg({ message: "Everyone", context: "passkey requirement" }),
    description: msg`Every member who signs in with a password confirms it with a passkey`,
  },
};

export type PasskeySettingsProps = {
  control: Control<AuthSettingsValues>;
  /** Of whom a passkey is required now, whatever the form holds. */
  stored: PasskeyRequirement;
  /** Why the last save was refused, when it was over these settings. */
  refusal?: ReactNode;
};

/**
 * Whether a passkey alone signs members in, and who must confirm their
 * password with one. On an instance whose address no passkey can belong to,
 * neither can be set, but a requirement left from before can be lifted:
 * nobody could meet it.
 */
export function PasskeySettings({ control, stored, refusal }: PasskeySettingsProps) {
  const { i18n } = useLingui();
  const unavailable = useQuery(myPasskeysQuery).data === null;
  return (
    <>
      {unavailable ? (
        <Banner tone="warning" title={<Trans>Passkeys are unavailable</Trans>}>
          <p>
            <Trans>
              Passkeys belong to the address of the instance, which is not set or has no domain
              name. Set <code className="font-mono">FLAGNETIC_BASE_URL</code> on the server to an
              address with a domain name and restart it.
            </Trans>
          </p>
        </Banner>
      ) : null}
      <Controller
        control={control}
        name="passkey_sign_in_enabled"
        render={({ field }) => (
          <SwitchField
            label={<Trans>Passkey sign-in</Trans>}
            hint={<Trans>Members sign in with a passkey alone, without a password</Trans>}
            details={
              <Trans>
                Switching it off ends the sessions opened with a passkey alone, this one too if you
                signed in that way. Passkeys are kept and still confirm a password.
              </Trans>
            }
            checked={field.value}
            disabled={unavailable}
            onCheckedChange={field.onChange}
          />
        )}
      />
      <div className="flex flex-col gap-2">
        <Controller
          control={control}
          name="passkey_required"
          render={({ field }) => (
            <ChoiceCards
              label={<Trans>Require a passkey with the password</Trans>}
              hint={
                <Trans>
                  A member who already holds a passkey is always asked for it after the password,
                  whatever is chosen here
                </Trans>
              }
              columns={3}
              value={field.value}
              onChange={field.onChange}
              options={passkeyRequirements.map((requirement) => ({
                value: requirement,
                title: i18n._(requirements[requirement].title),
                description: i18n._(requirements[requirement].description),
                disabled: unavailable && (stored === "off" || requirement !== "off"),
              }))}
            />
          )}
        />
        {refusal}
        <Details>
          <Trans>
            Signing in through a provider never asks for a passkey. Whoever the requirement covers
            without one adds it right after their next password. Ask members to add theirs before
            you switch it on: until then, a stolen password is enough to add one. A member who lost
            their only passkey needs an instance admin to remove it.
          </Trans>
        </Details>
      </div>
    </>
  );
}

/** Why the auth settings were not saved, for a refusal that is over passkeys; undefined for any other. */
export function passkeySettingsRefusal(error: ApiError): ReactNode {
  const explained = explain(error);
  return explained && <BroughtIntoView answering={error}>{explained}</BroughtIntoView>;
}

/**
 * A refusal told where its settings are. Save is further down the page, so
 * on a small screen the refusal would otherwise appear out of sight; in the
 * middle, because the bar of unsaved changes covers the bottom.
 */
function BroughtIntoView({ answering, children }: { answering: ApiError; children: ReactNode }) {
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    place.current?.scrollIntoView({ block: "center" });
  }, [answering]);
  return <div ref={place}>{children}</div>;
}

function explain(error: ApiError): ReactNode {
  switch (error.code) {
    case "passkey_required_for_caller":
      return (
        <Banner
          tone="error"
          role="alert"
          title={<Trans>Not saved: you hold no passkey yourself</Trans>}
          action={
            <Button variant="outline" size="sm" asChild>
              {/* Beside this page, which holds what is to be saved again. */}
              <Link to="/settings/sign-in-methods" target="_blank">
                <Trans>Add a passkey</Trans>
                <ExternalLinkIcon aria-hidden />
                <span className="sr-only">
                  <Trans>(opens in a new tab)</Trans>
                </span>
              </Link>
            </Button>
          }
        >
          <Trans>
            The requirement would cover you too. Add a passkey of your own first, then save again.
          </Trans>
        </Banner>
      );
    case "base_url_required":
      return (
        <Banner
          tone="error"
          role="alert"
          title={<Trans>Not saved: nobody could add a passkey</Trans>}
        >
          <p>
            <Trans>
              This instance has no address a passkey can belong to. Set{" "}
              <code className="font-mono">FLAGNETIC_BASE_URL</code> on the server to an address with
              a domain name and restart it first.
            </Trans>
          </p>
        </Banner>
      );
    case "experimental_feature_disabled":
      return (
        <Banner
          tone="error"
          role="alert"
          title={<Trans>Not saved: passkeys are switched off now</Trans>}
        >
          <Trans>
            Their settings cannot be changed while they are off. Save again to keep your other
            changes.
          </Trans>
        </Banner>
      );
    default:
      return undefined;
  }
}
