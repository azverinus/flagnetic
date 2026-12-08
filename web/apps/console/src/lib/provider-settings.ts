import type {
  AuthProvider,
  AuthProviderClaimsPatch,
  AuthProviderPatchWritable,
  SamlNameIdFormat,
} from "@flagnetic/api";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { z } from "zod";

import {
  choosesVerifiedEmail,
  domainProblem,
  domainsOf,
  groupsOf,
  isPreset,
  type ProviderType,
  providerType,
  sameList,
  stepOfField,
  urlProblem,
  wordsOf,
} from "./auth-providers";

/** Where a SAML identity provider's metadata comes from: fetched from a URL, or pasted. */
export type MetadataSource = "url" | "document";

/**
 * How the instance reaches the identity provider and reads its answers, as
 * the Connection step holds it. Every type of provider shows and sends the
 * fields it has, and the rest stay as they are.
 */
export type ConnectionForm = {
  issuer: string;
  authorization_url: string;
  token_url: string;
  userinfo_url: string;
  client_id: string;
  /** Write-only: empty keeps the stored secret. */
  client_secret: string;
  scopes: string;
  claim_subject: string;
  claim_email: string;
  claim_email_verified: string;
  claim_name: string;
  claim_groups: string;
  metadata_source: MetadataSource;
  idp_metadata_url: string;
  /** Write-only: the server never answers a pasted document, so it starts empty. */
  idp_metadata_xml: string;
  sign_requests: boolean;
  name_id_format: SamlNameIdFormat;
};

export type ConnectionField = keyof ConnectionForm;

/** The address fields of an OAuth2 provider, which has no discovery to read them from. */
const endpointFields = ["authorization_url", "token_url", "userinfo_url"] as const;

const claimKeys = {
  claim_subject: "subject",
  claim_email: "email",
  claim_email_verified: "email_verified",
  claim_name: "name",
  claim_groups: "groups",
} as const satisfies Partial<Record<ConnectionField, keyof AuthProviderClaimsPatch>>;

type ClaimField = keyof typeof claimKeys;

/** The claims a type lets the admin name; a preset's are the server's. */
function claimFields(type: ProviderType): ClaimField[] {
  if (isPreset(type)) return [];
  return type === "oauth2"
    ? ["claim_subject", "claim_email", "claim_email_verified", "claim_name", "claim_groups"]
    : ["claim_email", "claim_name", "claim_groups"];
}

/** The JSON Pointer of each field of the Connection step in the request body. */
export const connectionPointer: Record<Exclude<ConnectionField, "metadata_source">, string> = {
  issuer: "/issuer",
  authorization_url: "/authorization_url",
  token_url: "/token_url",
  userinfo_url: "/userinfo_url",
  client_id: "/client_id",
  client_secret: "/client_secret",
  scopes: "/scopes",
  claim_subject: "/claims/subject",
  claim_email: "/claims/email",
  claim_email_verified: "/claims/email_verified",
  claim_name: "/claims/name",
  claim_groups: "/claims/groups",
  idp_metadata_url: "/idp_metadata_url",
  idp_metadata_xml: "/idp_metadata_xml",
  sign_requests: "/sign_requests",
  name_id_format: "/name_id_format",
};

/**
 * Whether a stored provider's metadata was pasted: the server answers the
 * URL it fetches from and never the document, so a provider that knows its
 * identity provider without a URL holds a document.
 */
export function pastedMetadata(provider: AuthProvider): boolean {
  return provider.idp_metadata_url === undefined && provider.idp_entity_id !== undefined;
}

/** The Connection step of a provider, never carrying its secret or a pasted document. */
export function connectionForm(provider: AuthProvider): ConnectionForm {
  return {
    issuer: provider.issuer ?? "",
    authorization_url: provider.authorization_url ?? "",
    token_url: provider.token_url ?? "",
    userinfo_url: provider.userinfo_url ?? "",
    client_id: provider.client_id ?? "",
    client_secret: "",
    scopes: provider.scopes?.join(" ") ?? "",
    claim_subject: provider.claims?.subject ?? "",
    claim_email: provider.claims?.email ?? "",
    claim_email_verified: provider.claims?.email_verified ?? "",
    claim_name: provider.claims?.name ?? "",
    claim_groups: provider.claims?.groups ?? "",
    metadata_source: pastedMetadata(provider) ? "document" : "url",
    idp_metadata_url: provider.idp_metadata_url ?? "",
    idp_metadata_xml: "",
    sign_requests: provider.sign_requests ?? true,
    name_id_format: provider.name_id_format ?? "unspecified",
  };
}

/**
 * The request that changes the provider into what the Connection step
 * describes: only the properties that differ, so a save never overwrites
 * what someone else set, a secret only when one was typed, and an address
 * only when there is one, since a stored one cannot be emptied. Metadata is
 * named only when its source changes or a new one is given, since naming it
 * makes the server read it again.
 */
export function connectionPatch(
  provider: AuthProvider,
  values: ConnectionForm,
): AuthProviderPatchWritable {
  const type = providerType(provider);
  const patch: AuthProviderPatchWritable = {};
  const text = (field: "issuer" | "client_id" | "idp_metadata_url" | EndpointField) => {
    const value = values[field].trim();
    if (value !== "" && value !== provider[field]) patch[field] = value;
  };
  if (type === "saml") {
    if (values.metadata_source === "url") {
      text("idp_metadata_url");
    } else if (values.idp_metadata_xml.trim() !== "") {
      patch.idp_metadata_xml = values.idp_metadata_xml.trim();
    }
    if (values.sign_requests !== provider.sign_requests) patch.sign_requests = values.sign_requests;
    if (values.name_id_format !== provider.name_id_format) {
      patch.name_id_format = values.name_id_format;
    }
  } else {
    if (type === "oidc") text("issuer");
    if (type === "oauth2") for (const field of endpointFields) text(field);
    text("client_id");
    if (values.client_secret !== "") patch.client_secret = values.client_secret;
    if (!isPreset(type)) {
      const scopes = wordsOf(values.scopes);
      if (!sameList(scopes, provider.scopes ?? [])) patch.scopes = scopes;
    }
  }
  const claims: AuthProviderClaimsPatch = {};
  for (const field of claimFields(type)) {
    const claim = values[field].trim();
    if (claim !== (provider.claims?.[claimKeys[field]] ?? "")) claims[claimKeys[field]] = claim;
  }
  if (Object.keys(claims).length > 0) patch.claims = claims;
  return patch;
}

type EndpointField = (typeof endpointFields)[number];

/** What is asked for where a field that the provider needs is empty. */
function required(i18n: I18n, field: ConnectionField): string {
  switch (field) {
    case "issuer":
      return i18n._(msg`Enter the issuer's URL.`);
    case "authorization_url":
      return i18n._(msg`Enter the authorization URL.`);
    case "token_url":
      return i18n._(msg`Enter the token URL.`);
    case "userinfo_url":
      return i18n._(msg`Enter the user info URL.`);
    case "client_id":
      return i18n._(msg`Enter the client ID.`);
    case "client_secret":
      return i18n._(msg`Enter the client secret.`);
    case "idp_metadata_xml":
      return i18n._(msg`Paste the identity provider's metadata.`);
    default:
      return i18n._(msg`Enter the URL of the identity provider's metadata.`);
  }
}

/**
 * The Connection step's checks before it asks the server. A draft may be
 * saved with something still missing, so an empty field is refused only
 * where a stored value would be emptied, or where there is nothing to save.
 */
export function connectionSchema(i18n: I18n, stored: AuthProvider) {
  const type = providerType(stored);
  return z.custom<ConnectionForm>().superRefine((values, context) => {
    const issue = (field: ConnectionField, message: string) =>
      context.addIssue({ code: "custom", path: [field], message });
    const unchanged = Object.keys(connectionPatch(stored, values)).length === 0;

    if (type === "saml") {
      if (values.metadata_source === "url") {
        const url = values.idp_metadata_url.trim();
        const problem = urlProblem(i18n, url);
        if (problem) issue("idp_metadata_url", problem);
        // Choosing the URL in place of a pasted document needs the URL.
        else if (url === "" && (stored.idp_entity_id !== undefined || unchanged)) {
          issue("idp_metadata_url", required(i18n, "idp_metadata_url"));
        }
      } else if (
        values.idp_metadata_xml.trim() === "" &&
        !pastedMetadata(stored) &&
        (stored.idp_entity_id !== undefined || unchanged)
      ) {
        issue("idp_metadata_xml", required(i18n, "idp_metadata_xml"));
      }
    } else {
      const addresses =
        type === "oidc" ? (["issuer"] as const) : type === "oauth2" ? endpointFields : [];
      for (const field of [...addresses, "client_id"] as const) {
        const value = values[field].trim();
        const problem = field === "client_id" ? undefined : urlProblem(i18n, value);
        if (problem) issue(field, problem);
        else if (value === "" && (stored[field] !== undefined || unchanged)) {
          issue(field, required(i18n, field));
        }
      }
      if (values.client_secret.trim() === "") {
        if (!stored.client_secret_set) {
          if (unchanged || values.client_secret !== "") {
            issue("client_secret", required(i18n, "client_secret"));
          }
        } else if (values.client_secret !== "") {
          issue("client_secret", required(i18n, "client_secret"));
        } else if (secretMustFollow(stored, values)) {
          issue("client_secret", secretAgain(i18n, type));
        }
      }
    }
    for (const field of claimFields(type)) {
      if (values[field].trim() !== "") continue;
      issue(
        field,
        type === "saml"
          ? i18n._(msg`Enter an attribute name.`)
          : type === "oauth2"
            ? i18n._(msg`Enter a field name.`)
            : i18n._(msg`Enter a claim name.`),
      );
    }
  });
}

/**
 * Whether the stored secret would go to another place or be used for
 * another client. It was given for one of each, so it has to be typed again.
 */
function secretMustFollow(stored: AuthProvider, values: ConnectionForm): boolean {
  const type = providerType(stored);
  const moved = (field: "issuer" | "token_url" | "client_id") =>
    values[field].trim() !== (stored[field] ?? "");
  return (
    moved("client_id") ||
    (type === "oidc" && moved("issuer")) ||
    (type === "oauth2" && moved("token_url"))
  );
}

function secretAgain(i18n: I18n, type: ProviderType): string {
  if (type === "oidc") {
    return i18n._(
      msg`Enter the client secret again: it is stored for the current issuer and client ID only.`,
    );
  }
  return type === "oauth2"
    ? i18n._(
        msg`Enter the client secret again: it is stored for the current token URL and client ID only.`,
      )
    : i18n._(msg`Enter the client secret again: it is stored for the current client ID only.`);
}

/** A list being typed: what is in it, and the word not added to it yet. */
export type TypedList = { items: string[]; typing: string };

/** Who may sign in through the provider and what a first sign-in does, as its step holds it. */
export type AdmissionForm = {
  domains: TypedList;
  required_groups: TypedList;
  auto_provision: boolean;
  link_by_email: boolean;
  require_verified_email: boolean;
};

/** The JSON Pointers of the step's fields in the request body. */
export const admissionPointers = [
  "/domains",
  "/required_groups",
  "/auto_provision",
  "/link_by_email",
  "/require_verified_email",
];

/** The "Who may sign in" step of a provider. */
export function admissionForm(provider: AuthProvider): AdmissionForm {
  return {
    domains: { items: provider.domains, typing: "" },
    required_groups: { items: provider.required_groups, typing: "" },
    auto_provision: provider.auto_provision,
    link_by_email: provider.link_by_email,
    require_verified_email: provider.require_verified_email ?? true,
  };
}

/** Everything a list holds, the word still being typed included. */
function whole(list: TypedList, split: (text: string) => string[]): string[] {
  return [...new Set([...list.items, ...split(list.typing)])];
}

/** The request that changes the provider into what the step describes: only what differs. */
export function admissionPatch(
  provider: AuthProvider,
  values: AdmissionForm,
): AuthProviderPatchWritable {
  const patch: AuthProviderPatchWritable = {};
  const domains = whole(values.domains, domainsOf);
  if (domains.length > 0 && !sameList(domains, provider.domains)) patch.domains = domains;
  const groups = whole(values.required_groups, groupsOf);
  if (!sameList(groups, provider.required_groups)) patch.required_groups = groups;
  if (values.auto_provision !== provider.auto_provision) {
    patch.auto_provision = values.auto_provision;
  }
  if (values.link_by_email !== provider.link_by_email) patch.link_by_email = values.link_by_email;
  if (
    choosesVerifiedEmail(providerType(provider)) &&
    values.require_verified_email !== (provider.require_verified_email ?? true)
  ) {
    patch.require_verified_email = values.require_verified_email;
  }
  return patch;
}

/** The step's checks before it asks the server. */
export function admissionSchema(i18n: I18n, stored: AuthProvider) {
  return z.custom<AdmissionForm>().superRefine((values, context) => {
    const issue = (message: string) =>
      context.addIssue({ code: "custom", path: ["domains"], message });
    const domains = whole(values.domains, domainsOf);
    const wrong = domains.map((domain) => domainProblem(i18n, domain)).find(Boolean);
    if (wrong) issue(wrong);
    else if (
      domains.length === 0 &&
      (stored.domains.length > 0 || Object.keys(admissionPatch(stored, values)).length === 0)
    ) {
      issue(i18n._(msg`Enter at least one email domain.`));
    }
  });
}

/** Whether a provider saved at a step still lacks something of that step. */
export function stepLacks(provider: AuthProvider, step: 2 | 3): boolean {
  return provider.missing.some((field) => stepOfField(field) === step);
}

/**
 * Where the instance serves its metadata for a SAML provider, on the
 * instance that serves the console, so the browser downloads it from
 * there.
 */
export function spMetadataPath(slug: string): string {
  return `/sso/${encodeURIComponent(slug)}/metadata`;
}

/** The public address of the instance, which the addresses it is registered with begin with. */
export function instanceAddress(provider: AuthProvider): string | undefined {
  const end = `/sso/${provider.slug}/callback`;
  return provider.redirect_uri?.endsWith(end)
    ? provider.redirect_uri.slice(0, -end.length)
    : undefined;
}
