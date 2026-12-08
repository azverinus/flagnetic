import type { AuthProvider } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { DownloadIcon, ExternalLinkIcon } from "lucide-react";
import type { ReactNode } from "react";

import { CopyList, CopyRow } from "@/components/copy-list";
import { Code, ProviderTypeName } from "@/components/provider-facts";
import { Button } from "@/components/ui/button";
import { isPreset, providerType } from "@/lib/auth-providers";
import { instanceAddress, spMetadataPath } from "@/lib/provider-settings";

/* The product's name as it is typed into another service's form. */
const instanceName = "Flagnetic";

/** What the registration step is called: where the instance is registered. */
export function RegistrationTitle({ provider }: { provider: AuthProvider }) {
  const type = providerType(provider);
  return isPreset(type) ? (
    <Trans>
      Register this instance at <ProviderTypeName type={type} />
    </Trans>
  ) : (
    <Trans>Register this instance at the identity provider</Trans>
  );
}

/** What the step gives, while it is folded. */
export function RegistrationSummary({ provider }: { provider: AuthProvider }) {
  const path = <Code>{`/sso/${provider.slug}/callback`}</Code>;
  return provider.kind === "saml" ? (
    <Trans>ACS URL and entity ID</Trans>
  ) : (
    <Trans>Redirect URI {path}</Trans>
  );
}

/** What registering is for, in one sentence above what to do. */
export function RegistrationDescription({ provider }: { provider: AuthProvider }) {
  switch (providerType(provider)) {
    case "github":
      return (
        <Trans>
          Create an OAuth app at GitHub. It tells GitHub that this instance may ask who somebody is.
        </Trans>
      );
    case "google":
      return (
        <Trans>
          Create an OAuth client in the Google Cloud console, in a project of your Workspace
          organization.
        </Trans>
      );
    case "yandex":
      return (
        <Trans>
          Create an app at Yandex OAuth, under an account of your company rather than a personal
          one.
        </Trans>
      );
    case "oidc":
      return (
        <Trans>
          Create a client (often called an application) for this instance at your identity provider.
          Its administrator can do it if you cannot.
        </Trans>
      );
    case "oauth2":
      return (
        <Trans>
          Register this instance as an OAuth application at the service members will sign in with.
        </Trans>
      );
    case "saml":
      return <Trans>Create a SAML application for this instance at your identity provider.</Trans>;
  }
}

/**
 * What to do at the identity provider before the instance can ask it
 * anything, one thing after another, with the values its form asks for. The
 * names in bold are those of the other side's forms.
 */
export function ProviderRegistration({ provider }: { provider: AuthProvider }) {
  if ((provider.kind === "saml" ? provider.acs_url : provider.redirect_uri) === undefined) {
    return (
      <p className="text-sm">
        <Trans>
          The addresses to register are built from the instance's public address
          (FLAGNETIC_BASE_URL), which is not set. Set it, and they show here.
        </Trans>
      </p>
    );
  }
  switch (providerType(provider)) {
    case "github":
      return <GitHubRegistration provider={provider} />;
    case "google":
      return <GoogleRegistration provider={provider} />;
    case "yandex":
      return <YandexRegistration provider={provider} />;
    case "oidc":
      return <OidcRegistration provider={provider} />;
    case "oauth2":
      return <OAuth2Registration provider={provider} />;
    case "saml":
      return <SamlRegistration provider={provider} />;
  }
}

function GitHubRegistration({ provider }: { provider: AuthProvider }) {
  const { t } = useLingui();
  const address = instanceAddress(provider);
  return (
    <Todo>
      <TodoItem>
        <p>
          <Trans>
            Open GitHub's form. To have an organization own the app, open the same form in that
            organization's developer settings.
          </Trans>
        </p>
        <ExternalButton href="https://github.com/settings/applications/new">
          <Trans>New OAuth app at GitHub</Trans>
        </ExternalButton>
      </TodoItem>
      <TodoItem>
        <p>
          <Trans>
            Enter these values and press <b>Register application</b>.
          </Trans>
        </p>
        <CopyList>
          <CopyRow label={t`Application name`} value={instanceName} />
          {address === undefined ? null : <CopyRow label={t`Homepage URL`} value={address} />}
          <CopyRow label={t`Authorization callback URL`} value={provider.redirect_uri ?? ""} />
        </CopyList>
      </TodoItem>
      <TodoItem>
        <p>
          <Trans>
            On the app's page, press <b>Generate a new client secret</b>. Keep the page open: the
            client ID and the secret go into step 2.
          </Trans>
        </p>
      </TodoItem>
    </Todo>
  );
}

function GoogleRegistration({ provider }: { provider: AuthProvider }) {
  const { t } = useLingui();
  return (
    <Todo>
      <TodoItem>
        <p>
          <Trans>
            Open the list of clients, press <b>Create client</b> and choose the application type{" "}
            <b>Web application</b>.
          </Trans>
        </p>
        <ExternalButton href="https://console.cloud.google.com/auth/clients">
          <Trans>Clients in Google Cloud</Trans>
        </ExternalButton>
        <Note>
          <Trans>
            If Google asks you to set up the Google Auth platform first, choose the audience{" "}
            <b>Internal</b>, so only accounts of your organization can sign in.
          </Trans>
        </Note>
      </TodoItem>
      <TodoItem>
        <p>
          <Trans>Enter these values.</Trans>
        </p>
        <CopyList>
          <CopyRow label={t`Name`} value={instanceName} />
          <CopyRow label={t`Authorized redirect URIs`} value={provider.redirect_uri ?? ""} />
        </CopyList>
      </TodoItem>
      <TodoItem>
        <p>
          <Trans>
            Press <b>Create</b>. Google shows the client ID and the client secret for step 2. Copy
            the secret at once: it is shown in full only this time.
          </Trans>
        </p>
      </TodoItem>
    </Todo>
  );
}

function YandexRegistration({ provider }: { provider: AuthProvider }) {
  const { t } = useLingui();
  return (
    <Todo>
      <TodoItem>
        <p>
          <Trans>
            Open the form for an app that signs users in. An app of the other type, for access to an
            API, cannot do it.
          </Trans>
        </p>
        <ExternalButton href="https://oauth.yandex.ru/client/new/id/">
          <Trans>New app at Yandex OAuth</Trans>
        </ExternalButton>
      </TodoItem>
      <TodoItem>
        <p>
          <Trans>
            Choose the platform <b>Web services</b> (Веб-сервисы) and enter these values.
          </Trans>
        </p>
        <CopyList>
          <CopyRow label={t`Your service's name`} value={instanceName} />
          <CopyRow label={t`Redirect URI`} value={provider.redirect_uri ?? ""} />
        </CopyList>
      </TodoItem>
      <TodoItem>
        <p>
          <Trans>
            Under data access, allow <b>Login, first name, last name, and gender</b> (Логин, имя и
            фамилия, пол) and <b>Email address</b> (Адрес электронной почты). Nothing else is
            needed.
          </Trans>
        </p>
      </TodoItem>
      <TodoItem>
        <p>
          <Trans>
            Finish, and open the app's page: the client ID and the client secret there go into step
            2.
          </Trans>
        </p>
      </TodoItem>
    </Todo>
  );
}

function OidcRegistration({ provider }: { provider: AuthProvider }) {
  const { t } = useLingui();
  return (
    <>
      <Todo>
        <TodoItem>
          <p>
            <Trans>
              Create a client of the type <b>web application</b> that uses the{" "}
              <b>authorization code</b> flow.
            </Trans>
          </p>
        </TodoItem>
        <TodoItem>
          <p>
            <Trans>Allow this redirect address, also called a callback or reply URL.</Trans>
          </p>
          <CopyList>
            <CopyRow label={t`Redirect URI`} value={provider.redirect_uri ?? ""} />
          </CopyList>
        </TodoItem>
        <TodoItem>
          <p>
            <Trans>Copy the client ID, the client secret and the issuer URL into step 2.</Trans>
          </p>
        </TodoItem>
      </Todo>
      <Note>
        <Trans>
          Click by click for Okta, Entra ID, Keycloak and Dex:{" "}
          <a
            href="https://azverinus.github.io/flagnetic/sso/"
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            Single sign-on guide
          </a>
        </Trans>
      </Note>
    </>
  );
}

function OAuth2Registration({ provider }: { provider: AuthProvider }) {
  const { t } = useLingui();
  return (
    <>
      <Todo>
        <TodoItem>
          <p>
            <Trans>
              Find where the service registers OAuth applications, usually under developer or
              integration settings.
            </Trans>
          </p>
        </TodoItem>
        <TodoItem>
          <p>
            <Trans>Enter this redirect address, also called a callback URL.</Trans>
          </p>
          <CopyList>
            <CopyRow label={t`Redirect URI`} value={provider.redirect_uri ?? ""} />
          </CopyList>
        </TodoItem>
        <TodoItem>
          <p>
            <Trans>
              Copy the client ID and the client secret into step 2. Keep the service's OAuth
              documentation open: step 2 asks for three addresses from it.
            </Trans>
          </p>
        </TodoItem>
      </Todo>
      <Note>
        <Trans>
          If the service documents an issuer or an address ending in{" "}
          <Code>/.well-known/openid-configuration</Code>, it speaks OpenID Connect: delete this
          draft and choose that instead. It needs less to set up.
        </Trans>
      </Note>
    </>
  );
}

function SamlRegistration({ provider }: { provider: AuthProvider }) {
  const { t } = useLingui();
  return (
    <Todo>
      <TodoItem>
        <p>
          <Trans>
            Create a SAML 2.0 application. In Entra ID it is an enterprise application, in Okta an
            app integration.
          </Trans>
        </p>
      </TodoItem>
      <TodoItem>
        <p>
          <Trans>
            Import the SP metadata there, or enter the ACS URL and the entity ID by hand.
          </Trans>
        </p>
        <CopyList>
          <CopyRow label={t`ACS URL (reply URL)`} value={provider.acs_url ?? ""} />
          <CopyRow label={t`Entity ID (audience)`} value={provider.entity_id ?? ""} />
          <CopyRow label={t`SP metadata URL`} value={provider.metadata_url ?? ""} />
        </CopyList>
        {provider.enabled ? (
          <Button variant="outline" className="self-start" asChild>
            <a href={spMetadataPath(provider.slug)} download={`${provider.slug}-sp-metadata.xml`}>
              <DownloadIcon aria-hidden />
              <Trans>Download SP metadata</Trans>
            </a>
          </Button>
        ) : (
          <Note>
            <Trans>
              The instance serves the SP metadata only while the provider is enabled. Until then,
              enter the ACS URL and the entity ID by hand.
            </Trans>
          </Note>
        )}
      </TodoItem>
      <TodoItem>
        <p>
          <Trans>Copy the address of the identity provider's own metadata into step 2.</Trans>
        </p>
      </TodoItem>
    </Todo>
  );
}

/** Things to do one after another, lettered, since the steps around them are numbered. */
function Todo({ children }: { children: ReactNode }) {
  return (
    <ol className="flex list-[lower-alpha] flex-col gap-5 pl-5 text-sm marker:text-muted-foreground">
      {children}
    </ol>
  );
}

function TodoItem({ children }: { children: ReactNode }) {
  return (
    <li className="pl-1 [&_b]:font-medium">
      <div className="flex min-w-0 flex-col gap-3">{children}</div>
    </li>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted-foreground [&_b]:font-medium">{children}</p>;
}

function ExternalButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Button variant="outline" className="self-start" asChild>
      <a href={href} target="_blank" rel="noreferrer">
        {children}
        <ExternalLinkIcon aria-hidden />
      </a>
    </Button>
  );
}
