import type { AuthProvider } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Controller, useWatch } from "react-hook-form";

import { FieldsConflictBanner } from "@/components/conflict-banner";
import { Moment } from "@/components/moment";
import { Code, ProviderTypeName } from "@/components/provider-facts";
import { IdPCertificates } from "@/components/saml-certificates";
import { ChoiceCards } from "@/components/ui/choice-cards";
import { Field } from "@/components/ui/field";
import { FormActions, FormRefusal } from "@/components/ui/form-page";
import { Input } from "@/components/ui/input";
import { KeyValue, KeyValueItem } from "@/components/ui/key-value";
import { Select, SelectItem } from "@/components/ui/select";
import { SwitchField } from "@/components/ui/switch-field";
import { Textarea } from "@/components/ui/textarea";
import { connected, isPreset, providerType, violationWithin } from "@/lib/auth-providers";
import {
  type ConnectionForm,
  connectionForm,
  connectionPatch,
  connectionPointer,
  connectionSchema,
  pastedMetadata,
} from "@/lib/provider-settings";
import {
  type ProviderStep,
  type ProviderStepProps,
  useProviderStep,
} from "@/lib/use-provider-step";

const step: ProviderStep<ConnectionForm> = {
  formOf: connectionForm,
  patchOf: connectionPatch,
  schemaOf: connectionSchema,
  pointers: Object.values(connectionPointer),
};

/** What is set of the connection, or what it takes, while the step is folded. */
export function ConnectionSummary({ provider }: { provider: AuthProvider }) {
  const type = providerType(provider);
  if (type === "saml") {
    if (!connected(provider)) return <Trans>The metadata of the identity provider</Trans>;
    const url = provider.idp_metadata_url;
    const place = <Code>{url === undefined ? provider.idp_entity_id : hostOf(url)}</Code>;
    return url === undefined ? (
      <Trans>Pasted metadata of {place}</Trans>
    ) : (
      <Trans>Metadata read from {place}</Trans>
    );
  }
  if (connected(provider)) {
    const place = provider.kind === "oidc" ? provider.issuer : hostOf(provider.token_url ?? "");
    const client = <Code>{provider.client_id}</Code>;
    return isPreset(type) || !place ? (
      <Trans>Client {client}, secret stored</Trans>
    ) : (
      <Trans>
        {<Code>{place}</Code>}, client {client}, secret stored
      </Trans>
    );
  }
  return isPreset(type) ? (
    <Trans>The client ID and the client secret</Trans>
  ) : (
    <Trans>Addresses, the client ID and the client secret</Trans>
  );
}

/** The host of an address the server accepted, with its port. */
function hostOf(url: string): string {
  return url.replace(/^https?:\/\//, "").replace(/[/?].*$/, "");
}

/** What the step asks for, in one sentence above its fields. */
export function ConnectionDescription({ provider }: { provider: AuthProvider }) {
  const type = providerType(provider);
  if (isPreset(type)) {
    return (
      <Trans>
        Paste what <ProviderTypeName type={type} /> gave you. Its addresses, scopes and field names
        are built in.
      </Trans>
    );
  }
  switch (type) {
    case "oauth2":
      return (
        <Trans>
          Plain OAuth 2.0 has no discovery, so the three addresses come from the service's
          documentation.
        </Trans>
      );
    case "saml":
      return (
        <Trans>
          This instance reads the identity provider's entity ID, sign-on address and signing
          certificates from its metadata.
        </Trans>
      );
    default:
      return (
        <Trans>Where the identity provider is, and how this instance proves itself to it.</Trans>
      );
  }
}

/**
 * How the instance reaches the identity provider: what the type of provider
 * needs, and what rarely changes folded under it. The client secret and a
 * pasted document are write-only.
 */
export function ProviderConnection(props: ProviderStepProps) {
  const { provider, draft } = props;
  const { i18n, t } = useLingui();
  const type = providerType(provider);
  const { form, errors, dirty, pending, submit, refusal, formRefusal, conflict } = useProviderStep(
    step,
    props,
  );
  const source = useWatch({ control: form.control, name: "metadata_source" });
  const error = (field: keyof typeof connectionPointer) =>
    errors[field]?.message ?? violationWithin(i18n, refusal, connectionPointer[field]);
  const lacks = (field: string) => provider.missing.includes(field);

  /** One line of text, in mono, since all of it is copied from another system. */
  const text = (
    field: Exclude<keyof typeof connectionPointer, "sign_requests" | "name_id_format">,
    label: ReactNode,
    more: { hint?: ReactNode; details?: ReactNode; url?: boolean } = {},
  ) => (
    <Field
      label={<NeededLabel needed={lacks(field)}>{label}</NeededLabel>}
      hint={more.hint}
      details={more.details}
      error={error(field)}
    >
      <Input
        type={more.url ? "url" : "text"}
        placeholder={more.url ? "https://" : undefined}
        autoComplete="off"
        spellCheck={false}
        className="font-mono text-xs"
        {...form.register(field)}
      />
    </Field>
  );
  const loopback = <Trans>Plain http is accepted only on a loopback address.</Trans>;

  const client = (
    <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
      {text("client_id", <Trans>Client ID</Trans>)}
      <Field
        label={
          <NeededLabel needed={lacks("client_secret")}>
            <Trans>Client secret</Trans>
          </NeededLabel>
        }
        hint={
          provider.client_secret_set ? (
            <Trans>Leave it empty to keep the stored one</Trans>
          ) : (
            <Trans>Stored encrypted and never shown again</Trans>
          )
        }
        error={error("client_secret")}
      >
        <Input
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          placeholder={provider.client_secret_set ? t`Stored` : undefined}
          {...form.register("client_secret")}
        />
      </Field>
    </div>
  );

  return (
    <form noValidate onSubmit={submit} className="flex min-w-0 flex-col gap-5">
      {conflict ? <FieldsConflictBanner {...conflict} /> : null}
      {isPreset(type) ? client : null}
      {type === "oidc" ? (
        <>
          {text("issuer", <Trans>Issuer</Trans>, {
            url: true,
            hint: <Trans>The rest is read from the discovery document at this address</Trans>,
            details: (
              <ul className="flex flex-col gap-1">
                <li>
                  <Trans>
                    Okta: <Code>{"https://<company>.okta.com"}</Code>
                  </Trans>
                </li>
                <li>
                  <Trans>
                    Entra ID: <Code>{"https://login.microsoftonline.com/<tenant>/v2.0"}</Code>
                  </Trans>
                </li>
                <li>
                  <Trans>
                    Keycloak: <Code>{"https://<host>/realms/<realm>"}</Code>
                  </Trans>
                </li>
                <li>{loopback}</li>
              </ul>
            ),
          })}
          {client}
          <Rarely
            title={<Trans>Scopes and claim names</Trans>}
            forced={Boolean(
              error("scopes") ??
              error("claim_email") ??
              error("claim_name") ??
              error("claim_groups"),
            )}
          >
            {text("scopes", <Trans>Scopes</Trans>, {
              hint: (
                <Trans>
                  Separated by spaces; some providers send groups only when a scope asks for them
                </Trans>
              ),
            })}
            <div className="grid gap-x-4 gap-y-5 sm:grid-cols-3">
              {text("claim_email", <Trans>Email claim</Trans>)}
              {text("claim_name", <Trans>Name claim</Trans>)}
              {text("claim_groups", <Trans>Groups claim</Trans>)}
            </div>
          </Rarely>
        </>
      ) : null}
      {type === "oauth2" ? (
        <>
          {text("authorization_url", <Trans>Authorization URL</Trans>, {
            url: true,
            hint: (
              <Trans>Where the member's browser goes to sign in; usually ends in /authorize</Trans>
            ),
          })}
          {text("token_url", <Trans>Token URL</Trans>, {
            url: true,
            hint: (
              <Trans>
                Where this instance exchanges the code for a token; usually ends in /token
              </Trans>
            ),
          })}
          {text("userinfo_url", <Trans>User info URL</Trans>, {
            url: true,
            hint: <Trans>Answers who signed in, as JSON; often /user, /me or /userinfo</Trans>,
          })}
          {client}
          {text("scopes", <Trans>Scopes</Trans>, {
            hint: (
              <Trans>
                Separated by spaces; what the service needs to show the account's email and name
              </Trans>
            ),
          })}
          <div role="group" aria-labelledby="person-fields" className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <h3 id="person-fields" className="text-sm font-medium">
                <Trans>Where to find the person in the user info answer</Trans>
              </h3>
              <p className="text-sm text-muted-foreground">
                <Trans>
                  The names of top-level fields of that JSON. A test sign-in in step 5 shows what
                  arrived.
                </Trans>
              </p>
            </div>
            <div className="grid gap-x-4 gap-y-5 sm:grid-cols-3">
              {text("claim_subject", <Trans>Account ID</Trans>, {
                hint: <Trans>Never changes for a person</Trans>,
              })}
              {text("claim_email", <Trans>Email</Trans>)}
              {text("claim_email_verified", <Trans>Email verified</Trans>, {
                hint: <Trans>True or false</Trans>,
              })}
              {text("claim_name", <Trans>Name</Trans>)}
              {text("claim_groups", <Trans>Groups</Trans>, {
                hint: <Trans>A list of names</Trans>,
              })}
            </div>
          </div>
        </>
      ) : null}
      {type === "saml" ? (
        <>
          <Controller
            control={form.control}
            name="metadata_source"
            render={({ field }) => (
              <ChoiceCards
                label={<Trans>Identity provider metadata</Trans>}
                columns={2}
                value={field.value}
                onChange={field.onChange}
                options={[
                  {
                    value: "url",
                    title: t`Fetch from a URL`,
                    description: t`Read again every day, so certificate changes at the identity provider reach this instance`,
                  },
                  {
                    value: "document",
                    title: t`Paste the document`,
                    description: t`Never read again. Paste a new one to change it`,
                  },
                ]}
              />
            )}
          />
          {source === "url" ? (
            <Field
              label={
                <NeededLabel needed={lacks("idp_metadata")}>
                  <Trans>Metadata URL</Trans>
                </NeededLabel>
              }
              hint={
                <Trans>
                  Entra ID calls it App Federation Metadata Url, Okta calls it Metadata URL
                </Trans>
              }
              details={loopback}
              error={error("idp_metadata_url")}
            >
              <Input
                type="url"
                placeholder="https://"
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-xs"
                {...form.register("idp_metadata_url")}
              />
            </Field>
          ) : (
            <Field
              label={
                <NeededLabel needed={lacks("idp_metadata")}>
                  <Trans>Metadata</Trans>
                </NeededLabel>
              }
              hint={
                pastedMetadata(provider) ? (
                  <Trans>
                    The pasted metadata is stored and not shown again; leave it empty to keep it
                  </Trans>
                ) : (
                  <Trans>The identity provider's metadata document, at most 1 MiB</Trans>
                )
              }
              error={error("idp_metadata_xml")}
            >
              <Textarea
                rows={6}
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-xs"
                {...form.register("idp_metadata_xml")}
              />
            </Field>
          )}
          <ReadMetadata provider={provider} />
          <Rarely
            title={<Trans>Name identifier, attributes and signing</Trans>}
            forced={Boolean(
              error("name_id_format") ??
              error("claim_email") ??
              error("claim_name") ??
              error("claim_groups"),
            )}
          >
            <Controller
              control={form.control}
              name="name_id_format"
              render={({ field }) => (
                <Field
                  label={<Trans>Name identifier format</Trans>}
                  hint={<Trans>The format this instance asks for</Trans>}
                  details={
                    <Trans>
                      The name identifier links the person to their member; with the email address
                      format it is also their email.
                    </Trans>
                  }
                  error={error("name_id_format")}
                >
                  <Select
                    ref={field.ref}
                    value={field.value}
                    onValueChange={field.onChange}
                    onBlur={field.onBlur}
                  >
                    <SelectItem value="unspecified">{t`Unspecified: the identity provider chooses`}</SelectItem>
                    <SelectItem value="emailAddress">{t`Email address`}</SelectItem>
                    <SelectItem value="persistent">{t`Persistent: the same at every sign-in`}</SelectItem>
                    <SelectItem value="transient">
                      {t`Transient: new at every sign-in, so nothing stays linked`}
                    </SelectItem>
                  </Select>
                </Field>
              )}
            />
            <div className="grid gap-x-4 gap-y-5 sm:grid-cols-3">
              {text("claim_email", <Trans>Email attribute</Trans>)}
              {text("claim_name", <Trans>Name attribute</Trans>)}
              {text("claim_groups", <Trans>Groups attribute</Trans>)}
            </div>
            <Controller
              control={form.control}
              name="sign_requests"
              render={({ field }) => (
                <SwitchField
                  label={<Trans>Sign authentication requests</Trans>}
                  hint={
                    <Trans>
                      For an identity provider that checks them against the certificate in the SP
                      metadata
                    </Trans>
                  }
                  checked={field.value}
                  onCheckedChange={field.onChange}
                />
              )}
            />
          </Rarely>
        </>
      ) : null}
      <FormRefusal refusal={formRefusal} />
      <StepActions draft={draft} dirty={dirty} pending={pending} />
    </form>
  );
}

/** What the identity provider's metadata said when the instance last read it. */
function ReadMetadata({ provider }: { provider: AuthProvider }) {
  if (provider.idp_entity_id === undefined) return null;
  return (
    <KeyValue>
      <KeyValueItem term={<Trans>Entity ID</Trans>}>
        <Code>{provider.idp_entity_id}</Code>
      </KeyValueItem>
      <KeyValueItem term={<Trans>Sign-on URL</Trans>}>
        <Code>{provider.idp_sso_url}</Code>
      </KeyValueItem>
      <KeyValueItem term={<Trans>Signing certificates</Trans>}>
        <IdPCertificates certificates={provider.idp_certificates ?? []} />
      </KeyValueItem>
      {provider.idp_metadata_refreshed_at ? (
        <KeyValueItem term={<Trans>Last read</Trans>}>
          <Moment value={provider.idp_metadata_refreshed_at} />
        </KeyValueItem>
      ) : null}
    </KeyValue>
  );
}

/** A field's label, saying while the field is empty that the provider cannot be enabled without it. */
export function NeededLabel({ needed, children }: { needed: boolean; children: ReactNode }) {
  return needed ? (
    <span className="flex flex-wrap items-baseline gap-x-2">
      <span>{children}</span>
      <span className="text-xs font-normal text-state-risk">
        <Trans>needed to enable</Trans>
      </span>
    </span>
  ) : (
    children
  );
}

/** Settings whose defaults suit most providers, folded until opened or until one is refused. */
function Rarely({
  title,
  forced,
  children,
}: {
  title: ReactNode;
  /** Whether a field inside has an error, which must not be hidden. */
  forced: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // Stays unfolded once the error is gone, or correcting the field would
  // fold it away under the member's hands.
  if (forced && !open) setOpen(true);
  return (
    <details
      open={open}
      onToggle={(event) => {
        const { currentTarget: details } = event;
        if (forced) details.open = true;
        setOpen(details.open);
      }}
      className="group rounded-md border"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
        />
        <span>
          <span className="font-medium">{title}</span>{" "}
          <span className="text-muted-foreground">
            <Trans>The defaults suit most providers</Trans>
          </span>
        </span>
      </summary>
      <div className="flex flex-col gap-5 px-4 pt-1 pb-4">{children}</div>
    </details>
  );
}

/**
 * A step's Save. While the provider is being set up it goes on to the next
 * step, also with nothing new to save; afterwards it waits for an edit.
 */
export function StepActions({
  draft,
  dirty,
  pending,
}: {
  draft: boolean;
  dirty: boolean;
  pending: boolean;
}) {
  return (
    <FormActions
      submitLabel={
        pending ? (
          <Trans>Saving…</Trans>
        ) : draft ? (
          <Trans>Save and continue</Trans>
        ) : (
          <Trans>Save</Trans>
        )
      }
      pending={pending || (!draft && !dirty)}
    />
  );
}
