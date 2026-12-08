import type { AuthProvider, TestSignIn } from "@flagnetic/api";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { CircleAlertIcon, CircleCheckIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";

import { Code, Codes, Listed, StepLink } from "@/components/provider-facts";
import { TestSignInRefusal } from "@/components/test-sign-in-refusal";
import { Button } from "@/components/ui/button";
import { KeyValue, KeyValueItem } from "@/components/ui/key-value";
import { roleName } from "@/lib/access-names";
import { type GuideStepNumber, providerType, sendsGroups } from "@/lib/auth-providers";
import { cn } from "@/lib/cn";
import { projectLabel } from "@/lib/group-mappings";
import { projectsQuery } from "@/lib/queries";
import { linkedByAddress, matchedDomain, saidVerified, testedMember } from "@/lib/test-sign-in";

type GoTo = (step: GuideStepNumber) => void;

/**
 * What a test sign-in found, the conclusion first: what a sign-in would have
 * done, what decided it, and what the identity provider sent.
 */
export function TestSignInResult({
  provider,
  result,
  pending,
  onAgain,
  onGo,
}: {
  provider: AuthProvider;
  result: TestSignIn;
  /** Whether another test is being started. */
  pending: boolean;
  onAgain: () => void;
  onGo: GoTo;
}) {
  const { t } = useLingui();
  const place = useRef<HTMLElement>(null);
  // The browser comes back to the top of a page whose answer is at its end.
  useEffect(() => {
    place.current?.focus({ preventScroll: true });
    place.current?.scrollIntoView({ block: "start" });
  }, []);
  const refused = result.verdict.outcome === "refuse";
  const name = provider.display_name;
  const Icon = refused ? CircleAlertIcon : CircleCheckIcon;
  return (
    <section
      ref={place}
      tabIndex={-1}
      aria-label={t`Result of the test sign-in`}
      className="min-w-0 scroll-mt-36 divide-y overflow-hidden rounded-md border text-sm outline-none"
    >
      <div className={cn("flex gap-3 p-4", refused ? "bg-destructive/5" : "bg-state-on/8")}>
        <Icon
          aria-hidden
          className={cn("size-5 shrink-0", refused ? "text-destructive" : "text-state-on")}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1 wrap-anywhere">
          {refused ? (
            <TestSignInRefusal provider={provider} result={result} onGo={onGo} />
          ) : (
            <Admission provider={provider} result={result} onGo={onGo} />
          )}
        </div>
      </div>
      <Decision provider={provider} result={result} />
      {result.claims ? (
        <Part title={<Trans>What {name} sent</Trans>}>
          <Claims provider={provider} claims={result.claims} />
        </Part>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-4 py-3">
        <p className="min-w-0 flex-1 basis-56 text-xs text-muted-foreground">
          <Trans>
            Nothing was changed or created. Only you can open this result, for 10 minutes after the
            test.
          </Trans>
        </p>
        <Button variant="outline" disabled={pending} onClick={onAgain}>
          <Trans>Try again</Trans>
        </Button>
      </div>
    </section>
  );
}

/** A part of the result under its heading. */
function Part({ title, children }: { title: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-3 p-4">
      <h4 id={id} className="font-medium">
        {title}
      </h4>
      <KeyValue named>{children}</KeyValue>
    </div>
  );
}

/** The roles the provider's mappings would give, each as "Viewer in Checkout". */
function useRoles(result: TestSignIn): { key: string; label: ReactNode; from?: ReactNode }[] {
  const { i18n } = useLingui();
  const projects = useQuery(projectsQuery).data ?? [];
  const roles = result.grants.map((grant) => {
    const role = roleName(i18n, grant.role);
    const project = projectLabel(projects, grant.project);
    return {
      key: `${grant.project}/${grant.role}`,
      label: (
        <Trans>
          {role} in {project}
        </Trans>
      ),
      from: (
        <Listed
          items={[
            ...(grant.all_members ? [<Trans key="">every member</Trans>] : []),
            ...grant.groups.map((group) => <Code key={group}>{group}</Code>),
          ]}
        />
      ),
    };
  });
  return result.instance_admin
    ? [{ key: "", label: <Trans>Instance admin</Trans> }, ...roles]
    : roles;
}

/** How many roles the verdict names before it only counts them; the rows below have them all. */
const namedRoles = 3;

/** What a sign-in that gets in would do, in one sentence that begins in the title. */
function Admission({
  provider,
  result,
  onGo,
}: {
  provider: AuthProvider;
  result: TestSignIn;
  onGo: GoTo;
}) {
  const roles = useRoles(result);
  const { verdict } = result;
  const name = provider.display_name;
  const member = testedMember(result);
  const given = (
    <Listed
      items={roles.map(({ key, label }) => (
        <span key={key}>{label}</span>
      ))}
    />
  );
  switch (verdict.outcome) {
    case "provision":
      return (
        <>
          <h3 className="font-semibold">
            <Trans>Would create the member {member}</Trans>
          </h3>
          <p>
            {roles.length === 0 ? (
              <Trans>
                with no role, so they would see no project. Add one in{" "}
                <StepLink step={4} onGo={onGo}>
                  step 4
                </StepLink>
                .
              </Trans>
            ) : roles.length > namedRoles ? (
              <Plural
                value={roles.length}
                one="and give them # role"
                other="and give them # roles"
              />
            ) : (
              <Trans>and give them {given}</Trans>
            )}
          </p>
        </>
      );
    case "activate_invitation":
      return (
        <>
          <h3 className="font-semibold">
            <Trans>Would accept the invitation of {member}</Trans>
          </h3>
          <p>
            <Trans>and make them an active member</Trans>
          </p>
        </>
      );
    case "link":
      return (
        <>
          <h3 className="font-semibold">
            <Trans>Would sign in as the existing member {member}</Trans>
          </h3>
          <p>
            {linkedByAddress(provider, result) ? (
              <Trans>and link this {name} account to them, because the address matches</Trans>
            ) : (
              <Trans>
                and link this {name} account to them, because the directory created them for it
              </Trans>
            )}
          </p>
        </>
      );
    default:
      return (
        <>
          <h3 className="font-semibold">
            <Trans>Would sign in as {member}</Trans>
          </h3>
          <p>
            <Trans>because this {name} account is linked to them already</Trans>
          </p>
        </>
      );
  }
}

/** What the verdict rests on: the address, the required groups and the mappings. */
function Decision({ provider, result }: { provider: AuthProvider; result: TestSignIn }) {
  const roles = useRoles(result);
  const { claims, verdict, required_groups: groups } = result;
  if (!claims) return null;
  const refused = verdict.outcome === "refuse";
  const matched = matchedDomain(provider, claims.email);
  const domain = <Code>{matched}</Code>;
  const address =
    verdict.outcome === "sign_in" ? (
      <Trans>Not asked: the account is linked already</Trans>
    ) : verdict.outcome === "link" && !linkedByAddress(provider, result) ? (
      <Trans>Not asked: the directory created the member for this account</Trans>
    ) : matched !== undefined ? (
      <Trans>Matches {domain}</Trans>
    ) : verdict.code === "email_not_allowed" ? (
      <span className="text-destructive">
        {provider.domains.length === 0 ? <Trans>No domain is set</Trans> : <Trans>No match</Trans>}
      </span>
    ) : null;
  const asked = groups !== undefined && groups.required.length > 0;
  // Such as an account without an address, which nothing was asked about.
  if (refused && !asked && !address) return null;
  const matchedGroups = <Codes values={groups?.matched ?? []} />;
  const requiredGroups = <Codes values={groups?.required ?? []} />;
  return (
    <Part title={<Trans>How it was decided</Trans>}>
      {address ? <KeyValueItem term={<Trans>Email domain</Trans>}>{address}</KeyValueItem> : null}
      {asked ? (
        <KeyValueItem term={<Trans>Required groups</Trans>}>
          {groups.matched.length > 0 ? (
            <Trans>In {matchedGroups}</Trans>
          ) : (
            <span className="text-destructive">
              <Trans>In none of {requiredGroups}</Trans>
            </span>
          )}
        </KeyValueItem>
      ) : null}
      {refused ? null : (
        <KeyValueItem term={<Trans>Roles</Trans>}>
          {roles.length === 0 ? (
            <span className="text-muted-foreground">
              <Trans>None through this provider</Trans>
            </span>
          ) : (
            <ul className="flex flex-col gap-1">
              {roles.map(({ key, label, from }) => (
                <li key={key}>
                  {label}
                  {from ? <span className="text-muted-foreground"> · {from}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </KeyValueItem>
      )}
    </Part>
  );
}

/** The claims as they were received, saying of each that was not. */
function Claims({
  provider,
  claims,
}: {
  provider: AuthProvider;
  claims: NonNullable<TestSignIn["claims"]>;
}) {
  const type = providerType(provider);
  const verified = saidVerified(provider, claims);
  const notSent = (
    <span className="text-muted-foreground">
      <Trans>Not sent</Trans>
    </span>
  );
  const code = (value: string | undefined) => (value ? <Code>{value}</Code> : notSent);
  return (
    <>
      <KeyValueItem term={<Trans>Account ID</Trans>}>{code(claims.subject)}</KeyValueItem>
      <KeyValueItem term={<Trans>Email</Trans>}>{code(claims.email)}</KeyValueItem>
      <KeyValueItem term={<Trans>Email verified</Trans>}>
        {verified === undefined ? (
          notSent
        ) : verified ? (
          <Trans>Yes</Trans>
        ) : (
          <Trans>No, or not sent</Trans>
        )}
      </KeyValueItem>
      <KeyValueItem term={<Trans context="of a person">Name</Trans>}>
        {claims.name || notSent}
      </KeyValueItem>
      {type === "google" || claims.hd ? (
        <KeyValueItem term={<Trans>Workspace domain</Trans>}>{code(claims.hd)}</KeyValueItem>
      ) : null}
      {sendsGroups(type) || claims.groups ? (
        <KeyValueItem
          term={type === "github" ? <Trans>Organizations and teams</Trans> : <Trans>Groups</Trans>}
        >
          {claims.groups === undefined ? (
            <span className="text-muted-foreground">
              <Trans>No list of them was sent</Trans>
            </span>
          ) : claims.groups.length === 0 ? (
            <span className="text-muted-foreground">
              <Trans>None</Trans>
            </span>
          ) : (
            <Codes values={[...new Set(claims.groups)]} />
          )}
        </KeyValueItem>
      ) : null}
    </>
  );
}
