---
title: "Single sign-on"
description: "OIDC, OAuth2 and SAML auth providers and setting them up with Keycloak, Entra ID, Okta, Google, GitHub and Yandex ID, their domains, group mappings, SSO enforcement, how a sign-in matches a member, and what each sign-in error means."
---

# Single sign-on

Members sign in through an identity provider the instance admin has added as an [auth provider](access.md#auth-providers). This guide covers OpenID Connect, OAuth 2.0 and SAML: how to set a provider up, what a sign-in does, how a person is matched to a member, and what each error on the sign-in page means.

## Providers that are experimental

OIDC providers without a preset and SAML providers work as soon as they are enabled. The others each belong to an [experimental feature](operations.md#experimental-features), which is off until an instance admin switches it on:

| Provider | Feature |
|---|---|
| [GitHub](#example-github), the preset `github` | `github` |
| [Google](#example-google), the preset `google` | `google` |
| [Yandex ID](#example-yandex-id), the preset `yandex` | `yandex` |
| [OAuth2](#setting-up-an-oauth2-provider), the kind `oauth2` without a preset | `oauth2` |

Switch one on under **Experimental features** in the console, or with `PUT /instance/experimental-features/{feature}` and `{"enabled": true}`, signed in as an instance admin. A provider names its feature in `experimental_feature`, `null` for one that belongs to none.

While its feature is off, a provider is treated as a disabled one wherever this guide speaks of those, whatever its own `enabled` says: it signs nobody in, is not offered on the sign-in page or an invitation, neither links nor re-authenticates, is no usable way in, and its [SCIM tokens](scim.md) are refused. It can be read, disabled and deleted, and its group mappings replaced. Creating, editing, enabling and testing one, a [test sign-in](#trying-a-sign-in-that-changes-nothing) and reading its result included, are refused `403 experimental_feature_disabled`, with the feature in `feature`.

Switching a feature off is refused where disabling its providers would be (`409 provider_in_use`), and ends the sessions they opened. It keeps the providers, their `enabled` and their members' identities, so once it is on again people sign in as before.

In the console, **New provider** offers only the providers whose feature is on, and marks them *Experimental*, as it does their rows and pages. A provider whose feature is off stays in the list as *Feature off*, with a link to the switch; its page keeps its group mappings, **Disable** and **Delete provider**.

## Setting up a provider in the console

An instance admin sets a provider up under **Auth providers**. **New provider** asks what members sign in with, a name and a slug, and creates a [draft](access.md#auth-providers). The name is what the button on the sign-in page says. The slug is part of the address you register at the identity provider, and never changes. `FLAGNETIC_BASE_URL` has to be set first: the addresses are built from it.

The draft's page is a guide of five steps. Each is saved on its own, so you can leave and come back (**Continue setup** in the list's row menu), and the page lists what is still missing. The console calls a provider that is not enabled *Draft* until nothing is missing and somebody has signed in through it, and *Disabled* from then on.

1. **Register this instance** at the identity provider: where to do it, and the addresses to copy there.
2. **Connection**: the client ID and the client secret, with the issuer for OpenID Connect or the three addresses for OAuth 2.0; the identity provider's metadata for SAML. GitHub, Google and Yandex ID need only the client ID and the secret.
3. **Who may sign in**: the [email domains](#domains-linking-and-provisioning), the [required groups](#required-groups), and what a first sign-in does. **As set now** says what the settings add up to: who gets in, what happens the first time and who is refused.
4. **Access**, optional: the [roles](#group-mappings) that people get through the provider.
5. **Test and enable**: **Test connection** checks that the identity provider answers. **Test sign-in** takes you through a sign-in there and back, and shows [what it would have done](#trying-a-sign-in-that-changes-nothing); it needs the connection of step 2 only. **Enable** puts the provider on the sign-in page, and is off until nothing is missing.

The same page edits the provider afterwards, with every step folded to a line that says what is set. **Name and icon**, in its menu, changes what the sign-in button looks like.

The sections below say what each kind needs, and how to set it up through the API.

## Setting up an OIDC provider

1. Set `FLAGNETIC_BASE_URL` to the address members reach the console at, such as `https://flags.example.com`. Without it a provider cannot be created, edited or enabled, and the redirect URI below cannot be built.
2. In the identity provider, register a client for a web application that uses the authorization code flow, and give it the redirect URI the instance computes: `<base URL>/sso/<slug>/callback`, answered as `redirect_uri` when the provider is created. Take note of the client ID and the client secret. The instance sends the client secret to the token endpoint and uses PKCE besides, so a client that insists on PKCE alone is fine too.
3. As an instance admin, add the provider [in the console](#setting-up-a-provider-in-the-console) as **OpenID Connect**, or with `POST /instance/auth-providers`: a `slug` of your choice, the `issuer` (the address under which the identity provider serves `/.well-known/openid-configuration`), the `client_id`, the `client_secret`, and the `domains` the provider vouches for.
4. Check it with **Test connection** on the provider's page, or `POST /instance/auth-providers/{slug}/test`, which fetches the discovery document and says what it found. The console also warns when the document does not list the `S256` PKCE method, which sign-in needs.
5. Try a sign-in before anybody else does: a [test sign-in](#trying-a-sign-in-that-changes-nothing) goes through the identity provider and answers what it sent and what a sign-in would do, while the provider is still disabled.

Once it is enabled, the provider appears as a button on the sign-in page, and `GET /sso/<slug>/start` begins a sign-in. A provider added in the console starts as a draft, and is enabled in the last step of its guide. Through the API, `enabled` defaults to true for a provider that has everything it needs. One added without its issuer, client or domains is a [draft](access.md#auth-providers): it stays disabled, answers its `redirect_uri` and names in `missing` what to fill in before it can be enabled, so step 3 can come before step 2.

The issuer, and every endpoint its discovery document names, must be `https`, except on a loopback address. Private networks are allowed.

If the ID token carries no email, the instance asks the provider's UserInfo endpoint for it, and trusts the answer only when its `sub` is the token's; its `email_verified` is judged on its own.

### Domains, linking and provisioning

A provider vouches only for the email domains it names. A domain is the part of the address after the `@`, compared whatever its case; a subdomain is not its parent (`mail.example.com` is not `example.com`). A mask, `*.example.com`, vouches for every subdomain at any depth and not for `example.com` itself. List only domains whose mailboxes your organization controls; a mask extends that to every subdomain anyone in it can set up mail for.

- A person whose identity is already linked signs in whatever their email says: the link is the proof. A member it links who is invited (reactivated while their only way in was at a disabled provider, say) is activated, as accepting their invitation would.
- So does a person whose subject is the `externalId` of a member the provider [provisioned through SCIM](scim.md#signing-in): the directory named them itself, so the sign-in is linked to that member, at this provider only, with `link_by_email` and `auto_provision` off.
- Otherwise the email must be in one of the provider's domains, and verified (the provider's `email_verified` claim, or the field an [OAuth2 provider](#setting-up-an-oauth2-provider) names for it, is exactly `true`) unless `require_verified_email` is switched off. The `email_verified` claim of an OIDC provider speaks of the standard `email` claim alone: when `claims.email` names another claim (`upn`, a custom one), whose value a person may be able to set themselves, nothing is verified and the address counts only with `require_verified_email` switched off, so switch it off only where the directory controls that claim.
- At a provider of the [Google preset](#example-google), linking an active member and creating a new one also need the person's account to belong to a Google Workspace of the provider's domains.
- A provider of the [GitHub](#example-github) or [Yandex ID](#example-yandex-id) preset chooses which address of the person's account is their email: one in the provider's domains before the primary one.
- An **invited** member holding the email [accepts their invitation](#accepting-an-invitation-through-a-provider) by signing in, whether `link_by_email` is on or not.
- With `link_by_email` on, an **active** member holding the email is then linked to the person and signed in. With it off, they are not found. A password the member chose keeps working; one [their creator set](access.md#creating-a-member-with-a-password) is removed first, with everything opened with it.
- With `auto_provision` on, an email no member holds creates a new **active** member, named after the `name` claim or else the email, with no password.
- A person no link or `externalId` names, whose email is outside the provider's domains, or whose Google account is of no Workspace of theirs, is `email_not_allowed`, which names the address they used, whether or not a member holds it.
- Anything else is `member_not_found`. A member who was deactivated is `member_deactivated`, whichever rule would have matched them.

### Required groups

`required_groups` admits only people in the groups it names: a person signs in through the provider only when their groups claim names at least one of them. The list holds up to 50 names, each matched exactly, case and spaces included, as the identity provider sends it. It is empty by default, which requires none, and is set under **Who may sign in** on the provider's page or through the API, at creation or in a `PATCH`; `[]` lifts the requirement. The console does not offer it for Google and Yandex ID, which send no groups.

- **Checked every time.** The check runs at every sign-in, [link](#linking-and-unlinking-identities) and [re-authentication](#re-authenticating-through-a-provider) through the provider, for people linked already as for newcomers, and before anything is linked, provisioned or granted. A person removed from the group is refused at their next sign-in. Sessions already open are left alone: to end a person's access at once, deactivate them.
- **Refused when in doubt.** A claim that is missing, or is not a list of strings, is refused as `group_not_allowed`, like a claim that names none of the groups. This is the opposite of [group mappings](#group-mappings), where a missing claim may leave access as it was: here it would admit everybody. So an identity provider that stops sending groups locks everybody out of that provider until it is fixed, and [`flagnetic admin unlock`](operations.md#break-glass-flagnetic-admin-unlock) does not lift the requirement. Before requiring a group, check that the provider sends the claim, as [reading the groups](#group-mappings) describes, and keep another way in. Entra ID sends no groups claim for a user in over 200 groups, and Google sends none at all.
- **Only the claim counts.** [SCIM groups](scim.md#groups) do not stand in for it, and SCIM provisioning is not affected: the directory decides whom it provisions, and a member it made signs in only with a required group.
- **Beside the other rules.** A required group does not replace the domains: a newcomer still needs an email the provider vouches for. It decides who gets in; group mappings decide what they may do.

### Accepting an invitation through a provider

An invited person never needs a password when a provider vouches for their email. Signing in through it (the email in its domains, and verified as above) makes the invited member active, links the person's identity to them and opens their session, in one step:

- Their invitations are used up, and the open one makes the grant in a project it carries, by hand and in the name of the member who invited, as [accepting it with a password](access.md#inviting-to-a-project) does; an inviter who can no longer hand it out grants nothing (`invitation.grant_revoked`).
- An invitation that expired still activates the person, since the provider proves what the link would have, but grants nothing.
- An email the provider does not vouch for is refused, and the invitation stays open: `email_not_allowed` outside its domains, `member_not_found` when it is unverified where verification is required (at a provider of the [Google preset](#example-google), `email_not_allowed` when the account is of no Workspace of its domains either).
- So is a person in none of the provider's [required groups](#required-groups) (`group_not_allowed`).
- For an email in an [enforced domain](#sso-enforcement-and-local-login), only the enforced provider accepts it; another one is `sso_required`.
- The acceptance is recorded as `member.invitation_accepted` with its `method` (`oidc`, `oauth2` or `saml`) and `provider`, beside `identity.linked`, `grant.created` in the project and `auth.signed_in`.

`GET /auth/invitations/{secret}` answers in `providers` the enabled providers that accept the invitation (`{slug, display_name, kind, icon}`, ordered by display name): those whose domains hold the invited email, only the enforced one when its domain is enforced, none when no provider vouches for it. A provider of the [Yandex preset](#example-yandex-id) is left out while its `require_verified_email` is on, since it would refuse the person.

### Example: Dex

```yaml
staticClients:
  - id: flagnetic
    secret: change-me
    name: Flagnetic
    redirectURIs:
      - https://flags.example.com/sso/dex/callback
```

Add a provider with slug `dex`, issuer `https://dex.example.com`, client ID `flagnetic`, that client secret and `domains: ["example.com"]`.

### Example: Keycloak

Create an OpenID Connect client in the realm, with **Client authentication** on and the standard flow enabled. Set **Valid redirect URIs** to `https://flags.example.com/sso/keycloak/callback`. The issuer is `https://keycloak.example.com/realms/<realm>`; the client secret is on the client's *Credentials* tab. Keycloak sets `email_verified` from the user's *Email verified* switch.

For group mappings, add a *Group Membership* mapper to the client's dedicated scope, claim name `groups`, with *Full group path* off so the names match what you write in the mappings, and add `groups` to the provider's `scopes` if the mapper is attached to a client scope of that name.

### Example: Microsoft Entra ID

1. In *App registrations*, register a web application and add the redirect URI `https://flags.example.com/sso/entra/callback`. Under *Certificates & secrets*, create a client secret and copy its value (not its ID).
2. The issuer is `https://login.microsoftonline.com/<tenant-id>/v2.0`, the client ID is the application's *Application (client) ID*.
3. Entra ID leaves `email` out of the ID token of a member until you add it: under *Token configuration*, add the optional claim `email` to the ID token. It does not send `email_verified` for members, so an Entra provider that vouches for your own tenant's domains is created with `require_verified_email: false`; the tenant's administrators control those addresses. Never switch it off for a provider that accepts addresses anyone can claim.
4. For group mappings, add a groups claim under *Token configuration* (restrict it to the groups assigned to the application). Entra ID sends **group object IDs**, so the `group` of a mapping is the object ID, such as `0b1f6c3e-...`. A user in too many groups (over 200) gets no groups claim at all, which counts as no groups for anyone who claimed groups here before (see [what a sign-in does](#group-mappings)), so they lose what their groups gave them. Assign only the groups you map to the application to stay under the limit, or use [SCIM groups](scim.md#groups), whose names the directory sends as they are.
5. The ID token's `sub` is different for every application, so a member [provisioned through SCIM](scim.md#setting-up-microsoft-entra-id) is found by email: switch `link_by_email` on.

### Example: Okta

1. In the Okta admin console, create an *OIDC - OpenID Connect* app integration of type *Web Application*, with the sign-in redirect URI `https://flags.example.com/sso/okta/callback` and the assignments you want.
2. The issuer is your Okta domain, `https://<org>.okta.com`, or `https://<org>.okta.com/oauth2/default` for a custom authorization server; the client ID and secret are on the app's *General* tab. Okta sets `email_verified` from the user's profile.
3. For group mappings, add `groups` to the provider's `scopes` (`openid email profile groups`), and under the app's *Sign On* tab edit *OpenID Connect ID Token* and give the *Groups claim filter* a name of `groups`, with a filter such as *Matches regex* `.*` (or narrower, to the groups you map). On a custom authorization server define the `groups` claim under its *Claims* tab instead, included in the ID token. Okta refuses more than 100 matching groups, so filter.

### Example: Google

> **Experimental.** Providers of the preset `google` are off until an instance admin switches the feature `google` on, under [Experimental features](operations.md#experimental-features). Do that first: until then such a provider cannot be added, and one added before is [treated as disabled](#providers-that-are-experimental). Switching the feature off later signs out whoever signed in through them, and keeps the providers and the linked accounts for when it is on again.

The preset `google` knows Google's issuer, scopes and claims, so a provider made from it needs only the OAuth client and your domains. It links and provisions by email the accounts of your Google Workspace, not personal Google accounts.

1. In the Google Cloud console, configure the OAuth consent screen (for a Google Workspace organization, choose the audience *Internal*, so only its accounts can sign in). Under *Clients*, create a client of type *Web application* with the authorized redirect URI `https://flags.example.com/sso/google/callback`, where `google` is the slug you give the provider. Copy the client secret then: Google shows it in full only once.
2. Add the provider [in the console](#setting-up-a-provider-in-the-console) as **Google**, or with `POST /instance/auth-providers`, signed in as an instance admin. In the call, leave out `issuer`, `scopes` and `claims`: the preset fixes them, and naming one is `422 preset_fixed`.

   ```json
   {
     "slug": "google",
     "preset": "google",
     "display_name": "Google",
     "client_id": "<client ID>",
     "client_secret": "<client secret>",
     "domains": ["example.com"],
     "auto_provision": true
   }
   ```

3. Set `domains` to the domains of your Workspace. Linking by email and provisioning need two things in them, masks included: the person's email, and the organization of their account, which Google names in the ID token's `hd` claim. If your Workspace has several domains, list every one its addresses use and the one Google sends as `hd`.
4. Google sends no groups. A group mapping has no group to read at a Google provider, so give everybody a role with a [mapping of every member](#every-member-of-the-provider) or grant roles by hand, and leave `required_groups` empty: with a group required, nobody signs in.
5. Run a [test sign-in](#trying-a-sign-in-that-changes-nothing) with an account of your Workspace. The result shows the `hd` Google sent as the *Workspace domain*, which has to be in the `domains`.

**Why a personal account is refused.** Anyone can open a personal Google account on an address such as `ada@example.com` while they receive its mail. Google then calls the address verified, and the account stays theirs after they leave. Such an account carries no `hd`, so it is refused `email_not_allowed` though its address is in the domains, and so is an account of another organization's Workspace. `gmail.com` among the domains links and provisions nobody by email, for the same reason.

**What the rule leaves alone.** An identity already linked signs in whatever its `hd` says, and a member signed in may [link](#linking-and-unlinking-identities) a personal Google account to themselves. An **invited** address in the domains [accepts its invitation](#accepting-an-invitation-through-a-provider) with a personal account too, since somebody who may invite chose it; that account then signs in until it is unlinked or the member is deactivated.

**A Google provider configured by hand**, of kind `oidc` with the issuer `https://accounts.google.com` and no preset, does not check `hd`. It is an OIDC provider like any other, not an experimental one. A preset is chosen when a provider is created, so to have the rule, add a provider from the preset.

## Setting up an OAuth2 provider

> **Experimental.** Providers of the kind `oauth2` without a preset are off until an instance admin switches the feature `oauth2` on, under [Experimental features](operations.md#experimental-features). Do that first: until then such a provider cannot be added, and one added before is [treated as disabled](#providers-that-are-experimental). Switching the feature off later signs out whoever signed in through them, and keeps the providers and the linked accounts for when it is on again.

Use the kind `oauth2` for an identity provider that offers OAuth 2.0 and no OpenID Connect: it has no discovery document and issues no ID token, so the instance is told its three addresses and asks one of them who signed in. Where the identity provider offers OpenID Connect, prefer that: an ID token is signed, and says whom it was issued for and when.

1. Set `FLAGNETIC_BASE_URL`, as for an OIDC provider.
2. In the identity provider, register an application that uses the authorization code flow, with the redirect URI `<base URL>/sso/<slug>/callback`. Take note of the client ID and the client secret.
3. As an instance admin, add the provider [in the console](#setting-up-a-provider-in-the-console) as **OAuth 2.0**, or with `POST /instance/auth-providers`:

```json
{
  "slug": "forge",
  "kind": "oauth2",
  "display_name": "Code forge",
  "authorization_url": "https://forge.example.com/oauth/authorize",
  "token_url": "https://forge.example.com/oauth/token",
  "userinfo_url": "https://forge.example.com/api/user",
  "client_id": "flagnetic",
  "client_secret": "…",
  "scopes": ["read:user"],
  "claims": {"subject": "id", "email": "email", "email_verified": "email_verified", "name": "name", "groups": "groups"},
  "domains": ["example.com"]
}
```

4. Check that its addresses answer with **Test connection** on the provider's page, or `POST /instance/auth-providers/forge/test`. Whether the client ID and the secret are accepted shows only at a sign-in, for which a [test sign-in](#trying-a-sign-in-that-changes-nothing) is enough.

The person is read from the JSON object the `userinfo_url` answers to a `GET` with the access token as a `Bearer` token. `claims` names the fields to read, at the top level of the object:

- **`subject`** (default `id`) identifies the person. It is a string or a whole number, and a sign-in without one is `sso_failed`. Name a field that never changes and is never given to somebody else: not a login name or an email.
- **`email_verified`** (default `email_verified`) says the email is the person's. Only the JSON value `true` does; a missing field, `"true"` or `1` leaves the email unverified. The default field speaks of the default `email` field alone: when `email` names another field, whose value a person may be able to set themselves, the address is unverified until `email_verified` names another field too. Name one that speaks of that very address. With `require_verified_email` on, as it is by default, nobody is linked or provisioned by an unverified email, while a person whose identity is linked signs in. Many OAuth2 providers send no such field: switch `require_verified_email` off only where the identity provider lets nobody claim an address that is not theirs.
- **`email`**, **`name`** and **`groups`** are read as an OIDC provider's claims are. [Required groups](#required-groups) and [group mappings](#group-mappings) need a list of strings in the `groups` field.

The three addresses must be `https`, except on a loopback address. Private networks are allowed.

GitHub and Yandex ID have presets, which know their addresses, scopes and fields. A provider made from one takes the client ID, the client secret, the domains, the required groups, the icon and the switches; naming `authorization_url`, `token_url`, `userinfo_url`, `scopes` or `claims`, when it is created or in an edit, is `422 preset_fixed`.

### Example: GitHub

> **Experimental.** Providers of the preset `github` are off until an instance admin switches the feature `github` on, under [Experimental features](operations.md#experimental-features). Do that first: until then such a provider cannot be added, and one added before is [treated as disabled](#providers-that-are-experimental). Switching the feature off later signs out whoever signed in through them, and keeps the providers and the linked accounts for when it is on again.

1. On GitHub, register an *OAuth app* (not a GitHub App) under *Settings → Developer settings*, of your organization or of an account you keep, with the authorization callback URL `https://flags.example.com/sso/github/callback`, where `github` is the slug you give the provider. Generate a client secret.
2. Add the provider [in the console](#setting-up-a-provider-in-the-console) as **GitHub**, or with `POST /instance/auth-providers`, signed in as an instance admin:

   ```json
   {
     "slug": "github",
     "preset": "github",
     "display_name": "GitHub",
     "client_id": "<client ID>",
     "client_secret": "<client secret>",
     "domains": ["example.com"],
     "required_groups": ["acme"],
     "auto_provision": true
   }
   ```

3. Have an owner of each organization you name approve the app, under the organization's *Third-party access* settings. New organizations restrict OAuth apps by default, and GitHub does not document whether one that has not approved the app is among those it answers for a member. If somebody in the organization is refused `group_not_allowed`, check the approval first.
4. Run a [test sign-in](#trying-a-sign-in-that-changes-nothing) with your own GitHub account. The result lists the organizations and teams GitHub sent, spelled as the settings need them.
5. Give people a role: map a team, or [every member](#every-member-of-the-provider), in the step **Access** or through the [API](#group-mappings):

   ```json
   {
     "items": [
       { "group": "acme/backend", "project": "checkout", "role": "developer" },
       { "all_members": true, "project": "checkout", "role": "viewer" }
     ]
   }
   ```

**The email** is the verified address of the person's account that is in the provider's `domains` (the primary one when several are), else the primary address when it is verified, else none. An unverified address is never taken, whether `require_verified_email` is on or off.

**Groups.** The person's organizations and teams are their groups: `acme` for an organization, by its login, and `acme/backend` for a team, by its slug, the name in its address. Both are for [required groups](#required-groups) and [group mappings](#group-mappings), spelled as GitHub spells them, case included. Up to 100 organizations and 100 teams are read at each sign-in. When GitHub does not answer the addresses, the organizations or the teams, the sign-in is refused `idp_error` rather than taken as one without groups, so an outage neither admits nor strips anybody.

**Require your organization.** A GitHub account belongs to the person, not to their employer: a work address they verified once stays verified there after they leave. `required_groups` with your organization refuses them as soon as they are removed from it. If the organization is ever renamed, change the name here at once: GitHub lets somebody else take the old one.

### Example: Yandex ID

> **Experimental.** Providers of the preset `yandex` are off until an instance admin switches the feature `yandex` on, under [Experimental features](operations.md#experimental-features). Do that first: until then such a provider cannot be added, and one added before is [treated as disabled](#providers-that-are-experimental). Switching the feature off later signs out whoever signed in through them, and keeps the providers and the linked accounts for when it is on again.

1. At [oauth.yandex.ru](https://oauth.yandex.ru/), create an app for signing people in (*Для авторизации пользователей*) on the web platform, with the redirect URI `https://flags.example.com/sso/yandex/callback`, where `yandex` is the slug you give the provider. Give it access to the email address (`login:email`) and to the login and name (`login:info`): the instance asks for both, and Yandex ID grants only what the app was registered with.
2. Add the provider [in the console](#setting-up-a-provider-in-the-console) as **Yandex**, or with `POST /instance/auth-providers`, signed in as an instance admin:

   ```json
   {
     "slug": "yandex",
     "preset": "yandex",
     "display_name": "Yandex",
     "client_id": "<client ID>",
     "client_secret": "<client secret>",
     "domains": ["example.com"],
     "auto_provision": true
   }
   ```

3. Decide whether to trust its addresses, as below. Until then a person signs in through it only once their account is [linked](#linking-and-unlinking-identities).
4. Run a [test sign-in](#trying-a-sign-in-that-changes-nothing) with a Yandex account. It shows which address Yandex ID sent, and whether a sign-in would let the person in.

**The email** is the address of the person's account that is in the provider's `domains`, else the account's default address.

**Its addresses are unverified.** Yandex ID does not say whether an address was confirmed, and does not document that it answers confirmed addresses alone. With `require_verified_email` on, as it is by default, nobody is linked to a member, accepts an invitation or is provisioned by email: they are refused `member_not_found`, and an invitation does not offer the provider. Switching it off admits everybody whose account names an address in the `domains`. If Yandex ID lets a person enter an address they do not receive mail at, that is a way in for an outsider: as a new member with `auto_provision`, as the active member holding the address with `link_by_email`, and, whatever those two say, as an invited member holding it, with the role their invitation grants. Switch it off only if you accept that risk, and leave `link_by_email` off if you can.

**No groups.** Yandex ID sends none. A group mapping has no group to read, so give everybody a role with a [mapping of every member](#every-member-of-the-provider) or grant roles by hand, and leave `required_groups` empty: with a group required, nobody signs in.

## Setting up a SAML provider

1. Set `FLAGNETIC_BASE_URL`, as for an OIDC provider.
2. As an instance admin, add the provider [in the console](#setting-up-a-provider-in-the-console) as **SAML** (the first step of its guide has the addresses to copy and, once the provider is enabled, **Download SP metadata**), or with `POST /instance/auth-providers`: a `slug`, `kind: saml`, the `domains` it vouches for, and the identity provider's metadata, either as `idp_metadata_url` (fetched now) or pasted as `idp_metadata_xml`; give one of the two. The answer carries the three addresses to register at the identity provider:
   - `entity_id`, the instance's entity ID for this provider (the audience of its assertions): `<base URL>/sso/<slug>/metadata`;
   - `metadata_url`, where the instance serves its SAML metadata, which is the same address (`GET /sso/<slug>/metadata`, `application/samlmetadata+xml`), for an identity provider that imports metadata from a URL. It is served only while the provider is enabled;
   - `acs_url`, the assertion consumer service the identity provider posts its responses to: `<base URL>/sso/<slug>/acs`.
3. Register the instance at the identity provider with those addresses, or by importing the metadata. Several identity providers insist on the entity ID and the ACS being entered by hand; they must be exactly as answered.
4. Check it with **Test connection** on the provider's page, or `POST /instance/auth-providers/{slug}/test`, which reads the identity provider's metadata again (fetching it when it came from a URL) and answers what it found: `idp_entity_id`, `idp_sso_url` and the `idp_certificates` (their `sha256` and `not_after`). Nothing is stored.
5. Try a sign-in with a [test sign-in](#trying-a-sign-in-that-changes-nothing), which works while the provider is still disabled.

Once it is enabled (a provider added in the console starts as a draft, as for OIDC), the provider appears as a button on the sign-in page, and `GET /sso/<slug>/start` begins a sign-in.

### The identity provider's metadata

The metadata is read when the provider is created and again whenever an edit names `idp_metadata_url` or `idp_metadata_xml`; naming one clears the other. The instance takes the entity ID, the single sign-on endpoint with the HTTP-Redirect binding and the signing certificates from it.

- A metadata URL must be `https`, except on a loopback address (`422 insecure_url`); the document is at most 1 MiB, and one that cannot be fetched is `502 provider_unreachable` with the `failure`.
- Metadata that cannot be used is `422 invalid_auth_provider` with a violation at the field it came from: `invalid_metadata` (not an EntityDescriptor of an identity provider, a DOCTYPE, a certificate that cannot be read, an http single sign-on address away from loopback), `no_redirect_binding` (the identity provider offers no HTTP-Redirect single sign-on service) or `no_signing_certificate`.
- The `idp_certificates` are the certificates a response may be signed with. For metadata fetched from a URL they follow the identity provider's own rotations through the [daily refresh](#refreshing-the-metadata); metadata that was pasted is never read again, so to follow a rotation edit the provider with the new document.

### Refreshing the metadata

An identity provider that publishes its metadata at a URL rotates its signing certificate now and then, and a sign-in signed by a certificate the instance has not read is refused. So every replica runs the SAML metadata refresh worker once an hour; replicas running it at once take turns under an advisory lock, so one fetches. A round reads again the metadata of each enabled SAML provider whose metadata comes from a URL and was last read (`idp_metadata_refreshed_at`) a day ago or more. A provider with pasted metadata, or one that is disabled, is left alone; enabling a provider that has gone stale refreshes it in the next round.

- **Nothing changed.** Only `idp_metadata_refreshed_at` moves, so the provider is not read again for a day. Nothing is audited and the provider's `version` stays.
- **New certificates or a new single sign-on address.** They are applied when the metadata still lists at least one certificate the provider trusts now (matched by fingerprint), the `version` goes up, and `auth_provider.metadata_refreshed` records the certificates and address before and after (certificates as their fingerprints), attributed to the `system` actor *SAML metadata refresh*. The certificates the metadata lists replace the old ones, so an identity provider rotates by listing the old and the new certificate together for a while, then the new one alone.
- **Another entity ID.** The metadata now describes a different identity provider, which is never applied silently. Nothing changes, the server logs *the identity provider's metadata names another entity than the provider's* with the provider, its entity ID and the one offered, and `auth_provider.metadata_refresh_refused` is audited with both (`refused_reason` is `entity_changed`). The refusal repeats every round (hourly) until an instance admin settles it: if the identity provider really moved, edit the provider with the metadata (`idp_metadata_url` or `idp_metadata_xml`), which reads it at once; if the URL is wrong, correct it.
- **No certificate the provider trusts.** The entity ID is not a secret, so a document that names it proves nothing about who published it; whoever answers at the metadata URL (a lapsed domain, a compromised host, an open redirect on the provider's host) could otherwise swap the signing certificates and sign in as any linked person. Metadata that lists none of the certificates the provider holds is therefore handled like another entity: nothing changes, the server logs *the identity provider's metadata holds none of the certificates the provider trusts*, and `auth_provider.metadata_refresh_refused` is audited with `refused_reason` `no_trusted_certificate`, every round until an instance admin settles it. An identity provider that replaces every certificate at once needs that edit: check the new metadata, then edit the provider with `idp_metadata_url` or `idp_metadata_xml`, which the instance trusts because an admin asked for it. What the check does not do: a certificate in metadata is public, so a document that lists a trusted certificate beside one of its own passes the check, and the added certificate is trusted from then on; the check stops a document that replaces every certificate, not one that adds a certificate. It does not verify an XML signature on the metadata, and creating or editing the provider still trusts whatever the URL answers at that moment, so keep the metadata URL on a host you control, over `https`.
- **The fetch or the metadata fails** (the identity provider is down, answers a status other than 200, or the document cannot be used). The provider keeps the metadata it has, the server logs *the identity provider's metadata could not be refreshed* with the provider and the cause, and the next hourly round tries again.

`flagnetic_worker_failures_total{worker="saml_metadata_refresh"}` counts rounds that failed on the instance's own storage; an identity provider's failure is a log record, not a failed round.

### The instance's key pair

Creating a SAML provider generates a key pair for it: an RSA-2048 key and a self-signed certificate valid for three years. The private key is sealed under the instance's secret key and never leaves the instance; the certificate is in the SP metadata. The instance signs its authentication requests with the key (`sign_requests`, default true: the HTTP-Redirect binding signs the query with RSA-SHA256) and decrypts encrypted assertions with it; an identity provider that encrypts assertions needs the certificate from the SP metadata. The provider answers its certificates as `sp_certificates`, each with its `sha256`, `not_after` and `status`.

### Rotating the certificate

Before the certificate expires, or if its key may have leaked, replace the pair in two steps, so that sign-in never breaks while the identity provider catches up. In the console, the provider's page lists its certificates under **Certificates**, with **Start certificate rotation** and, once started, **Complete rotation**; through the API:

1. `POST /instance/auth-providers/{slug}/rotate-certificate` generates the next pair beside the current one. The answer has `rotation_pending: true` and two `sp_certificates`, `current` and `next`. The SP metadata now lists both certificates, each for signing and for encryption; an assertion encrypted to either is decrypted, while authentication requests are still signed with the current key. A second start is refused `409 rotation_pending`.
2. Give the identity provider the new SP metadata (re-import `metadata_url`, or upload the `next` certificate as the encryption certificate and, if it verifies requests, as the request signing certificate). Until it has, nothing changes for it.
3. `POST /instance/auth-providers/{slug}/rotate-certificate/complete` makes the next pair current and destroys the retired private key: requests are signed with the new key from then on, the metadata lists only the new certificate, and an assertion still encrypted to the old one is refused. Completing with no rotation pending is `409 no_rotation_pending`.

Both calls are for SAML providers (`422 not_saml` for an OIDC one), need no `If-Match` and answer the provider with its new `ETag`. They are audited as `auth_provider.certificate_rotation_started` and `auth_provider.certificate_rotation_completed`, naming the certificates by fingerprint and never a key. Editing the provider while a rotation is pending leaves it pending. Complete the rotation only after the identity provider encrypts to the new certificate: an assertion it still encrypts to the old one is lost the moment you complete.

### Attributes, name identifiers and signing

- `claims` names the assertion attributes the instance reads, as for an OIDC provider's claims: `email`, `name` and `groups` by default. An attribute is matched by its `Name` or its `FriendlyName`, and its first value counts. The email is the NameID when its format is `emailAddress`, otherwise the attribute named by `claims.email`.
- The subject the sign-in links to an identity is the NameID. With a `transient` NameID it changes at each sign-in, so nothing stays linked: ask for `persistent`, `emailAddress` or `unspecified` instead.
- `name_id_format` (`unspecified`, the default, `emailAddress`, `persistent` or `transient`) is the format the request asks for.
- A SAML provider has no verification flag to read: the instance counts an email as verified only inside the provider's `domains`, which are also what decide linking by email and provisioning.
- Fields of the other kind are refused: `issuer`, `client_id`, `client_secret`, `scopes` and `require_verified_email` belong to OIDC providers, `idp_metadata_url`, `idp_metadata_xml`, `sign_requests` and `name_id_format` to SAML ones (`422 invalid_auth_provider`, violation `not_for_kind`). The pasted document is never answered.

### What the instance checks of a response

The identity provider posts a SAML response to the ACS (at most 1 MiB; the address takes the cross-site POST an identity provider makes, and is bound by the attempt it answers instead). It is verified with [gosaml2](https://github.com/russellhaering/gosaml2) and refused unless:

- the Response or the Assertion is signed by one of the provider's certificates, and every claim is read from the element the signature covers: an assertion wrapped beside a signed one, or an unsigned one, is not read;
- it is from the identity provider's entity, addressed to the ACS (`Destination` and `Recipient`) and to the instance's entity ID (`Audience`), and its status is success;
- it answers the request the attempt made: `InResponseTo` is the request's ID. A response nobody asked for is refused, so a sign-in cannot start at the identity provider;
- its conditions and its subject confirmation hold, with two minutes of clock skew;
- it holds one assertion, and that assertion was not accepted before: each is remembered until it could no longer be accepted;
- an encrypted assertion uses RSA-OAEP key transport and AES-CBC or AES-GCM; `rsa-1_5` is refused, and so is any document with a DOCTYPE. The OAEP digest is SHA-1: the library reads the SHA-2 digests only under the XML-DSig names, not the XML Encryption names identity providers send (`http://www.w3.org/2001/04/xmlenc#sha256`), so an identity provider that encrypts with the SHA-256 digest, as Keycloak does by default, cannot be used with encryption yet. Leave assertions unencrypted (they are signed, and the connection is TLS) or set the identity provider's digest to SHA-1.

A response that does not pass is `sso_failed`, and a response that says the identity provider refused the person is `idp_error`. The server's log record `single sign-on failed` carries the cause.

An identity provider that starts the sign-in itself (IdP-initiated sign-in) and single logout are not offered.

### Example: Keycloak

Create a client of type SAML in the realm. **Client ID** is the `entity_id`; **Valid redirect URIs** and **Master SAML Processing URL** (or *Assertion Consumer Service POST Binding URL*) the `acs_url`. Turn on **Sign assertions**, set **Name ID format** to `username`, `email` or `persistent`, and add *User Property* mappers `email` (property `email`) and `name`, and a *Group list* mapper named `groups`. Keycloak does not need to verify the instance's requests, so **Client signature required** may stay off; to have it check them, upload the certificate of the SP metadata. The identity provider's metadata is `https://keycloak.example.com/realms/<realm>/protocol/saml/descriptor`.

### Example: Entra ID

In *Enterprise applications*, create an application and choose *Single sign-on*, *SAML*. Set **Identifier (Entity ID)** to the `entity_id` and **Reply URL (Assertion Consumer Service URL)** to the `acs_url`. Under *Attributes & claims*, set the **Unique User Identifier** (NameID) to `user.mail` with the format *Email address*, so the NameID is the email. The attribute names Entra ID sends are URIs; to read the name and the groups, give them in `claims`:

- `name`: `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name`;
- `groups`: `http://schemas.microsoft.com/ws/2008/06/identity/claims/groups` (add a groups claim first).

Entra ID signs the assertion by default. Use the *App Federation Metadata Url* as `idp_metadata_url`. To have Entra ID encrypt assertions, upload the certificate of the SP metadata as a token encryption certificate.

### Example: Okta

Create a *SAML 2.0* app integration. Set **Single sign-on URL** to the `acs_url` and **Audience URI (SP Entity ID)** to the `entity_id`, **Name ID format** to `EmailAddress` and **Application username** to `Email`. Add attribute statements `email` (`user.email`), `name` (`user.displayName`) and, for groups, `groups` with a filter. Set `idp_metadata_url` to the *Metadata URL* of the *Sign On* tab. Okta signs the assertion; to have it encrypt, switch on **Assertion Encryption** with the certificate of the SP metadata.

## Group mappings

A provider's group mappings turn the directory groups of the people who sign in through it into access: a role in a project, or instance admin. A mapping may also give [every member of the provider](#every-member-of-the-provider) a role in a project. The access follows the directory: it is made when a person signs in with a group, and removed when they no longer have it.

**Reading the groups.** A member's groups at a provider are those their last sign-in through it claimed together with the provider's [SCIM groups](scim.md#groups) they are in. For the claim, the identity provider has to send them. For an OIDC provider that is the claim `claims.groups` names (default `groups`) in the ID token, and the provider usually needs a scope or a setting to include it: Dex and Keycloak ask for the `groups` scope, Okta for a groups claim on the authorization server, Entra ID for the groups claim of the app registration. For an OAuth2 provider it is the field `claims.groups` names in the user info, and for one of the [GitHub preset](#example-github) the person's organizations and teams. For a SAML provider it is the multi-valued attribute `claims.groups` names. A claim counts only when it is a list of strings; a list may be empty, which says the person is in no group.

**Mapping groups.** In the console, the mappings are the step **Access** of the provider's page: one row per mapping, saying who, which role and in which project. Who is a directory group or [every member](#every-member-of-the-provider); a group may also be given the role **Instance admin**, which takes no project. Saving replaces the whole list and says how many grants it granted and removed, and how many members stayed instance admin as the last active one. Through the API, `PUT /instance/auth-providers/{slug}/group-mappings` replaces the provider's whole list, and `GET` reads it. The `ETag` of the `GET` is the version of the list, and the `PUT` names it in `If-Match`: without it the call is refused `428 precondition_required`, and when another admin changed the list since, `412 version_mismatch`, so a stale page cannot put back a mapping that was removed or revoke what was just granted. The version moves on with each replacement that changes the list, and the `PUT` answers the new one. The console takes the list as it is now when it changes under a page with no edits, and says so when the page has edits. An instance admin's call, from a signed-in session (an API token is refused `403 session_required`, since a mapping promotes members in a way revoking the token would not undo), with a body of `items`, in order:

```json
{
  "items": [
    { "group": "engineering", "project": "checkout", "role": "developer" },
    { "group": "platform-leads", "project": "checkout", "role": "owner" },
    { "group": "it-admins", "instance_admin": true }
  ]
}
```

A mapping names a `group`, matched exactly as the identity provider spells it, and either a `project` (its key) with one of the built-in roles `owner`, `maintainer`, `developer` and `viewer`, or `instance_admin` alone. A blank group, a mapping that is both or neither, an unknown role and a project that does not exist are refused `422 invalid_group_mappings`, naming each field, and nothing changes. Several groups may map to the same role, and one group to several projects; a person holds the union of what their groups map to.

### Every member of the provider

A mapping with `all_members` in place of a `group` gives every member the provider knows a role in a project:

```json
{ "items": [{ "all_members": true, "project": "checkout", "role": "viewer" }] }
```

The provider knows a member who holds an identity at it, for whom it has claimed groups, even none, or who is in one of its [SCIM groups](scim.md#groups), whatever the group. So a person holds the role from their first sign-in, also where the identity provider sends no groups, as Google and Yandex ID do. A member the directory provisioned through SCIM who is in no SCIM group and has not signed in yet is not known, and gets the role with the first of the two. A member who links an identity while signed in gets it at their next sign-in through the provider, as they get what their groups map to, or when the mappings are next edited.

The mapping is otherwise like any other: it stands beside mappings of groups, removing it removes the grants it made, and a grant made by hand stays. It cannot make instance admins, since anybody the identity provider lets in would administer the instance: `all_members` with `instance_admin`, or beside a `group`, is refused `422 invalid_group_mappings`. A member loses the role when the provider stops knowing them: their last identity at it is unlinked and they are in none of its SCIM groups, or they leave the last group without ever having signed in.

In the console it is the row that **Add a role for every member** adds.

### When mappings run

**What a sign-in does.** Completing a sign-in stores the groups the person claimed, then makes the grants and the instance admin their groups (the claim and their SCIM groups) map to and removes the provider's others. A person who loses a group loses what only that group gave them, at their next sign-in. A sign-in whose claim is missing or is not a list of strings counts as an empty claim for a person the provider has claimed groups for before: some providers (Entra ID, Okta's SAML group filters, AD FS) leave the claim out when the filtered list is empty, so a person removed from every group would otherwise keep their access for good. For a person the provider has never claimed groups for it takes nothing away, and gives only what a [mapping of every member](#every-member-of-the-provider) does, so a provider that never sends the claim cannot strip anybody; the server logs `the groups claim is missing or is not a list of strings` when a mapping names a group. When a mapping names a group, every such sign-in is audited as `auth.groups_claim_missing` (by the person, with the `provider`, their `member_email` and `treated_as_empty`: `true` when the stored claim was emptied, `false` when the access was left as it was). A claim that goes missing because the identity provider is misconfigured therefore strips the people who had claimed groups, at their next sign-in: fix the provider and have them sign in again.

**Offboarding needs SCIM or deactivation.** What groups give is refreshed only when the member signs in through that provider, and by [SCIM groups](scim.md#groups). A member who signs in another way (a password, an identity at another provider, a personal access token) keeps what the groups gave them after the directory removed them from the group, or removed them altogether, until the next sign-in through the provider. Grants do not expire. To end a person's access at once, connect the provider's [SCIM](scim.md) so the directory deactivates them or removes them from their groups, or deactivate the member by hand: deactivating ends their sessions and tokens.

**Replacing the mappings runs them at once.** The new list is run in the same transaction for every member who holds an identity at the provider, has claimed groups at it or is in one of its SCIM groups, from the groups they last claimed and their SCIM groups, so a mapping you remove stops granting immediately instead of at each member's next sign-in. The answer counts what happened:

```json
{ "granted": 12, "revoked": 3, "kept_instance_admin": 0 }
```

`granted` counts the grants made and the members made instance admin, `revoked` the grants removed and the members no longer instance admin, `kept_instance_admin` the members the run could not demote because they are the last active instance admin. A deactivated member keeps none of the provider's grants and gains none.

**Each source owns its own grants.** A grant a mapping made has `source` `sso` and names the provider; a grant made by hand has `source` `manual`. They sit side by side: a mapping never skips a project because the member holds a role there by hand, a hand grant may be added beside a mapped one, and two providers may each grant the same role. A provider replaces and removes only its own.

- A mapped grant cannot be removed by hand: `DELETE /projects/{project}/grants/{grant}` answers `409 sso_sourced`. Change the mapping or the directory instead.
- An instance admin a mapping made cannot be demoted by hand: `PATCH /members/{member}` with `instance_admin` false answers `409 sso_sourced`. Only the provider that made them takes it away. An instance admin made by hand is never taken away by a provider, and a provider never demotes the last active instance admin: that is logged and counted in `kept_instance_admin`, and neither fails the sign-in nor the replacement.
- A member who loses `grant.manage` in a project through a mapping loses, as through any other change, the grant of each invitation they issued to it (`invitation.grant_revoked`).
- A provider whose mappings made a grant or an instance admin cannot be deleted (`409 provider_in_use`, `used_by` naming `grants`): disable it instead.

Replacing the mappings is audited as `group_mappings.updated` (the list before and after, and the counts) by the instance admin who did it. Every grant, revocation, promotion and demotion a mapping makes is audited as `grant.created`, `grant.deleted`, `member.promoted` or `member.demoted` with the provider as the actor (kind `sso`, named by its slug), and carries the `source` and the `provider`.

## What a sign-in does

1. The browser opens `/sso/<slug>/start?return_to=<path>`. The instance creates a sign-in attempt that lives ten minutes, sets the cookie `__Host-flagnetic_sso` (plain `flagnetic_sso` only where cookies cannot be `Secure`: on `localhost`, or when `FLAGNETIC_INSECURE_COOKIES` allows it) and sends the browser to the identity provider with a state, a nonce and a PKCE S256 challenge.
2. The identity provider sends the browser back to `/sso/<slug>/callback`. The instance exchanges the code, verifies the ID token (signature, issuer, audience, expiry, nonce), and stores the verified claims on the attempt. **Nothing about any member changes yet.** An answer is taken once: a replayed one finds the attempt used.
3. The browser is redirected to `/sso/complete/<attempt>`. The instance checks that the browser presents the attempt's cookie, in constant time, then, in one transaction, resolves the person to a member, provisions or links as the provider allows, gives the member what their groups map to ([group mappings](#group-mappings)), opens the session and redirects to `return_to`. A completion from any other browser changes nothing: no member, no identity, no session.

An OAuth2 sign-in differs in its second step, and sends no nonce: having exchanged the code, the instance asks the user-info address whom the access token belongs to, and stores the fields the provider names. At GitHub it also asks for the person's addresses, organizations and teams. The access token is not kept.

A SAML sign-in differs in its first two steps. The instance sends the browser to the identity provider's single sign-on endpoint with an AuthnRequest, by the HTTP-Redirect binding, whose ID the attempt remembers and whose `RelayState` is the attempt's state; the identity provider posts its response to `/sso/<slug>/acs`, where the instance verifies it as [above](#what-the-instance-checks-of-a-response) and stores the claims on the attempt. The attempt is taken once there too, so the same response posted again finds it used. Completion is the same.

The session records the provider it opened through; `GET /me/sessions` answers `method: oidc`, `oauth2` or `saml` and the provider's slug.

`return_to` is honoured only when it is a path on the instance: one leading `/`, no backslash, no control or whitespace character, no scheme or host. Anything else, such as `//evil.example` or `https://evil.example`, is ignored and the sign-in lands on `/`.

**Limits on starting.** Opening `/sso/<slug>/start` writes an attempt and may sign a request or fetch the provider's discovery document, so each replica answers one client address (an IPv6 client as its /64) at most 60 starts a minute, then `429 rate_limited` with `Retry-After`. A discovery document that failed to load is not fetched again for 15 seconds, and simultaneous starts at one provider share one fetch.

**What the instance asks of the identity provider.** Every request to a provider (discovery, tokens, keys, user info, metadata) times out after ten seconds, is read up to 1 MiB and follows at most three redirects, only on the host it asked and never to plain `http` away from a loopback address. A provider is named by an instance admin, so the instance reaches private networks and the endpoints a discovery document names may be on other hosts of the provider's choosing (they must be `https`); a document that points the token endpoint at a host that is not the provider's would receive the client secret. Point `issuer`, and the addresses of an OAuth2 provider, only at a provider you control or trust. Testing a provider shows why a fetch failed by its status or its parsing error, never what the address answered.

An unknown or disabled provider answers `404` on all its addresses (a disabled one still takes the answer to a [test sign-in](#trying-a-sign-in-that-changes-nothing)), and so does an address of the other kind: the ACS and the metadata of an OIDC or OAuth2 provider, the callback of a SAML one. Disabling a provider keeps its members, identities and grants and stops its sign-ins. Adding, editing and enabling a provider, starting a test sign-in, completing a certificate rotation and replacing group mappings need a signed-in session, as does changing the auth settings: an API token is refused `403 session_required`. Disabling and deleting a provider take access away and stay open to a token.

A provider with identities, or whose group mappings made a grant, cannot be deleted (`409 provider_in_use`, `used_by` naming `identities` and `grants`); disable it instead. A provider an [enforced domain](#sso-enforcement-and-local-login) names can be neither deleted nor disabled (`used_by` naming `enforced domains`).

A subject names a person only within one issuer or entity, so a provider with identities keeps them: changing the `issuer` of an OIDC provider, the `userinfo_url` or `claims.subject` of an OAuth2 one, or the metadata of a SAML provider to that of another entity, is refused `409 provider_identities_linked` while any identity is linked at it, since a subject of the new one equal to a linked one would sign in as the member who linked it. Unlink the identities first, or create a new provider beside it. Edits that leave these as they are, and a refresh of the same entity's metadata, are not affected.

## Trying a sign-in that changes nothing

An instance admin runs a test sign-in to see what the identity provider sends and what a sign-in would do with it, before members find the mistakes. It is the real trip through the identity provider, as whichever person signs in there, and it ends without effect: no member, identity, grant, invitation or session changes, and the admin stays signed in as themselves.

In the console, press **Test sign-in** in the last step of the provider's page. The same tab goes to the identity provider and comes back to the result:

- what a sign-in would do: create the member, accept their invitation, link the account to an existing member, sign them in, or refuse them. A refusal quotes what the sign-in page would say and, where a setting decided it, says where to change it;
- **How it was decided**: the email domain that matched, the required groups the person is in, and the roles they would get, each role in a project with the groups that give it or **every member**;
- what the identity provider sent.

Only the admin who ran the test can open the result, and reloading the page shows it again for ten minutes. Saving the connection, who may sign in or the access takes it off the page, since it was judged by the settings before: run the test again.

Through the API:

1. `POST /instance/auth-providers/<slug>/test-sign-in` (an instance admin's session only) answers `{start_url}`, the address to send the browser to, and sets the attempt cookie. The provider may be disabled and may lack its `domains`. Without the rest of its connection it is refused `409 provider_incomplete` with the fields in `missing`, without `FLAGNETIC_BASE_URL` `422 base_url_required`, and when the identity provider does not answer `502 provider_unreachable`.
2. The browser returns through the same redirect URI or ACS as a sign-in's, so a test also shows whether that address is registered, and lands on the provider's page in the console, `/admin/auth-providers/<slug>?test=<id>`.
3. `GET /instance/auth-providers/<slug>/test-sign-ins/<id>` answers the result, to the instance admin who started the test and nobody else, for ten minutes (`expires_at`); after that, and for another admin, it is `404`.

The result holds:

- **`claims`**: the `subject`, `email`, `email_verified`, `name` and `groups` received, read by the provider's claim names, and a Google account's `hd`. `groups` is absent when the identity provider sent no list of strings.
- **`verdict`**: the `outcome`, one of `sign_in` (the identity is linked), `link` (it would be linked to a member), `provision` (a member would be created), `activate_invitation` (an invited member would become active) and `refuse`, with the `member` it concerns. A refusal has the `code` of the [sign-in errors](#sign-in-errors), and for `sso_required` the `provider` the person has to use.
- **`required_groups`**: the groups the provider has as `required`, and which of them the person `matched`.
- **`grants`** and **`instance_admin`**: what the [group mappings](#group-mappings) would give, from the groups claimed and the member's SCIM groups. Each grant names its `project` and `role`, and what gives it: the `groups`, or `all_members`. A refused person is given nothing.

A test that fails before there is a person to judge has no `claims` and no `required_groups`, only the refusal with its code: `sso_failed`, `idp_error`, or `attempt_mismatch` when it is completed in another browser or session than the one that started it. The server's log record `test sign-in failed` carries the cause.

The provider's [experimental feature](#providers-that-are-experimental) switched off during a test ends it: nobody is judged, and reading the result is refused `403 experimental_feature_disabled` while the feature is off.

## Linking and unlinking identities

A signed-in member links a provider to their account, so they can sign in through it next time, from the console's personal settings (**Sign-in methods**) or with the API below. A member's ways in are their password, their [passkeys](passkeys.md) and their identities, the subjects providers know them by.

- `GET /me/identities` answers `{password: {set, set_at}, identities}`: each identity with its provider (`provider`, `provider_name`, `kind`, `provider_enabled`), the `subject` and when it was `linked_at` and last used (`last_sign_in_at`). An API token may read it.
- `POST /me/identities/<slug>/link` (a session only) starts linking. It takes an optional `return_to`, honoured under the rules of a sign-in's but falling back to `/settings`, answers `{start_url}`, the address to send the browser to, and sets the attempt cookie. The attempt is bound to the browser and to the session that started it: finishing it in another browser, in a session opened afterwards or after signing out links nothing. When the provider answers, the subject is linked to the member **whatever its email**, with no check against the provider's domains, and the browser lands on `return_to`; only a member whose email domain is enforced to another provider is refused, landing on `/settings?error=sso_required`, and a person in none of the provider's [required groups](#required-groups), landing on `/settings?error=group_not_allowed`. Linking a subject that is already linked to the same member changes nothing. A disabled or unknown provider is `404`, and one the instance cannot reach `502 provider_unreachable`. Recorded as `identity.linked`. Starting needs a session that signed in in the last 15 minutes: an older one is refused `403 recent_sign_in_required` and the member signs in again first, so a session someone borrowed for an afternoon cannot add a way in of their own. A way in linked in a session that was recent when it was hijacked still outlives the member's password change: after a suspected takeover, review the member's identities (`GET /members/<member>/identities`) and unlink any that are not theirs.
- `DELETE /me/identities/<identity>` (a session only) unlinks an identity of the caller. An instance admin unlinks a member's with `DELETE /members/<member>/identities/<identity>` and lists them with `GET /members/<member>/identities`, for example to undo a wrong link. Recorded as `identity.unlinked`.
- **What goes with the last identity at a provider.** When no identity of the member remains at that provider, what it brought them is taken back in the same transaction: the groups they claimed there are forgotten, the grants and instance admin its [group mappings](#group-mappings) gave for those groups or to [every member](#every-member-of-the-provider) are removed (what its SCIM groups give stays, with what every member gets while they are in one, and the last active instance admin stays), and the sessions opened through the provider end. `identity.unlinked` records it in `after` as `group_claim_removed`, `access_revoked`, `kept_instance_admin` and `sessions_revoked`. Unlinking one of several identities at the same provider takes back nothing.
- **The last way in stays.** Unlinking an identity, or removing the password with `DELETE /me/password` (a session only, recorded as `password.removed`; [Access](access.md#your-own-settings) covers it), is refused `409 last_auth_method` when no other usable way in would remain. A usable way in is a password local login accepts for the member's email (while the instance has no address passkeys can be bound to, only if no passkey must [confirm it](access.md#confirming-a-password-with-a-passkey)), a [passkey](access.md#signing-in-with-a-passkey) while [passkeys](operations.md#experimental-features) and passkey sign-in are on and their email domain is not enforced, or an identity at an enabled provider that [enforcement](#sso-enforcement-and-local-login) does not refuse them: an identity at a disabled provider is listed but signs nobody in, so unlinking it is always allowed. A password local login or enforcement refuses is not removed while no usable way in would remain, since [`flagnetic admin unlock`](operations.md#break-glass-flagnetic-admin-unlock) makes it a way in again. A deactivated member signs in nowhere, so an instance admin may unlink their last identity. The identity of a provisioned member (one created through the provider's SCIM token) at that provider is the directory's: unlinking it is refused `409 member_provisioned`. The identity at the provider the member's email domain is [enforced](#sso-enforcement-and-local-login) to is their only way in: unlinking it is refused `409 provider_enforced` until the enforcement is lifted.

Where a link fails after the instance has identified its attempt, the browser lands on `/settings?error=<code>` (a state or completion token it cannot identify, or a provider disabled meanwhile, ends as a sign-in's failure does): `identity_linked` when the subject is linked to another member, `sso_required` when the member's email domain is enforced to another provider, `group_not_allowed` with the `provider` when the person is in none of its required groups, `attempt_mismatch` for a browser or session that did not start the link, `sso_failed` or `idp_error` as at sign-in.

## Re-authenticating through a provider

A member signed in proves again who they are through a provider they hold an identity at, which moves their session's [`authenticated_at`](access.md#re-authenticating) instead of opening a session. The browser opens `/sso/<slug>/start?intent=reauthenticate&return_to=<path>`, and the trip is a sign-in's with these differences:

- It starts only in a live session. Without one the browser lands on `/sign-in?error=attempt_mismatch` and never reaches the provider. The attempt is bound to the browser and to that session, as a link's is.
- The provider is asked to authenticate the person anew, whatever session they hold there: an OIDC provider with `prompt=login` and `max_age=0`, an OAuth2 one with `prompt=login`, a SAML one with `ForceAuthn`. An answer that says the person authenticated before the attempt started (`auth_time`, `AuthnInstant`), less two minutes of clock skew, is refused `sso_failed`. An answer that does not say when is accepted, so how strong the proof is depends on the provider honouring the request.
- **OAuth2** defines no request for a fresh sign-in and no answer that says when the person authenticated. A provider that does not know `prompt=login` ignores it and may send the person straight back, which then proves only that they are still signed in there.
- **GitHub** and **Yandex ID**, at a provider of their preset, are asked with what they document instead: GitHub with `prompt=select_account`, so the person chooses their account, Yandex ID with `force_confirm=yes`, so they choose it and confirm the access. Neither may ask for a password again.
- **Google** documents no `prompt=login`. It is asked with `prompt=select_account`, so the person chooses their account and Google may not ask for its password again.
- The subject must be an identity of the member signed in already. Another member's identity, or a subject linked to nobody, is refused `attempt_mismatch`, whatever its email: nothing is linked or provisioned, and no group mapping runs.
- `return_to` falls back to `/settings`, and a failure after the start lands on `/settings?error=<code>` where a link's does: `attempt_mismatch`, `sso_failed`, `idp_error`, `sso_required` with the `provider` when the member's email domain is enforced to another one, or `group_not_allowed` with the `provider` when the member is in none of its [required groups](#required-groups).

A re-authentication is recorded as `auth.reauthenticated` with its `method` and `provider`.

## SSO enforcement and local login

An instance admin sends the members of an email domain to one auth provider, and may switch passwords off for everybody, in the [auth settings](operations.md#signing-in-to-the-console). In the console that is **Auth settings**: the **Local login** switch, whose help text names `flagnetic admin unlock`, and the **Enforced domains** editor, which offers each domain the enabled providers name and, for a chosen domain, the providers that vouch for it, by name or by a mask. It offers no mask, since only a domain is enforced: enforce a subdomain that only a mask covers through the API.

| Setting | Default | Meaning |
|---|---|---|
| `sso_enforced_domains` | none | A list of `{domain, provider}`: an email in `domain` signs in through the provider whose slug is `provider`, and through nothing else. |
| `local_login_enabled` | true | Whether a password signs anybody in. |

- **What enforcement refuses.** For an email in an enforced domain, neither a password nor a [passkey](access.md#signing-in-with-a-passkey) is a way in: signing in with either, accepting an invitation by setting or creating one and completing a password reset are refused `403 sso_required`, with the enforced provider's slug in `provider`, and asking for a password reset by mail sends nothing (the answer is still `202`, so it tells nobody which emails exist). Signing in through another provider, or linking an identity at another provider, lands on `/sign-in?error=sso_required&provider=<slug>` (on `/settings` for a link). The domain is the email's whole domain after the `@`, compared without case: enforcing `example.com` does not enforce `sub.example.com`.
- **Local login off.** With `local_login_enabled` false, every password is refused `403 local_login_disabled`, at sign-in, invitation acceptance and reset completion, and no reset is mailed. An email in an enforced domain is still answered `sso_required`, which names where to go instead. [Passkeys](access.md#signing-in-with-a-passkey) go on signing members in, unless `passkey_sign_in_enabled` is off too, but accept no invitation then.
- **What a change must hold.** Each domain is named once, must be one its provider vouches for, by name or through a mask (the enforced domain itself is never a mask), and its provider must exist and be enabled; otherwise the change is refused `422 invalid_auth_settings`, naming the domain or provider at fault. An instance admin who switches local login off, or changes the enforced domains or switches passkey sign-in off while it is off, must be able to sign in under the new settings, with an identity at an enabled provider (when their own email domain is enforced, the provider it is enforced to) or with a passkey that passkey sign-in accepts for their email, so they do not lock themselves out: otherwise `422 identity_required`. A change to anything else is not judged by their ways in.
- **What it holds afterwards.** While a domain is enforced to it, a provider can be neither disabled nor deleted, nor edited so that it no longer vouches for that domain (`409 provider_in_use`, `used_by` naming `enforced domains`). While local login is off, the only enabled provider can be neither disabled nor deleted (`used_by` naming `only way in`). Neither a password, a passkey nor an identity at another provider counts as a way in for a member whose email is enforced, so [the last way in](#linking-and-unlinking-identities) a member keeps is their identity at the enforced provider.
- **The sign-in page.** `GET /auth/methods?email=<email>` answers `local_login_enabled` and, when the email's domain is enforced, `enforced_provider` (`{slug, display_name, kind, icon}`), the one way in to offer that email. `password_reset_available` is false while local login is off and for an enforced email. The console's sign-in page uses it: while the instance has enabled providers and local login is on, it asks for the email first, sends an email in an enforced domain to its provider and asks any other for its password. Beside the email it offers a [passkey](access.md#signing-in-with-a-passkey), where one signs members in, and a button with the name and the [icon](access.md#auth-providers) of each enabled provider. An invitation (`GET /auth/invitations/<secret>`) answers `password_allowed: false` whenever accepting it with a password would be refused, and, for an enforced email, its `enforced_provider`.
- **Sessions a change ends.** Switching local login or passkey sign-in off, or changing the enforced domains, ends in the same transaction every session the new settings would not let sign in: a password session of an email that can no longer use a password, a passkey session of one that can no longer use a passkey, and a session through another provider of an email enforced to one. The caller's own session is among them when it is one of these, so an instance admin who closes local login signs in again through their provider or with their passkey. Personal access tokens are no sign-in, so they keep working; revoke them separately. Disabling a provider ends every session it opened, whoever holds it.
- **Audit.** Each change is part of the settings recorded as `auth_settings.updated`, before and after, with `sessions_revoked` in the after when it ended any.

If the enforced provider breaks, or local login is off and no provider works, an operator restores password sign-in from the command line with [`flagnetic admin unlock`](operations.md#break-glass-flagnetic-admin-unlock).

## Sign-in errors

Every failure of a sign-in redirects to `/sign-in?error=<code>`; one of a [link](#linking-and-unlinking-identities) or a [re-authentication](#re-authenticating-through-a-provider) lands on `/settings?error=<code>` once the instance has identified its attempt, and on the sign-in page before that. A [test sign-in](#trying-a-sign-in-that-changes-nothing) answers the same codes in its result:

| Code | Meaning | What to do |
|---|---|---|
| `sso_failed` | The sign-in could not be verified: the state was unknown, used or expired, the token's signature, issuer, audience, expiry or nonce was wrong, the code exchange was refused (check the client secret), an OAuth2 provider's user info could not be read or held no subject, a SAML response failed one of the [checks above](#what-the-instance-checks-of-a-response) (not signed by the provider's certificate, another audience or destination, not an answer to the request, expired, replayed, wrapped), the provider could not be reached, it was disabled or its [experimental feature](#providers-that-are-experimental) switched off before the sign-in completed, or the attempt was gone when it was completed. | Try again. If it repeats, `POST …/test` the provider and read the server's log: a record `single sign-on failed` carries the cause. |
| `idp_error` | The identity provider refused the sign-in itself, for example the person denied access. At a provider of the [GitHub preset](#example-github), also: GitHub did not answer the person's addresses, organizations or teams. | Ask the identity provider's administrator. For GitHub, try again; if it repeats, read the server's log: a record `single sign-on failed` says which list failed and how. |
| `email_not_allowed` | The person is linked to no member and their email, which is in `email`, is outside the provider's domains: a personal address where the provider admits work ones. At a provider of the [Google preset](#example-google), also an address inside them whose Google account is personal or of another organization. The domains are not named, since anyone can open the page. | Sign in with a work account. Otherwise an instance admin adds the domain to the provider, or invites the person, who then joins with a password or a passkey: an invitation does not open this provider to an address outside its domains. |
| `group_not_allowed` | The provider, whose slug is in `provider`, [requires a group](#required-groups), and the person's groups claim names none of them, is missing or is not a list of strings. For a known member the failed sign-in is audited as `auth.sign_in_failed`. | Join one of the groups at the identity provider. If everybody is refused, check that it sends the groups claim. |
| `member_not_found` | No member matches the person: their email is in the provider's domains but (OIDC, OAuth2) unverified (at a provider of the Google preset, only for an account of a Workspace of its domains), linking by email is off, or provisioning is off; or the provider sent no email (at GitHub, the account has no verified address to take). At a provider of the [Yandex ID preset](#example-yandex-id) every email is unverified. | Verify the email at the provider, switch `link_by_email` or `auto_provision` on, or invite the person. |
| `member_deactivated` | The member was deactivated. The failure is audited as `auth.sign_in_failed`. | An instance admin may reactivate them. |
| `sso_required` | The person's email domain is enforced to another auth provider, whose slug is in `provider`. | Sign in through that provider. |
| `attempt_mismatch` | The browser completing the sign-in is not the one that started it. For a [re-authentication](#re-authenticating-through-a-provider), also: nobody is signed in, or the person at the provider is not the member signed in. | Start again in the same browser, with your own account at the provider. |
| `identity_linked` | Only when linking, on the settings page: the provider's subject is already linked to another member. | An instance admin unlinks it from that member, or the person links a different account at the provider. |

When several of them refuse a sign-in, `sso_required` is told before `group_not_allowed`, and that before `member_deactivated`, `email_not_allowed` and `member_not_found`: a person outside the required groups learns nothing about the members.

The console's sign-in page also shows three codes that no identity provider caused. They end a sign-in whose password was right while the page waited for the [passkey that confirms it](passkeys.md#confirming-a-password-with-a-passkey):

| Code | Meaning | What to do |
|---|---|---|
| `sign_in_expired` | The passkey did not follow within 5 minutes or five tries, or the member's password, status or passkeys changed, or passkeys were switched off meanwhile. | Start again with the password. |
| `local_login_disabled` | Local login was switched off meanwhile. | Sign in with a passkey alone or through an auth provider. |
| `sso_required` | The email's domain was enforced to an auth provider meanwhile, whose slug is in `provider`. | Sign in through that provider. |

## Audit and metrics

A first sign-in records `member.provisioned` or `identity.linked` (or both), and `member.invitation_accepted` for an invited member, the end of [a password their creator set](access.md#creating-a-member-with-a-password) `member.updated`, unlinking an identity `identity.unlinked`, the access the member's groups gave or took away as [group mappings](#group-mappings) record it, and every sign-in `auth.signed_in` with its `method` (`oidc`, `oauth2` or `saml`) and `provider`; a refused sign-in of a known member (one the subject is linked to, or one holding an email the provider vouches for) records `auth.sign_in_failed` with the `reason`: the member's status when it refuses them (`deactivated`, `invited`), `not_linked` for an active member when the provider does not link by email, or `group_not_allowed` for a member, whatever their status, in none of the provider's required groups.

`flagnetic_sso_sign_ins_total{kind,result}` counts sign-ins that ended, by `kind` (`oidc`, `oauth2` or `saml`, `unknown` when the sign-in failed before its provider was known) and `result`: `succeeded`, `linked` for a link that completed, `reauthenticated` for a re-authentication that did, or the code above.

A [test sign-in](#trying-a-sign-in-that-changes-nothing) is neither audited nor counted. The server's log has a record of each: `test sign-in completed`, with the `provider`, the `outcome` and the `code` of a refusal, or `test sign-in failed`.
