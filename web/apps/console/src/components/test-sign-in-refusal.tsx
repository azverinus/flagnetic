import type { AuthProvider, TestSignIn } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { Code, Listed, ProviderTypeName, StepLink } from "@/components/provider-facts";
import {
  authProvidersQuery,
  choosesVerifiedEmail,
  type GuideStepNumber,
  isPreset,
  providerType,
  sendsGroups,
} from "@/lib/auth-providers";
import { ssoErrorMessage } from "@/lib/sso-errors";
import { emailDomain, testedMember, testRefusal } from "@/lib/test-sign-in";

type GoTo = (step: GuideStepNumber) => void;

/** Why a sign-in would be refused, what the person would read, and where the admin changes it. */
export function TestSignInRefusal({
  provider,
  result,
  onGo,
}: {
  provider: AuthProvider;
  result: TestSignIn;
  onGo: GoTo;
}) {
  const { i18n } = useLingui();
  const { verdict, claims } = result;
  const code = verdict.code ?? "";
  const enforced = verdict.provider;
  const providers = useQuery({ ...authProvidersQuery, enabled: enforced !== undefined });
  const enforcedName =
    providers.data?.find(({ slug }) => slug === enforced)?.display_name ?? enforced;
  const { title, advice } = useRefusal({ provider, result, enforcedName, onGo });
  const said = ssoErrorMessage(
    i18n,
    code,
    code === "sso_required" ? enforcedName : provider.display_name,
  );
  return (
    <>
      <h3 className="font-semibold">{title}</h3>
      {claims ? (
        <p>
          <Trans>The sign-in page would say: “{said}”</Trans>
        </p>
      ) : (
        <p>{said}</p>
      )}
      {advice ? <p>{advice}</p> : null}
    </>
  );
}

function useRefusal({
  provider,
  result,
  enforcedName,
  onGo,
}: {
  provider: AuthProvider;
  result: TestSignIn;
  enforcedName: string | undefined;
  onGo: GoTo;
}): { title: ReactNode; advice?: ReactNode } {
  const { verdict, claims, required_groups: groups } = result;
  const type = providerType(provider);
  const name = provider.display_name;
  const email = <Code>{claims?.email}</Code>;
  const workspace = <Code>{claims?.hd}</Code>;
  const member = testedMember(result);
  const go = (step: GuideStepNumber) => ({ step, onGo });
  const required = (
    <Listed
      or
      items={(groups?.required ?? []).map((group) => (
        <Code key={group}>{group}</Code>
      ))}
    />
  );
  switch (testRefusal(provider, result)) {
    case "no_account":
      return {
        title: <Trans>The sign-in did not come back with an account</Trans>,
        advice: <FailureAdvice provider={provider} code={verdict.code ?? ""} onGo={onGo} />,
      };
    case "no_domains":
      return {
        title: <Trans>Would be refused: no email domain is set yet</Trans>,
        advice: (
          <Trans>
            Add the domains whose addresses you trust in <StepLink {...go(3)}>step 3</StepLink>.
          </Trans>
        ),
      };
    case "outside_domains":
      return {
        title: <Trans>Would be refused: the address is outside your domains</Trans>,
        advice:
          type === "google" && !claims?.hd ? (
            <Trans>
              This is a personal Google account, so adding its domain would not let it in. Sign in
              with an account of your Workspace.
            </Trans>
          ) : (
            <Trans>
              If {email} should get in, add its domain in <StepLink {...go(3)}>step 3</StepLink>.
            </Trans>
          ),
      };
    case "outside_workspace":
      return {
        title: <Trans>Would be refused: not a Workspace account of your domains</Trans>,
        advice: claims?.hd ? (
          <Trans>
            The address is in your domains, but the account is of the Workspace {workspace}. If that
            is your organization too, add {workspace} in <StepLink {...go(3)}>step 3</StepLink>.
          </Trans>
        ) : (
          <Trans>
            The address is in your domains, but the Google account is personal. Such an account gets
            in only when the person is invited, or is a member who linked it in Personal settings.
          </Trans>
        ),
      };
    case "no_groups_sent":
      return {
        title: <Trans>Would be refused: not in {required}</Trans>,
        advice:
          type === "saml" ? (
            <Trans>
              {name} sent no list of groups. Check there that it sends them, and the name of the
              groups attribute in <StepLink {...go(2)}>step 2</StepLink>.
            </Trans>
          ) : type === "github" ? (
            <Trans>{name} sent no list of groups. Check there that it sends them.</Trans>
          ) : (
            <Trans>
              {name} sent no list of groups. Check there that it sends them, and the scopes and the
              name of the groups claim in <StepLink {...go(2)}>step 2</StepLink>.
            </Trans>
          ),
      };
    case "outside_groups":
      return {
        title: <Trans>Would be refused: not in {required}</Trans>,
        advice: !sendsGroups(type) ? (
          <Trans>
            <ProviderTypeName type={type} /> sends no groups, so everybody is refused until you
            remove the required ones in <StepLink {...go(3)}>step 3</StepLink>.
          </Trans>
        ) : type === "github" ? (
          <Trans>
            If that is wrong, change the groups in <StepLink {...go(3)}>step 3</StepLink>, or check
            that the organization lets this OAuth app see its members.
          </Trans>
        ) : (
          <Trans>
            If that is wrong, change the groups in <StepLink {...go(3)}>step 3</StepLink>.
          </Trans>
        ),
      };
    case "enforced_elsewhere": {
      const domain = <Code>{emailDomain(verdict.member?.email ?? claims?.email ?? "")}</Code>;
      return {
        title: (
          <Trans>
            Would be refused: {domain} signs in through {enforcedName} only
          </Trans>
        ),
        advice: (
          <Trans>
            The domain is enforced to that provider in{" "}
            <Link to="/admin/auth-settings" className="underline">
              Auth settings
            </Link>
            .
          </Trans>
        ),
      };
    }
    case "deactivated":
      return {
        title: <Trans>Would be refused: {member} is deactivated</Trans>,
        advice: verdict.member?.id ? (
          <Trans>
            To let them in again, reactivate them on{" "}
            <Link
              to="/admin/members/$member"
              params={{ member: verdict.member.id }}
              className="underline"
            >
              their page
            </Link>
            .
          </Trans>
        ) : undefined,
      };
    case "no_email":
      return {
        title: <Trans>Would be refused: {name} sent no email address</Trans>,
        advice: isPreset(type) ? (
          <Trans>Check that the account has a verified address there.</Trans>
        ) : type === "saml" ? (
          <Trans>
            Check there that it sends one, and the name of the email attribute in{" "}
            <StepLink {...go(2)}>step 2</StepLink>.
          </Trans>
        ) : (
          <Trans>
            Check there that it sends one, and the scopes and the name of the email claim in{" "}
            <StepLink {...go(2)}>step 2</StepLink>.
          </Trans>
        ),
      };
    case "unverified_email":
      return {
        title: <Trans>Would be refused: the address is not verified</Trans>,
        advice: choosesVerifiedEmail(type) ? (
          <Trans>
            If every address in your domains is checked before {name} gives it out, turn off
            “Require a verified email” in <StepLink {...go(3)}>step 3</StepLink>.
          </Trans>
        ) : undefined,
      };
    case "not_linked":
      return {
        title: <Trans>Would be refused: the account is not linked to {member}</Trans>,
        advice: (
          <Trans>
            Turn on “Link existing members by email” in <StepLink {...go(3)}>step 3</StepLink>, or
            let the member link the account in Personal settings.
          </Trans>
        ),
      };
    case "not_a_member":
      return {
        title: <Trans>Would be refused: nobody here has this address</Trans>,
        advice: (
          <Trans>
            Invite the person, or turn on “Create members on first sign-in” in{" "}
            <StepLink {...go(3)}>step 3</StepLink>.
          </Trans>
        ),
      };
    case "cannot_be_created":
      return {
        title: <Trans>Would be refused: no member can have this address</Trans>,
        advice: <Trans>Check the email that {name} sent, below.</Trans>,
      };
    default:
      return { title: <Trans>Would be refused</Trans> };
  }
}

/** What usually makes a sign-in fail before anybody can be judged, by its code. */
function FailureAdvice({
  provider,
  code,
  onGo,
}: {
  provider: AuthProvider;
  code: string;
  onGo: GoTo;
}) {
  const saml = provider.kind === "saml";
  const codeShown = <Code>{code}</Code>;
  const go = (step: GuideStepNumber) => ({ step, onGo });
  switch (code) {
    case "idp_error":
      return saml ? (
        <Trans>
          Usually the ACS URL or the entity ID registered there differs from the one in{" "}
          <StepLink {...go(1)}>step 1</StepLink>. The server's log has the cause, in the record
          “test sign-in failed” ({codeShown}).
        </Trans>
      ) : (
        <Trans>
          Usually the redirect URI registered there differs from the one in{" "}
          <StepLink {...go(1)}>step 1</StepLink>, or the client ID in{" "}
          <StepLink {...go(2)}>step 2</StepLink> is of another app. The server's log has the cause,
          in the record “test sign-in failed” ({codeShown}).
        </Trans>
      );
    case "sso_failed":
      return saml ? (
        <Trans>
          Usually the metadata in <StepLink {...go(2)}>step 2</StepLink> is out of date, or the
          entity ID registered there differs from the one in <StepLink {...go(1)}>step 1</StepLink>.
          The server's log has the cause, in the record “test sign-in failed” ({codeShown}).
        </Trans>
      ) : (
        <Trans>
          Usually the client secret in <StepLink {...go(2)}>step 2</StepLink> is wrong. The server's
          log has the cause, in the record “test sign-in failed” ({codeShown}).
        </Trans>
      );
    default:
      return null;
  }
}
