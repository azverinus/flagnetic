import type { AuthProvider, GroupMapping } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Controller, useWatch } from "react-hook-form";

import { FieldsConflictBanner } from "@/components/conflict-banner";
import { NeededLabel, StepActions } from "@/components/provider-connection";
import { Code, Listed, ProviderTypeName } from "@/components/provider-facts";
import { Field } from "@/components/ui/field";
import { FormRefusal } from "@/components/ui/form-page";
import { KeyValue, KeyValueItem } from "@/components/ui/key-value";
import { SwitchField } from "@/components/ui/switch-field";
import { TagsInput } from "@/components/ui/tags-input";
import { roleName } from "@/lib/access-names";
import {
  choosesVerifiedEmail,
  domainProblem,
  domainsOf,
  groupsOf,
  neverVerifiesEmail,
  providerType,
  sendsGroups,
  violationWithin,
} from "@/lib/auth-providers";
import { groupMappingsQuery, projectLabel } from "@/lib/group-mappings";
import {
  type AdmissionForm,
  admissionForm,
  admissionPatch,
  admissionPointers,
  admissionSchema,
} from "@/lib/provider-settings";
import { projectsQuery } from "@/lib/queries";
import {
  type ProviderStep,
  type ProviderStepProps,
  useProviderStep,
} from "@/lib/use-provider-step";

const step: ProviderStep<AdmissionForm> = {
  formOf: admissionForm,
  patchOf: admissionPatch,
  schemaOf: admissionSchema,
  pointers: admissionPointers,
};

/** Whose addresses are trusted and which groups are required, while the step is folded. */
export function AdmissionSummary({ provider }: { provider: AuthProvider }) {
  const { domains, required_groups: groups } = provider;
  if (domains.length === 0) {
    return <Trans>Email domains, and what happens on a first sign-in</Trans>;
  }
  const listed = <Codes values={domains} />;
  return groups.length === 0 ? (
    listed
  ) : (
    <Trans>
      {listed} · only {<Codes values={groups} />}
    </Trans>
  );
}

function Codes({ values }: { values: readonly string[] }) {
  return values.map((value, index) => (
    <span key={value}>
      {index > 0 ? ", " : null}
      <Code>{value}</Code>
    </span>
  ));
}

/**
 * Which accounts the provider lets in and what the first sign-in of one
 * does, with what the settings come to said in words under them: each
 * switch is clear alone, and what they do together is what surprises.
 */
export function ProviderAdmission(props: ProviderStepProps) {
  const { provider, draft } = props;
  const { i18n, t } = useLingui();
  const type = providerType(provider);
  const { form, errors, dirty, pending, submit, refusal, formRefusal, conflict } = useProviderStep(
    step,
    props,
  );
  const values = useWatch({ control: form.control }) as AdmissionForm;
  // Google and Yandex ID send no groups, so there is nothing to require;
  // what was required through the API still shows, to be taken away.
  const asksGroups = sendsGroups(type) || provider.required_groups.length > 0;
  const github = type === "github";

  return (
    <form noValidate onSubmit={submit} className="flex min-w-0 flex-col gap-5">
      {conflict ? <FieldsConflictBanner {...conflict} /> : null}
      <Controller
        control={form.control}
        name="domains"
        render={({ field }) => (
          <Field
            label={
              <NeededLabel needed={provider.missing.includes("domains")}>
                <Trans>Email domains</Trans>
              </NeededLabel>
            }
            hint={<Trans>Whose addresses to trust; press Enter after each</Trans>}
            details={
              <div className="flex flex-col gap-1">
                <p>
                  <Trans>
                    <Code>company.com</Code> covers that domain alone, <Code>*.company.com</Code>{" "}
                    every subdomain of it.
                  </Trans>
                </p>
                {github ? (
                  <p>
                    <Trans>
                      GitHub accounts often carry a personal address. The address that counts is a
                      verified one in these domains, if the account has one.
                    </Trans>
                  </p>
                ) : null}
                {type === "google" ? (
                  <p>
                    <Trans>
                      Only Workspace accounts of these domains count. A personal Google account
                      registered on a company address is refused, unless the person was invited.
                    </Trans>
                  </p>
                ) : null}
              </div>
            }
            error={
              // The check of a list that is typed has one message for the whole list.
              (errors.domains as { message?: string } | undefined)?.message ??
              violationWithin(i18n, refusal, "/domains")
            }
          >
            <TagsInput
              ref={field.ref}
              value={field.value}
              words
              placeholder="company.com"
              split={domainsOf}
              check={(domain) => domainProblem(i18n, domain)}
              onChecked={(message) =>
                message ? form.setError("domains", { message }) : form.clearErrors("domains")
              }
              onChange={(next) => {
                form.clearErrors("domains");
                field.onChange(next);
              }}
              onBlur={field.onBlur}
            />
          </Field>
        )}
      />
      {asksGroups ? (
        <Controller
          control={form.control}
          name="required_groups"
          render={({ field }) => (
            <Field
              label={
                github ? (
                  <Trans>Only these organizations or teams</Trans>
                ) : (
                  <Trans>Only these groups</Trans>
                )
              }
              hint={
                sendsGroups(type) ? (
                  <Trans>
                    Optional; being in any one of them is enough, and it is checked at every sign-in
                  </Trans>
                ) : (
                  <Trans>
                    <ProviderTypeName type={type} /> sends no groups, so everybody is refused until
                    you remove these
                  </Trans>
                )
              }
              details={
                !sendsGroups(type) ? undefined : github ? (
                  <Trans>
                    An organization is written <Code>acme</Code>, a team <Code>acme/backend</Code>.
                    An organization that restricts OAuth apps hides its members until one of its
                    owners approves this one.
                  </Trans>
                ) : (
                  <Trans>
                    Written exactly as the provider spells it, case included. If the provider sends
                    no groups, everybody is refused.
                  </Trans>
                )
              }
              error={violationWithin(i18n, refusal, "/required_groups")}
            >
              <TagsInput
                ref={field.ref}
                value={field.value}
                placeholder={github ? t`acme or acme/backend` : "flagnetic-users"}
                split={groupsOf}
                onChange={field.onChange}
                onBlur={field.onBlur}
              />
            </Field>
          )}
        />
      ) : null}
      <Controller
        control={form.control}
        name="auto_provision"
        render={({ field }) => (
          <SwitchField
            label={<Trans>Create members on first sign-in</Trans>}
            hint={
              <Trans>
                Somebody new with an address in these domains becomes a member without an invitation
              </Trans>
            }
            checked={field.value}
            onCheckedChange={field.onChange}
          />
        )}
      />
      <Controller
        control={form.control}
        name="link_by_email"
        render={({ field }) => (
          <SwitchField
            label={<Trans>Link existing members by email</Trans>}
            hint={<Trans>The first sign-in with a member's address signs in as that member</Trans>}
            details={
              <Trans>
                Whoever controls the address at the provider then is that member here. Turn it on
                only for a provider you trust with these domains.
              </Trans>
            }
            checked={field.value}
            onCheckedChange={field.onChange}
          />
        )}
      />
      {choosesVerifiedEmail(type) ? (
        <Controller
          control={form.control}
          name="require_verified_email"
          render={({ field }) => (
            <SwitchField
              label={<Trans>Require a verified email</Trans>}
              hint={
                type === "yandex" ? (
                  <Trans>
                    Yandex ID never says it, so while this is on nobody is recognised by their
                    address
                  </Trans>
                ) : (
                  <Trans>Trust an address only when the provider says it is verified</Trans>
                )
              }
              details={
                type === "yandex" ? (
                  <Trans>
                    Turn it off only if every address in these domains is handed out by your
                    company. Otherwise somebody could enter an address that is not theirs.
                  </Trans>
                ) : (
                  <Trans>
                    Turn it off only for a provider that never says so and checks addresses itself.
                  </Trans>
                )
              }
              checked={field.value}
              onCheckedChange={field.onChange}
            />
          )}
        />
      ) : null}
      <AsSetNow provider={provider} values={values} />
      <FormRefusal refusal={formRefusal} />
      <StepActions draft={draft} dirty={dirty} pending={pending} />
    </form>
  );
}

/** What the settings on the form come to: who gets in, what the first time does, who is refused. */
function AsSetNow({ provider, values }: { provider: AuthProvider; values: AdmissionForm }) {
  const { gets, first, refused } = useOutcome(provider, values);
  return (
    <section
      aria-labelledby="as-set-now"
      aria-live="polite"
      className="flex flex-col gap-2 rounded-md bg-muted p-4 text-sm"
    >
      <h3 id="as-set-now" className="font-medium">
        <Trans>As set now</Trans>
      </h3>
      <KeyValue named>
        <KeyValueItem term={<Trans>Gets in</Trans>}>{gets}</KeyValueItem>
        {first ? <KeyValueItem term={<Trans>The first time</Trans>}>{first}</KeyValueItem> : null}
        {refused ? <KeyValueItem term={<Trans>Refused</Trans>}>{refused}</KeyValueItem> : null}
      </KeyValue>
    </section>
  );
}

type Outcome = { gets: ReactNode; first?: ReactNode; refused?: ReactNode };

function useOutcome(provider: AuthProvider, values: AdmissionForm): Outcome {
  const type = providerType(provider);
  const name = provider.display_name;
  const groups = values.required_groups.items;
  const { link_by_email: link, auto_provision: create } = values;
  const verified = choosesVerifiedEmail(type) ? values.require_verified_email : type !== "saml";
  const mappings = useQuery(groupMappingsQuery(provider.slug));
  const granted = <NewMemberGets mappings={mappings.data?.items ?? []} />;

  // First, since it refuses the accounts already linked too.
  if (groups.length > 0 && !sendsGroups(type)) {
    return {
      gets: <Trans>Nobody: {name} sends no groups, and one is required above.</Trans>,
    };
  }
  if (values.domains.items.length === 0) {
    return { gets: <Trans>Nobody new yet. Add a domain above.</Trans> };
  }
  const inGroups = (
    <Listed
      or
      items={groups.map((group) => (
        <Code key={group}>{group}</Code>
      ))}
    />
  );
  const leaving =
    groups.length > 0 ? (
      <Trans>
        Everybody else, with the reason on the sign-in page. Leaving {inGroups} stops the next
        sign-in, even of a linked account.
      </Trans>
    ) : (
      <Trans>
        Everybody else, with the reason on the sign-in page. An account already linked to a member
        keeps working whatever its address.
      </Trans>
    );
  if (verified && neverVerifiesEmail(provider)) {
    const verification = <Code>{provider.claims?.email_verified ?? "email_verified"}</Code>;
    const claim = <Code>{provider.claims?.email}</Code>;
    return {
      gets: <Trans>Only an account that a member linked themself in Personal settings.</Trans>,
      first:
        type === "yandex" ? (
          <Trans>
            Nobody is recognised by their address, because Yandex does not say that it is confirmed.
          </Trans>
        ) : (
          <Trans>
            Nobody is recognised by their address, because {verification} says nothing about an
            address read from {claim}.
          </Trans>
        ),
      refused: leaving,
    };
  }

  const domains = (
    <Listed
      or
      items={values.domains.items.map((domain) => {
        const parent = <Code>{domain.slice(2)}</Code>;
        return domain.startsWith("*.") ? (
          <Trans key={domain}>any subdomain of {parent}</Trans>
        ) : (
          <Code key={domain}>{domain}</Code>
        );
      })}
    />
  );
  return {
    gets: (
      <>
        {type === "google" ? (
          <Trans>Somebody with a Google Workspace account and an address at {domains}.</Trans>
        ) : verified ? (
          <Trans>
            Somebody with an account at {name} and a verified address at {domains}.
          </Trans>
        ) : (
          <Trans>
            Somebody with an account at {name} and an address at {domains}.
          </Trans>
        )}
        {groups.length > 0 ? (
          <>
            {" "}
            <Trans>They must be in {inGroups}.</Trans>
          </>
        ) : null}
      </>
    ),
    first:
      link && create ? (
        <>
          <Trans>
            If a member already has that address, they are signed in as that member. Otherwise a new
            member is created.
          </Trans>{" "}
          {granted}
        </>
      ) : create ? (
        <>
          <Trans>
            A new member is created. If a member already has that address, they are refused, and
            link the account themself in Personal settings.
          </Trans>{" "}
          {granted}
        </>
      ) : link ? (
        <Trans>
          If a member already has that address, they are signed in as that member. Anybody who is
          not a member or invited is refused.
        </Trans>
      ) : (
        <Trans>
          Only an invited person gets in this way. A member links the account themself in Personal
          settings first.
        </Trans>
      ),
    refused: leaving,
  };
}

/** What a member created by a sign-in may do, from the roles of the Access step as they are saved. */
function NewMemberGets({ mappings }: { mappings: readonly GroupMapping[] }) {
  const { i18n } = useLingui();
  const projects = useQuery(projectsQuery);
  const everybody = mappings.filter((mapping) => mapping.all_members);
  const some = mappings.length > everybody.length;
  if (everybody.length === 0) {
    return some ? (
      <Trans>A new member gets the roles that step 4 gives their groups.</Trans>
    ) : (
      <Trans>A new member sees no project until somebody gives them a role.</Trans>
    );
  }
  const roles = (
    <Listed
      items={everybody.map((mapping) => {
        const role = roleName(i18n, mapping.role ?? "");
        const project = projectLabel(projects.data ?? [], mapping.project ?? "");
        return (
          <Trans key={`${mapping.project}/${mapping.role}`}>
            {role} in {project}
          </Trans>
        );
      })}
    />
  );
  return some ? (
    <Trans>A new member gets {roles}, and the roles that step 4 gives their groups.</Trans>
  ) : (
    <Trans>A new member gets {roles}.</Trans>
  );
}
