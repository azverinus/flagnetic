import type { AuthProvider, AuthProviderEndpointTest, AuthProviderTest } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { CircleAlertIcon, CircleCheckIcon } from "lucide-react";
import type { ReactNode } from "react";

import { DisabledAction } from "@/components/can";
import { Code } from "@/components/provider-facts";
import { IdPCertificates } from "@/components/saml-certificates";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { KeyValue, KeyValueItem } from "@/components/ui/key-value";
import { neededFields, providerType, stepOfField } from "@/lib/auth-providers";
import { ApiError } from "@/lib/errors";
import { problemMessage } from "@/lib/problem-messages";

/** The test of a provider's connection, run from the page and reset when the provider is saved. */
export type ConnectionTest = {
  isPending: boolean;
  data: AuthProviderTest | undefined;
  error: unknown;
  mutate: () => void;
};

/** Whether the instance knows every address it would ask; a client is not needed for that. */
export function testable(provider: AuthProvider): boolean {
  return neededFields(providerType(provider))
    .filter((field) => stepOfField(field) === 2 && !field.startsWith("client_"))
    .every((field) => !provider.missing.includes(field));
}

/**
 * Asks the identity provider whatever it answers without anybody signing
 * in, and shows the answer or why there was none.
 */
export function TestConnection({
  provider,
  test,
}: {
  provider: AuthProvider;
  test: ConnectionTest;
}) {
  const { t } = useLingui();
  const type = providerType(provider);
  const asked = test.data !== undefined || test.error !== null;
  const button = (
    <Button variant="outline" disabled={test.isPending} onClick={() => test.mutate()}>
      {test.isPending ? (
        <Trans>Testing…</Trans>
      ) : asked ? (
        <Trans>Test again</Trans>
      ) : (
        <Trans>Test connection</Trans>
      )}
    </Button>
  );
  return (
    <>
      <ActionRow
        title={<Trans>Test connection</Trans>}
        action={
          testable(provider) ? (
            button
          ) : (
            <DisabledAction reason={t`Fill in the addresses in step 2 first.`}>
              {button}
            </DisabledAction>
          )
        }
      >
        {type === "saml" ? (
          <Trans>Reads the identity provider's metadata. Nobody has to sign in.</Trans>
        ) : provider.kind === "oidc" ? (
          <Trans>Reads the identity provider's discovery document. Nobody has to sign in.</Trans>
        ) : (
          <Trans>Checks that the provider's three addresses answer. Nobody has to sign in.</Trans>
        )}
      </ActionRow>
      <TestResult test={test} provider={provider} />
    </>
  );
}

/** One thing to do: what it is, what it does, and its button at the end. */
export function ActionRow({
  title,
  children,
  action,
}: {
  title: ReactNode;
  children: ReactNode;
  action: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 text-sm">
      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-0.5">
        <h3 className="font-medium">{title}</h3>
        <div className="text-muted-foreground">{children}</div>
      </div>
      <div className="shrink-0">{action}</div>
    </div>
  );
}

function TestResult({ provider, test }: { provider: AuthProvider; test: ConnectionTest }) {
  const { i18n } = useLingui();
  const name = provider.display_name;
  if (test.isPending) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        <Trans>Asking the identity provider…</Trans>
      </p>
    );
  }
  if (test.error instanceof ApiError) {
    const reports = endpointReports(test.error.problem);
    return (
      <Banner
        tone="error"
        role="alert"
        title={
          reports ? (
            <Trans>Not every address of {name} answered</Trans>
          ) : (
            <Trans>The connection does not work</Trans>
          )
        }
      >
        {reports ? <Endpoints reports={reports} /> : <p>{problemMessage(i18n, test.error)}</p>}
      </Banner>
    );
  }
  if (!test.data) return null;
  const result = test.data;
  const reports = endpointReports(result);
  const methods = result.code_challenge_methods_supported;
  return (
    <div role="status" className="flex min-w-0 flex-col gap-4 rounded-md border p-4 text-sm">
      <p className="flex items-center gap-2 font-medium">
        <CircleCheckIcon aria-hidden className="size-4 shrink-0 text-primary-ink" />
        <Trans>{name} answered</Trans>
      </p>
      {reports ? (
        <Endpoints reports={reports} />
      ) : result.idp_entity_id !== undefined ? (
        <KeyValue>
          <CodeRow term={<Trans>Entity ID</Trans>} value={result.idp_entity_id} />
          <CodeRow term={<Trans>Sign-on URL</Trans>} value={result.idp_sso_url} />
          <KeyValueItem term={<Trans>Signing certificates</Trans>}>
            <IdPCertificates certificates={result.idp_certificates ?? []} />
          </KeyValueItem>
        </KeyValue>
      ) : (
        <KeyValue>
          <CodeRow term={<Trans>Issuer</Trans>} value={result.issuer} />
          <CodeRow
            term={<Trans>Authorization endpoint</Trans>}
            value={result.authorization_endpoint}
          />
          <CodeRow term={<Trans>Token endpoint</Trans>} value={result.token_endpoint} />
          <CodeRow term={<Trans>Keys</Trans>} value={result.jwks_uri} />
          <CodeRow term={<Trans>User info endpoint</Trans>} value={result.userinfo_endpoint} />
          <CodeRow
            term={<Trans>Scopes it lists</Trans>}
            value={result.scopes_supported?.join(" ")}
          />
          <CodeRow term={<Trans>PKCE methods</Trans>} value={methods?.join(" ")} />
        </KeyValue>
      )}
      {/* Sign-in needs PKCE with S256, so a provider that lists its methods
          without it is flagged here, before a member meets the failure. */}
      {methods !== undefined && !methods.includes("S256") ? (
        <Banner tone="warning" title={<Trans>Sign-ins through this provider will fail</Trans>}>
          <p>
            <Trans>It does not list the S256 PKCE method, which sign-in needs.</Trans>
          </p>
        </Banner>
      ) : null}
    </div>
  );
}

const endpoints = ["authorization_url", "token_url", "userinfo_url"] as const;

type EndpointReports = Record<(typeof endpoints)[number], AuthProviderEndpointTest>;

/**
 * What each address of an OAuth2 provider answered. A refusal carries the
 * same reports as a success, so an admin sees which address is wrong.
 */
function endpointReports(answer: object): EndpointReports | undefined {
  const reports = answer as Partial<EndpointReports>;
  return endpoints.every((endpoint) => typeof reports[endpoint]?.reachable === "boolean")
    ? (reports as EndpointReports)
    : undefined;
}

function Endpoints({ reports }: { reports: EndpointReports }) {
  const terms = {
    authorization_url: <Trans>Authorization URL</Trans>,
    token_url: <Trans>Token URL</Trans>,
    userinfo_url: <Trans>User info URL</Trans>,
  };
  return (
    <KeyValue named>
      {endpoints.map((endpoint) => {
        const { reachable, status, failure } = reports[endpoint];
        return (
          <KeyValueItem key={endpoint} term={terms[endpoint]}>
            <span className="flex items-start gap-2 text-foreground">
              {reachable ? (
                <CircleCheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-primary-ink" />
              ) : (
                <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
              )}
              <span className="min-w-0 wrap-anywhere">
                {reachable ? <Trans>Answers</Trans> : <Trans>Does not answer</Trans>}
                {status === undefined ? null : (
                  <span className="text-muted-foreground"> · {`HTTP ${status}`}</span>
                )}
                {failure === undefined ? null : (
                  <span className="text-muted-foreground"> · {failure}</span>
                )}
              </span>
            </span>
          </KeyValueItem>
        );
      })}
    </KeyValue>
  );
}

/** A value the provider answered, left out where it gave none. */
function CodeRow({ term, value }: { term: ReactNode; value: string | undefined }) {
  if (value === undefined || value === "") return null;
  return (
    <KeyValueItem term={term}>
      <Code>{value}</Code>
    </KeyValueItem>
  );
}
