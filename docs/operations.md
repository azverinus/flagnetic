---
title: "Operations"
description: "Running the server, how changes reach SDKs across replicas, and what to watch."
---

# Operations

How to run Flagnetic in production: what it needs, how it starts and stops, how changes reach SDKs, and what to watch. [Installing Flagnetic](install.md) gets an instance running; every setting named here is listed in the [configuration reference](configuration.md).

## What it needs

- **PostgreSQL 16 or newer.** `serve` and `migrate` read the server version at start and refuse an older one with a message naming it. Flagnetic is tested on the oldest and the newest supported versions.
- **The `pg_trgm` extension.** The audit log's free-text search runs on a trigram index, and `migrate` creates the extension in the `public` schema when the database lacks it, which needs a role allowed to create extensions there (on most managed services, the default administrative role). Create it once beforehand (`CREATE EXTENSION pg_trgm WITH SCHEMA public;`, or another schema of your choice) to run migrations as a role without that right, or in a database without a `public` schema; Flagnetic uses it wherever it is. Do not create it in a schema Flagnetic migrates: an extension belongs to the whole database, and dropping the schema it is in removes the trigram index of every other Flagnetic schema in that database.
- **Synchronized clocks.** Every replica judges time by its own wall clock (expiry, leases, scheduled changes), so run NTP or your platform's time sync on every host. Coordination between replicas tolerates seconds of skew, not minutes.
- **A secret key.** `serve` refuses to start without `FLAGNETIC_SECRET_KEY`, or with one shorter than 32 bytes (exit code 2); see [The secret key](#the-secret-key).

Any number of replicas can run against one database; every replica serves every API and runs every background worker, and they coordinate only through PostgreSQL.

## Commands and exit codes

| Command | Does |
|---|---|
| `flagnetic serve` | Runs a replica. |
| `flagnetic migrate` | Applies pending migrations and exits. Safe to run again, and safe to run from several places at once. |
| `flagnetic admin bootstrap` | Creates the first instance admin and their API token; see [The first instance admin](#the-first-instance-admin). |
| `flagnetic admin unlock` | Turns local login and passkey sign-in back on, stops requiring passkeys, lifts every SSO-enforced domain and clears every lockout; see [Break-glass](#break-glass-flagnetic-admin-unlock). |
| `flagnetic admin reset-passkeys <email>` | Removes every passkey of a member who lost theirs; see [A lost passkey](#a-lost-passkey-flagnetic-admin-reset-passkeys). |
| `flagnetic hash-check` | Runs the [uniformity check](experiments.md#the-uniformity-check) offline on a list of unit IDs; needs neither a database nor a configuration. |
| `flagnetic healthcheck` | Asks the replica on the configured listen address whether it is ready; exits 0 when it is, 1 otherwise. |
| `flagnetic export` | Writes a project's document, YAML by default, to standard output or `--output`, over the API with `--token`, `--token-file` or `FLAGNETIC_TOKEN` at `--url` or `FLAGNETIC_URL` (default `http://localhost:8080`); needs neither a database nor a configuration. |
| `flagnetic import` | Creates a project from a document (the default mode, with `--project` as the new key and `--name`), or with `--mode merge` or `--mode replace` and `--project` applies it to an existing one; `--dry-run` answers what would change, `--if-match` refuses the import when the project moved since that `ETag`. The result is printed as indented JSON, each warning on standard error as `warning: <code> <pointer>: <detail>`. |
| `flagnetic import-firebase` | Merges a Firebase Remote Config template (`--file`, JSON, `-` for standard input) into the environment `--environment` of the project `--project`: a new flag is on there and off in the other environments, an existing flag keeps its other environments, prerequisites and overrides; `--unit-type` names the unit type percent rollouts bucket on (`anonymous` unless given), `--dry-run` answers what would change, `--if-match` refuses the import when the project moved since that `ETag`. The result is printed as indented JSON, each warning on standard error as `warning: <code> <pointer>: <detail>`. |
| `flagnetic version` | Prints the version. |

Exit codes: `0` success, `1` a runtime failure (PostgreSQL unreachable or too old, a migration failed, a port taken), `2` a usage or configuration error (an unknown command, a malformed or missing setting). A deploy that exits 2 will not get better by restarting. `healthcheck` is the exception: it exits 0 or 1 only, a refused configuration included, because container runtimes read any other code as something else than unhealthy.

## Migrations

By default `serve` applies pending migrations on start, so an upgrade is a redeploy. Replicas that start together take turns through a PostgreSQL lock, and each migration is applied once. The lock belongs to the schema, so instances that share a database in separate schemas never wait for each other's migrations.

Statements of a migration wait at most 5 seconds for a table lock (`lock_timeout`). A schema change queues behind every open reader of its table, and every query that arrives after it queues behind the change, so an unbounded wait would stall the replicas still serving until a long query, a dump or an idle transaction ended. A migration that times out fails (`flagnetic migrate` exits non-zero, a pre-upgrade job fails) and leaves the schema at the last migration that succeeded: end the long reader and run it again. An index built concurrently waits for every transaction open in the database, and one that gives up leaves an invalid index behind; the next run drops it and builds it again.

To run migrations as a separate step instead, for example as a job before the new version starts, run `flagnetic migrate` with the new version and start the replicas with `FLAGNETIC_AUTO_MIGRATE=false`.

With `FLAGNETIC_AUTO_MIGRATE=false`, `serve` compares the database's schema with the migrations the binary carries before it opens any port:

- **Behind** (the job has not run yet): `serve` refuses to start, exit code 1, naming both versions and `flagnetic migrate`. New code never meets an old schema.
- **Ahead** (a newer version migrated the database): `serve` starts and logs a warning naming both versions. 0.x does not promise that an older version works against a newer schema: to go back after an upgrade, restore the backup taken before it (see [Upgrades](upgrades.md)).
- **Equal**: `serve` starts without a word.

## The secret key

`FLAGNETIC_SECRET_KEY` is the instance's secret key: secrets the instance stores are sealed (encrypted) under it, and sessions are signed with it. It must be at least 32 bytes long; `serve` refuses a shorter one (exit code 2), since the keys it derives are no stronger than the key itself. Generate a long random value once, for example with `openssl rand -base64 32`, give every replica the same one, and keep it in your secret store.

**Keep the key for the life of the instance.** On its first start the instance stores a canary, a random value sealed under the key, and every replica opens it on every start. A replica given another key cannot open it and refuses to start, exit code 1, with a message naming `FLAGNETIC_SECRET_KEY`: a mistyped or rotated key stops the deploy instead of silently losing what the instance sealed. Start it again with the original key.

Each sealed secret is also bound to the row that holds it (an SMTP password to the instance's SMTP settings, a webhook secret to its subscription, and so on), so a value copied into another row does not open there. Values sealed by an earlier version carry no such binding and keep opening; each is sealed again, bound, the next time its row is stored with it: an edit of the SMTP settings, an auth provider or a sink, enabling a sink, or rotating a secret or a certificate. A SCIM token is never written again and keeps its earlier form until it expires or is revoked.

## The first instance admin

A fresh instance has no one who can sign in. `flagnetic admin bootstrap` creates the first instance admin, with a password and an API token, from the command line and the database's own configuration:

```sh
FLAGNETIC_ADMIN_PASSWORD='…' flagnetic admin bootstrap --email ops@example.com --name "Ops" --token-file /run/secrets/flagnetic-token --if-absent
```

- `--email` is required; `--name` defaults to the email's local part.
- The password is `FLAGNETIC_ADMIN_PASSWORD`. Without it, one is generated and printed once on standard error. A password you give must pass the password policy: 12 to 128 characters, not containing the part of the email before the `@` (in any case), and not on the list of common passwords; there are no rules about character classes. A password the policy refuses stops the command with exit code 2, naming the rule (`weak_password (length)`, `(email)` or `(common)`), before anything is created.
- The API token carries every scope and does not expire: whoever runs the command holds the database's credentials already. It is printed on standard output when that is a terminal, or written to `--token-file` instead, so a provisioning script can pick it up without it reaching a log. Without `--token-file`, a standard output that is a pipe or a regular file is refused with exit code 2 before anything is created, since the token would land in whatever reads it. The file is created new, with mode 0600, before anything else: a path that exists or cannot be created stops the command (exit code 1) with nothing created, and the token is then never printed. With `--if-absent` on an instance that has an instance admin, the file is not touched.
- Once an instance admin exists, bootstrap is refused with exit code 1, so it never adds a second one by accident. With `--if-absent` that is a success that does nothing (exit 0), which makes provisioning safe to rerun.
- Two bootstraps running at once cannot both succeed. Both changes are recorded in the audit log with the CLI as their actor.
- The schema must be migrated first (`flagnetic migrate`, or a replica started once).

Two more commands work the same way, for a second instance admin or one who lost their way in:

- `flagnetic admin create --email <email> [--name <name>]` adds an active instance admin with a password: `FLAGNETIC_ADMIN_PASSWORD` under the same policy, or one generated and printed once on standard error, as bootstrap does. An email the instance already holds is refused (exit code 1).
- `flagnetic admin promote --email <email>` makes an existing active member an instance admin; for one who already is, it does nothing. An unknown email, or a member who is invited or deactivated, is refused (exit code 1).

Both are recorded in the audit log with the CLI as their actor.

### Break-glass: `flagnetic admin unlock`

When nobody can sign in, because the auth provider an email domain is [enforced](sso.md#sso-enforcement-and-local-login) to is broken, or local login is off and no provider works, or a passkey is required that members cannot register, or a lockout holds the email that matters, an operator with the database's credentials restores password sign-in:

```sh
flagnetic admin unlock
```

- In one transaction it turns local login and [passkey sign-in](access.md#signing-in-with-a-passkey) on, sets `passkey_required` to `off`, lifts every enforced domain, and clears every lockout and failure count: those of emails, of known sources and of addresses. Auth providers, identities, passwords, passkeys, sessions and [experimental features](#experimental-features) are left as they are, so a member who holds a passkey still [confirms their password](access.md#confirming-a-password-with-a-passkey) with it.
- Every replica applies it within a second, as any change to the auth settings.
- It is recorded in the instance audit log as `auth_settings.unlocked` with the CLI as its actor, the settings before and after, and how many lockouts it cleared.
- It prints what it did on standard error, and takes no arguments (exit code 2 otherwise). Running it again does no harm.

Instance admins are not exempt from enforcement, so this command, not an exemption, is the way back in. Fix or replace the provider, then enforce the domains again in the auth settings.

### A lost passkey: `flagnetic admin reset-passkeys`

A member who holds a passkey cannot sign in with their password alone. When they lost it, an instance admin [removes it](access.md#passkeys). When the instance admin is the one who lost it, or the instance lost the `FLAGNETIC_BASE_URL` its passkeys are bound to, an operator with the database's credentials removes them:

```sh
flagnetic admin reset-passkeys ada@example.com
```

- It removes every passkey of the member with that email, whatever its case, and prints how many there were on standard error. Their password then signs them in; where `passkey_required` covers them, they register a new passkey as they do.
- It works on the database alone, also while passkeys are [switched off](#experimental-features) or `FLAGNETIC_BASE_URL` is not set. Without that address run `flagnetic admin unlock` too if passkeys are required, since nobody can register one there.
- Each passkey is recorded in the instance audit log as `passkey.removed` with the CLI as its actor. The member is not mailed.
- An email no member has exits 1, a wrong command line 2.

Moving the instance to another host ends every passkey at once; [Moving to another address](passkeys.md#moving-to-another-address) has the steps.

## Signing in to the console

Members sign in with their email and password, with a [passkey](passkeys.md) alone (once passkeys, an [experimental feature](#experimental-features), are switched on), or through an [auth provider](sso.md). A sign-in opens a session held by the server and referred to by a cookie (`HttpOnly; SameSite=Lax`), signed under the secret key. The cookie is `Secure` and named `__Host-flagnetic_session` wherever cookies can be Secure, so a browser refuses one that a sibling subdomain or a plain-HTTP page sets, and the server reads no other name there; on localhost over plain HTTP, or with `FLAGNETIC_INSECURE_COOKIES`, it is `flagnetic_session`. After an upgrade that first sets the prefixed name, members sign in once more. A session ends at sign-out, after 24 hours without a request, or 30 days after it opened (the defaults; see below); a request with its cookie is then answered `401 session_expired` and the cookie is cleared.

An instance admin changes the instance's auth settings at runtime (`/instance/auth-settings`, from a signed-in session: an API token is refused `403 session_required`); they live in the database, not in the configuration:

| Setting | Default | Meaning |
|---|---|---|
| `session_idle_timeout_seconds` | 86400 (a day) | A session ends this long after its last request. A console screen left open holds a change stream, but the stream's periodic checks are not requests: it does not keep the session alive, and closes once the session idles out. |
| `session_absolute_timeout_seconds` | 2592000 (30 days) | A session ends this long after it opened, however much it is used. |
| `token_max_lifetime_seconds` | 31536000 (365 days) | The furthest ahead an API token may expire. |
| `token_expiry_required` | false | Whether an API token must be created with an expiry. |
| `password_min_length` | 12 | The fewest characters a password chosen from now on has; never below 12. |
| `self_service_password_reset` | true | Whether a member can ask for a password reset by mail ([Access](access.md#asking-for-a-password-reset-by-mail)); it also takes an SMTP server. An instance admin can issue a password reset whatever this says. |
| `local_login_enabled` | true | Whether a password signs anybody in; see [SSO enforcement](sso.md#sso-enforcement-and-local-login). |
| `passkey_sign_in_enabled` | true | Whether a [passkey](access.md#signing-in-with-a-passkey) alone signs its member in. Off, it ends the sessions opened by passkey; passkeys still [re-authenticate](access.md#re-authenticating). It does nothing while passkeys are [switched off](#experimental-features). A change that leaves it out keeps its value. |
| `passkey_required` | `off` | Of whom a passkey is required [with their password](access.md#confirming-a-password-with-a-passkey): `off` for nobody, `instance_admins` or `everyone`. A covered member who holds none registers one at their next sign-in with a password; sessions already open stay. Whoever requires it must hold one (`422 passkey_required_for_caller`), and the instance an address passkeys can be bound to (`422 base_url_required`); both are judged when this setting changes. While passkeys are [switched off](#experimental-features) it asks nobody and cannot be changed (`403 experimental_feature_disabled`). A change that leaves it out keeps its value. |
| `sso_enforced_domains` | none | Email domains whose members sign in only through their auth provider; see [SSO enforcement](sso.md#sso-enforcement-and-local-login). |

Durations are whole seconds from a minute to ten years, and the idle timeout is at most the absolute one. Every replica applies a change within a second: each keeps a copy of the settings and drops it when PostgreSQL notifies it of a change, and reads the settings from PostgreSQL on every use while its listener is down (`flagnetic_listener_up{channel="auth_settings"}` at 0). Live sessions are judged by the timeouts in force, so lowering one signs out every session already past it; raising the absolute timeout never lengthens a session opened under a lower one. Each change is recorded in the instance audit log as `auth_settings.updated`, with the settings before and after.

In the console, an instance admin edits them under **Auth settings** in the instance navigation, each duration entered in minutes, hours, days or seconds. The two passkey settings are on a card of their own, marked *Experimental*, which is there only while passkeys are [switched on](#experimental-features); saving the others without it leaves both as they are. On an instance with no address passkeys can be bound to, the card says so, and only lets a requirement set before be lifted. An instance admin who requires a passkey of themselves and holds none is shown where to add one, and then saves again.

- The cookie is `Secure` whenever the console is reached over HTTPS, and also over plain HTTP unless the host is `localhost` (or a loopback address), where browsers accept it without TLS. To try Flagnetic over plain HTTP on another host, set `FLAGNETIC_INSECURE_COOKIES=true`; never do so on a network you do not trust.
- Sign-in accepts only a JSON body (`415 unsupported_media_type` otherwise), which a form on another site cannot send, so no page elsewhere can sign a visitor in as a member of its choosing.
- A request signed in by the cookie, a read as much as a write, is refused (`403 cross_origin`) when the browser says it comes from another site, so a page elsewhere can neither act as a signed-in member nor read what the console shows them. Requests with an API token are not checked: a browser never sends one by itself.

Guessing passwords is slow, and cannot exhaust a replica:

- **Lockout.** Five consecutive failed sign-ins on one email lock it for a minute; each further failure after a lock ends locks it twice as long, up to an hour. A locked email is answered `429 locked` with `retry_after` (and `Retry-After`) in seconds, even with the right password. Unknown emails lock exactly like known ones, so the answer tells nobody which emails exist. A successful sign-in clears the count. Every replica honours a lockout another recorded: the counts live in PostgreSQL.
- **Known sources.** Anyone can lock an email by guessing at it, so the lock does not hold against the member's known sources: the sources (as the throttle counts them) the member signed in from, or accepted their invitation from, within the last 30 days. Failures on the email from a known source are counted apart, for that source alone, and lock it on the same schedule; they neither count towards the email's lock nor clear it. A stranger locking an instance admin's email therefore keeps them out only of the places they have not signed in from lately. An email no member has knows no source, so it locks the same everywhere.
- **Throttle.** A hundred failed attempts from one source within fifteen minutes refuse it, `429 rate_limited` with `Retry-After`, until those fifteen minutes end. A source is an IPv4 address, or an IPv6 address with the rest of its /64. Behind a proxy, list it in `FLAGNETIC_TRUSTED_PROXIES`, or every member shares the proxy's address.
- Each attempt is counted as a failure before its password is checked and taken back when it was right, could not be checked, or was refused as locked or throttled, so attempts made at once cannot all slip past the count and only checked passwords count.
- **Hashing bound.** Checking a password takes 64 MiB of memory for about a tenth of a second. Each replica checks at most `FLAGNETIC_PASSWORD_HASH_CONCURRENCY` (default 4) at once; a sign-in that waits more than 2 seconds for its turn is answered `503 busy` with `Retry-After`, and is not counted as a failure. Locked, throttled and oversized attempts are refused before they wait for a turn, and the request body of an operation that checks a password is limited to 8 KiB (`413 request_too_large`). Raise the bound only with the memory to match: each slot needs 64 MiB on top of the replica's own.
- Sign-ins, sign-outs, failures (with their reason) and lockouts of members are recorded in the instance audit log; attempts on emails no member has are not.

A member sees every device they are signed in on, with its address, browser, when it was last used and when they last proved there who they are (`authenticated_at`; see [Re-authenticating](access.md#re-authenticating)), and signs out one of them, every other one, or all (`/me/sessions`). An instance admin does the same for any member (`/members/{member}/sessions`, one device at `/members/{member}/sessions/{session}`), to answer an incident. Only a session can sign its own member out, through either route: an API token is refused `403 session_required`, so a leaked token, an instance admin's included, cannot lock its owner out. Every revocation is recorded in the instance audit log as `session.revoked`, naming the sessions it ended.

An instance admin manages the instance's members under `/members`, which lists them by email, filtered by `q` (text in the email or the display name) and `status` (`invited`, `active`, `deactivated`; up to 50 by repeating the parameter, any of them): edits a member's name and email (a changed email ends the member's open invitations and password resets, whose links were made for the old address), makes them instance admin or not, and offboards them. Deactivating a member revokes every session and personal access token they hold, and ends their open invitations and password resets, in the same transaction; project tokens they created belong to their projects and keep working. Reactivating makes the member active again when they hold a way to sign in, a password, a passkey while [passkey sign-in](access.md#signing-in-with-a-passkey) takes it, or an identity at an enabled [auth provider](sso.md#linking-and-unlinking-identities), and invited otherwise; nothing their deactivation revoked comes back. The instance's last active instance admin can be neither deactivated nor demoted (`409 last_instance_admin`), so the instance is never left without one. An instance admin an auth provider's [group mapping](sso.md#group-mappings) made cannot be demoted by hand (`409 sso_sourced`): the provider takes it away when the member leaves the group. Each change is recorded in the instance audit log (`member.updated`, `member.promoted`, `member.demoted`, `member.deactivated` with how many sessions and tokens it revoked, `member.reactivated`).

An instance admin invites someone by email (`POST /members`, optionally with a role in a project) and is shown a one-time link to pass on, unless the instance has an SMTP server and `FLAGNETIC_BASE_URL` is set, and so mails the link to the person instead (see [Inviting with mail](access.md#inviting-with-mail)); a member holding `grant.manage` in a project invites someone to it the same way (see [Inviting to a project](access.md#inviting-to-a-project)): `FLAGNETIC_BASE_URL` (or, when unset, the origin the request came to) followed by `/invitations/<secret>`. Opening it, the invited person sets their first password, under the password policy, and is signed in, or [creates a passkey](access.md#signing-in-with-a-passkey) instead, or signs in through an [auth provider](sso.md#accepting-an-invitation-through-a-provider) vouching for their email, which needs no password. A link works once and for seven days; reissuing one (`POST /members/{member}/invitation`) kills the earlier link, and so does deactivating the member. Reactivating a member who holds no way to sign in invites them again, with a fresh link in the answer, or mailed. The secret is stored only as its SHA-256 and never written to a log line: requests carrying it are logged with the route's pattern, `/api/v1/auth/invitations/{secret}`, as their path. Accepting counts against the address throttle like a failed sign-in until the secret proves to open an invitation, so an address hammering acceptance is throttled together with its sign-ins; a secret of 32 random bytes cannot be guessed in any case. Invitations, reissues and acceptances are recorded in the instance audit log (`member.invited`, `member.invitation_reissued`, `member.invitation_accepted`); those of a project are in its own log too. Whoever invites may set a password instead, and the person signs in at once, with no link (see [Creating a member with a password](access.md#creating-a-member-with-a-password)).

In the console, an instance admin does all of this under **Members** in the instance navigation: the list finds members by name or email and filters them by one or more statuses, and each member's page holds the changes above in its **More actions** menu and, as the tabs **Sessions**, **API tokens** and **Sign-in methods**, the member's sessions, to revoke one at a time or all at once, and personal access tokens, to revoke, and their [passkeys](access.md#passkeys), to remove, with their linked identities. A link an invitation, a reissue or a reactivation issues is shown once, in a dialog that stays until the instance admin says they stored it. The invited person opens the link in the console, sees whose invitation it is (the email masked), and sets their password there.

Every replica runs the auth retention worker once an hour. It deletes ended sessions (revoked, or past the idle or absolute timeout in force), an email's failed sign-ins a day after the last one once no lock holds it (those from a known source too), a source's failures once its fifteen-minute window is over, a member's known source 30 days after they last signed in from it, invitations used, replaced or expired more than 30 days ago, except each member's latest, password resets used, ended or expired more than 30 days ago, exchanges with a [passkey](access.md#passkeys) and [pending sign-ins](access.md#confirming-a-password-with-a-passkey) nobody finished within their 5 minutes, and the results of [test sign-ins](sso.md#trying-a-sign-in-that-changes-nothing) after their ten, a thousand rows per transaction until nothing is left. Each batch runs under an advisory lock, so one replica purges at a time; a replica that finds another purging leaves the rest of its round to it.

Every replica runs the `saml_metadata_refresh` worker once an hour. It reads again the metadata of each enabled SAML auth provider whose metadata comes from a URL and was read a day ago, one replica at a time under an advisory lock, and applies new certificates that keep one the provider trusts, refuses a changed entity ID or a certificate set that shares none with the trusted one, and logs a fetch that failed; see [Refreshing the metadata](sso.md#refreshing-the-metadata).

Every replica also runs the `token_last_use` worker once a minute. A replica gathers in memory when and from where each API token it authenticates was used, and the worker writes the latest use of each, at most one per token a minute across replicas. A replica that stops loses at most its last minute of uses; a write that fails is dropped and the token's next use is recorded instead. See [Access](access.md) for API tokens themselves.

## Experimental features

An experimental feature is a part of Flagnetic that has not been proven on real deployments yet. It is off until an instance admin switches it on, after an upgrade too, and the [compatibility promise](compatibility.md) does not cover it.

| Feature | What it switches |
|---|---|
| `passkeys` | [Passkeys](passkeys.md): signing in with one, confirming a password with one, and requiring them (`passkey_required`). |
| `github` | Auth providers of the [GitHub](sso.md#example-github) preset. |
| `google` | Auth providers of the [Google](sso.md#example-google) preset. An OIDC provider set up by hand with Google's issuer is not among them. |
| `yandex` | Auth providers of the [Yandex ID](sso.md#example-yandex-id) preset. |
| `oauth2` | Auth providers of the kind [`oauth2`](sso.md#setting-up-an-oauth2-provider) without a preset. |

In the console, an instance admin switches them under **Experimental features** in the instance navigation. Switching one off asks first, and says how many members use it and how many of them are left without a way in. The passkeys of a member, in their personal settings and on their page, and the passkey settings under **Auth settings** carry the badge *Experimental*, and are not shown while passkeys are off. The [auth providers](sso.md#providers-that-are-experimental) of a feature carry it too, and one added before stays in the list while its feature is off.

`GET /instance/experimental-features` lists them for an instance admin: whether each is on, how many `members` hold a way in that belongs to it (a passkey, or an identity at one of its auth providers), and how many active ones have no usable way in without it (`members_without_other_way_in`). `GET /me` names those that are on to every caller, in `experimental_features`. Only a signed-in session switches one; an API token is refused `403 session_required`:

```sh
curl -c cookies -H 'Content-Type: application/json' https://flags.example.com/api/v1/auth/sign-in \
  -d '{"email": "ada@example.com", "password": "..."}'
curl -b cookies -X PUT -H 'Content-Type: application/json' \
  https://flags.example.com/api/v1/instance/experimental-features/passkeys -d '{"enabled": true}'
rm cookies
```

- **Off**, the auth providers of a feature are [treated as disabled](sso.md#providers-that-are-experimental): they sign nobody in and cannot be created, edited, enabled or tested (`403 experimental_feature_disabled`). They can still be read, disabled and deleted, and keep their `enabled` and their members' identities.
- **Off**, passkeys are neither offered nor accepted. Members who hold one sign in and [re-authenticate](access.md#re-authenticating) with their password alone, and a sign-in waiting for a passkey has expired. The passkeys are kept, as are `passkey_sign_in_enabled` and `passkey_required`, and an instance admin can still list and remove a member's.
- **Switching off** ends, in the same transaction, the sessions the feature opened, the caller's own included. It is refused `422 identity_required` to an instance admin who would have no usable way in left, and `409 provider_in_use` where disabling the feature's auth providers would be: an [enforced domain](sso.md#sso-enforcement-and-local-login) is sent to one of them (`used_by` naming `enforced domains`), or local login is off and no other provider works (`only way in`). Switching `passkeys` off makes a password enough again, so it takes a [recent sign-in](access.md#re-authenticating) (`403 reauthentication_required`). Look at `members_without_other_way_in` first: those members need a [password reset](access.md#resetting-a-members-password), which works only while local login is on.
- **Switching on** puts what was kept to use again. An enabled auth provider signs its people in as the members they were; one that was disabled stays so. With `passkeys`, whoever holds a passkey is asked for it with their password, and so is whoever `passkey_required` covers. When it is not `off`, or any member holds a passkey, the instance needs an address passkeys can be bound to (`422 base_url_required`). Sessions stay open, but those of members who hold a passkey no longer count as a [recent sign-in](access.md#re-authenticating): a password alone may have opened them, so removing a passkey asks for the passkey first.
- Every replica applies a switch within a second, as any change to the auth settings. It is recorded in the instance audit log as `experimental_feature.enabled` or `experimental_feature.disabled`, with `sessions_revoked` when it ended any; the value a feature has already changes and records nothing.

## The console

The binary serves the web console at every path the APIs and probes do not own, so `https://flags.example.com/projects/checkout` loads the console, which then renders that page. Its files are built into the binary: there is nothing to deploy beside it. Files under `/assets/` carry a hash of their content in their name and are cached for a year; the page itself is never cached, so a new release reaches every browser on its next page load. Every answer of the console carries a content security policy that lets it load scripts, styles, fonts and images from its own origin only (images also as `data:` URIs) and call no other origin; inline styles are allowed, inline scripts are not.

The console is in English and Russian. It shows the language the member chose in their personal settings, which is kept with the member, so it follows them to every browser, and remembered in the browser for the sign-in page. A member who chose none sees the first of the browser's languages the console offers, else `FLAGNETIC_DEFAULT_LOCALE`.

## Probes

| Path | Answers | Use it for |
|---|---|---|
| `/healthz` | `200 {"status":"ok"}` while the process runs. | Liveness: restart a replica that no longer answers. |
| `/readyz` | `200 {"status":"ok"}` when PostgreSQL answers a ping within 2 seconds; `503 {"status":"unavailable"}` when it does not (logged at warn); `503 {"status":"draining"}` once the replica has been told to stop. | Readiness: route requests only to ready replicas. |

Both are served on the public listener (`FLAGNETIC_LISTEN_ADDR`). A notification listener that is down does not make a replica unready: it still serves, and the metrics and the log report the listener. In a container image without a shell, `flagnetic healthcheck` checks `/readyz` itself.

## Behind a reverse proxy

By default the client of a request is its TCP peer, and `X-Forwarded-For` and `X-Forwarded-Proto` are ignored, so a client cannot choose the address rate limits, sessions and audit entries see. Behind a load balancer or a reverse proxy, list the proxies in `FLAGNETIC_TRUSTED_PROXIES` (CIDR prefixes or single addresses, comma-separated). For a request from a listed proxy, `X-Forwarded-For` is read from the right, where each proxy appended the address it received the request from, and the first address that is not a listed proxy is the client; an entry that is not an address (some proxies write `unknown`) is skipped. The scheme is taken from the rightmost `X-Forwarded-Proto` entry when it is `http` or `https`. List only proxies you control: a listed address is believed about whoever it says the client is. When a request carries `X-Forwarded-For` from a peer that is not listed, the replica logs one warning, `X-Forwarded-For from a peer that is not a trusted proxy`, naming the peer: behind an Ingress or a Gateway it means the proxy's address is missing from the list, and every client is seen with it. On Kubernetes see [Routes](kubernetes.md#routes).

Set `FLAGNETIC_BASE_URL` to the URL members open the console at, such as `https://flags.example.com`. Its scheme decides whether the session cookie is `Secure`, whatever the proxy forwards, and its origin is trusted for the console's requests even when the proxy rewrites `Host`. Without it, each request's own scheme (from `X-Forwarded-Proto` of a trusted proxy) and host are used.

What a proxy in front must do for the ruleset stream, with an nginx configuration, is in [TLS and a reverse proxy](install.md#tls-and-a-reverse-proxy).

## HTTP limits

The public listener bounds what one client can hold:

| Setting | Default | Bound |
|---|---|---|
| `FLAGNETIC_HTTP_READ_HEADER_TIMEOUT` | `10s` | Time to send the request headers. |
| `FLAGNETIC_HTTP_BODY_READ_TIMEOUT` | `30s` | Time to send the request body; a body still arriving is answered 408. Long-lived streams are excepted. |
| `FLAGNETIC_HTTP_WRITE_TIMEOUT` | `30s` | Time a client may take to accept each chunk of a response or each frame of a stream; a client that stops reading is dropped after it. It bounds a stalled reader, not the length of a response or of a stream. |
| `FLAGNETIC_HTTP_IDLE_TIMEOUT` | `120s` | Time a keep-alive connection may stay idle. |
| `FLAGNETIC_HTTP_MAX_BODY_BYTES` | `1048576` | Size of a request body; a larger one is answered 413. The few routes that take larger bodies declare their own limit, such as the uniformity check's 50 MiB. |

The time to write a whole response is not bounded, which would cut off streams and large downloads; each write is, so a client that stops reading ends its request within `FLAGNETIC_HTTP_WRITE_TIMEOUT` instead of holding a goroutine and what it holds. A proxy in front may add its own bound. A proxy in front must not buffer the [ruleset stream](sdks/stream.md) or the management change stream and must allow them a read timeout above their 15-second heartbeat; see [TLS and a reverse proxy](install.md#tls-and-a-reverse-proxy).

### Control characters

PostgreSQL stores no U+0000, and no name, note or value means anything with a control character in it, so the management and SCIM APIs refuse any text that holds one other than a tab, a line feed or a carriage return. A JSON body with such a text, in a string or in a member name, is `422 invalid_character` with a violation per text, its `pointer` naming it; a path, query parameter or cursor that holds one is `400 invalid_request`. A SCIM request that holds one is `400 invalidValue`. A JSON body is checked whatever `Content-Type` it is sent with. A project document in YAML is `422 invalid_document` with the same violations.

## Delivery across replicas

Any replica serves any SDK: it can download its environment's [ruleset](sdks/ruleset.md) from one replica, hold its [ruleset stream](sdks/stream.md) on another and post [events](sdks/events.md) to a third, so a load balancer needs no sticky sessions. Replicas share nothing but PostgreSQL. Each keeps two caches in memory and learns through PostgreSQL notifications when what they hold changed:

- **Rulesets**, each environment's document by version, built from PostgreSQL once per environment however many SDKs ask at the same moment. Remote evaluation evaluates against the same document. A change is notified when its transaction commits, with the environment and its new version; every replica then builds the new document and offers its version to the ruleset streams it holds. A replica that took a write serves it at once, without waiting for its own notification.
- **SDK keys**, each key the replica has accepted, by the hash of its value. A key's revocation, rotation, a change of its allowed origins and the deletion of its environment or project are notified, and every replica drops the key; an unknown key is never cached. A rotated key's expiry is judged on every request, with no notification needed.

Deleting an environment drops its cached ruleset, ends its ruleset streams at their next heartbeat (their key is gone with it) and removes its series of `flagnetic_ruleset_propagation_seconds`.

### Notification listeners

Each replica holds one PostgreSQL connection per channel, outside its pool, for `LISTEN`. Each listener checks itself every 10 seconds by sending itself a notification, so a connection that went silent without failing (through a pooler in transaction mode, or a half-dead network path) counts as down too. `flagnetic_listener_up{channel}` tells which are up.

| Channel | Carries | While it is down |
|---|---|---|
| `rulesets` | every change to an environment's ruleset, and the deletion of an environment | The replica caches no ruleset: it builds one from PostgreSQL for the ruleset requests and remote evaluations it answers (`flagnetic_ruleset_materializations_total` grows with them), never answering from a build that began before the request did. An environment has at most two builds at a time, one running and one queued behind it that every request arriving meanwhile shares, so a slow database is not hit by a build per request. The streams it holds hear no notification of a change made through another replica, so each environment is rebuilt once per 15 seconds while a stream asks (the heartbeat interval) and a change reaches its SDKs within a heartbeat or two; the [declared propagation time](#propagation) does not hold for them. A pooler in transaction or statement mode keeps this listener down for good: connect directly or through a pooler in session mode ([Poolers in session mode only](install.md#poolers-in-session-mode-only)). |
| `sdk_keys` | every change that ends or restricts an SDK key | The replica caches no key and reads every SDK request's key from PostgreSQL, so a revocation still applies at once. |
| `auth_settings` | changes to the instance's auth settings | The replica reads the settings from PostgreSQL on every use (see [Signing in to the console](#signing-in-to-the-console)). |
| `smtp_settings` | changes to the instance's SMTP server | The replica reads the settings from PostgreSQL for every mail it sends (see [Mail](mail.md#configuring-the-smtp-server)). |
| `flagnetic_management_change` | every audit entry of a project, for the management change streams (`GET /api/v1/projects/{project}/stream`) | The change streams the replica holds hear of nothing; once it listens again, each is told to refetch, so the console reloads what it shows. |

A listener that is down never serves stale data, only slower. When a listener connects again, the replica starts afresh: the `rulesets` listener drops every ruleset it holds, takes the versions PostgreSQL holds as the newest (even when older than versions it saw before, as after a failover that lost recent writes), and tells every stream it holds of the current version. Ruleset versions come from the clock of the replica that commits a change, so the first change after a failover or a restore is numbered above every version handed out before it, and every SDK accepts it.

### Propagation

The declared propagation time of a server SDK, from the commit of a change until the SDK holds the new ruleset, is at most 2 seconds at the 99th percentile with the ruleset stream, whichever replicas the writer and the SDK use, as long as the `rulesets` listener of the replica holding the ruleset stream is up; without the ruleset stream, at most the SDK's safety poll, 30 seconds for the Go SDK (see [Propagation](sdks/stream.md#propagation)).

`flagnetic_ruleset_propagation_seconds` measures the server's part, from the commit (by the clock of the replica that committed it) to each replica's first ruleset or evaluation answer carrying the version; the SDK's download comes on top. Watch its 99th percentile, for example:

```promql
histogram_quantile(0.99, sum by (le) (rate(flagnetic_ruleset_propagation_seconds_bucket[5m])))
```

Above a second or two for minutes, it points at a `rulesets` listener that is down, a database slow to build rulesets, or replica clocks out of step.

## Performance

Flagnetic measures the SDK API's latency under load on every nightly run, on the server's release pull request and on pull requests and pushes to `main` that touch what answers an SDK: two replicas of the real binary on one PostgreSQL 18, a project of 1,000 flags, and requests sent on a schedule fixed before the run. The generator is an open model: a request is sent at its scheduled time whether or not earlier ones were answered, and its latency is measured from that scheduled time, so a slow server cannot hide the queue behind it. Each scenario runs after a 5-second warm-up that is not counted.

| Scenario | What is sent | Shape | p99 target |
|---|---|---|---|
| `evaluate` | Remote evaluation with a client key: the context of one unit, answered the served value of all 1,000 flags | 100 requests per second for 30 seconds, over both replicas | 1,000 ms |
| `ruleset` | The ruleset with a server key, alternately a full `200` and a revalidation with `If-None-Match` answered `304` | 100 per second for 30 seconds | 500 ms |
| `events` | A batch of five events from a server key: three evaluation summaries of 20 rows and two exposures of a running experiment | 100 batches per second for 30 seconds | 1,000 ms |
| `stream` | 500 ruleset streams held open across both replicas by a server key; one configuration change made through replica A, ten times; the time from the commit to the frame announcing it, for every stream | 500 subscribers, 10 changes | 3,000 ms |

The targets are the ceilings the gate fails at, which are deliberately generous: a hosted runner varies by several percent from run to run and by more between machines, so the gate catches a regression of a multiple, not of a few percent. A run also fails when more than 0.1% of the samples fail. A quiet instance answers far faster (on a laptop the same run measures a p99 of a few milliseconds for the first three scenarios and about 50 ms for the stream), and the rates, durations and ceilings are in `e2e/load/profile.json`.

The CI job runs on a GitHub-hosted `ubuntu-latest` runner (the standard 4-vCPU, 16 GB Linux runner), with the replicas, the database and the generator on the same machine and the SDK API's [rate limits](#rate-limits-on-the-sdk-api) off, so that they do not shape the result. Its numbers go to the job summary of every run.

To run it on your own machine, with Docker (a throwaway PostgreSQL is started) and Go:

```bash
task load
task load -- --scenario evaluate --report-only
```

`--scenario` takes a comma-separated list of scenarios, `--profile` a profile file of your own with other rates and ceilings, and `--report-only` prints the numbers without failing on a ceiling. `task load` always starts a throwaway PostgreSQL; to use a test database of your own, set `DATABASE_URL` and run `.github/scripts/load.sh` with the same flags. The run migrates and seeds whatever database it names.

## What a client key still learns

A client key ships inside apps and browsers, where anyone can read it, so it never receives a ruleset and its [remote evaluation](sdks/evaluate.md) answers never say which rule, segment or prerequisite produced a value (see [What a key learns](sdks/compatibility.md#what-a-key-learns)). A private segment's conditions and members never leave the server. Whoever holds a client key can still learn:

- **The served values.** A client key may post any context, so posting contexts that differ in one attribute shows whether that attribute changes a flag's value, and a value that a rule on a private segment decides tells whether the posted unit is in that segment.
- **An experiment block** on a value an experiment rule assigned, even behind a private segment: it tells that the context is in the experiment.
- **An override that leads a unit into a running experiment**: the answer keeps reason `override` and the experiment block's `override`, which tell that the unit has an override on that flag. Any other override is answered `targeting_match`.
- **The environment's flags**: the key, type and served variation of every flag, the environment's key and its ruleset version, which moves on with every change.
- **Which exposures and aliases are accepted**: an exposure or alias is accepted or refused, so by trying a client key can still find the declared unit types, and the unit type and variations of an experiment it already knows the key of.
- **The experiment block's salts and buckets**: with them, a client key can recover an experiment's traffic allocation and weights by bisecting unit IDs against its own bucket calculation, and so the allocation's exact shares.

A client key can also **write**. It posts [exposures](experiments.md#exposures), and the server checks that an exposure names a started experiment, its unit type, a variation the experiment weighs and its flag, but never recomputes the unit's assignment, so an exposure from a client key is untrusted. Whoever holds the key can post exposures for any unit and any weighed variation at the rate limit below, which skews an experiment's shares, can raise or mask its sample-ratio alert, and, with a backdated `occurred_at` inside the retention window, replaces a unit's real first exposure and turns it into a conflict. Do not take an experiment's decision from exposures a client key alone vouches for when someone has reason to forge them: send them from a server key.

Nothing short of contexts a client cannot choose closes the first, so do not use a flag served to a client key to keep a secret: keep values that must not leak, and targeting that must not be probed, behind a server key.

## Rate limits on the SDK API

Every operation of the SDK API (`/sdk/v1`) is limited per SDK key, so one misbehaving app cannot exhaust a replica. A client key ships in many apps at once, so its requests are counted per key and client IP; a server key's per key, whatever the IP. A client IP is an IPv4 address, or an IPv6 address together with the rest of its /64, which one subscriber usually holds whole and could otherwise rotate through to escape every limit. Requests are counted in fixed one-minute windows, each starting with the first request counted, and streams by how many a key holds open at once, and the streams of all client keys together by how many the replica holds:

| Setting | Default | Limit |
|---|---|---|
| `FLAGNETIC_RATE_LIMIT_CLIENT_EVALUATE` | `120` | Remote evaluations per minute of a client key and IP. |
| `FLAGNETIC_RATE_LIMIT_CLIENT_EVENTS` | `60` | Event batches per minute of a client key and IP. |
| `FLAGNETIC_RATE_LIMIT_CLIENT_STREAM_CONNECTS` | `30` | Streams opened per minute by a client key and IP. |
| `FLAGNETIC_RATE_LIMIT_CLIENT_CONCURRENT_STREAMS` | `10` | Streams a client key and IP hold open at once. |
| `FLAGNETIC_RATE_LIMIT_CLIENT_STREAMS_PER_REPLICA` | `10000` | Streams all client keys together hold open on the replica at once, whatever their keys and IPs. |
| `FLAGNETIC_RATE_LIMIT_SERVER_RULESET` | `600` | Ruleset downloads per minute of a server key. |
| `FLAGNETIC_RATE_LIMIT_SERVER_EVALUATE` | `6000` | Remote evaluations per minute of a server key. |
| `FLAGNETIC_RATE_LIMIT_SERVER_EVENTS` | `600` | Event batches per minute of a server key. |
| `FLAGNETIC_RATE_LIMIT_SERVER_CONCURRENT_STREAMS` | `1000` | Streams a server key holds open at once; its stream connects are not limited per minute. |
| `FLAGNETIC_RATE_LIMIT_FAILED_AUTHENTICATIONS` | `30` | Malformed or unknown keys per minute from one client IP. |

A client key is public, so anyone can open streams with it from many addresses; the per-replica limit on client streams bounds the connections, and the memory and goroutines they hold, that all of them together can tie up on one replica. Server keys' streams are not counted in it. One client key holds at most a quarter of them, so a few keys cannot take every place from the client SDKs of the other projects. Once the key, or the replica, holds that many client streams, a new one is refused `429 rate_limited` with `Retry-After` until one ends.

The failed authentications are checked before a key is looked up: once an IP presented 30 keys in a minute that were malformed or unknown, an SDK API request from it is refused until the window ends, which makes guessing keys slow and cheap to refuse. A key the replica already holds, from an earlier lookup of any client's, is still accepted from that IP, so a few clients sending junk keys through a shared NAT or proxy do not lock out the valid keys behind it; any other key is refused without a lookup. A revoked or expired key, and a request that carries no key, are not counted.

A limited answer carries `RateLimit-Limit` and `RateLimit-Remaining`; a stream's tells the budget of the streams held at once. A refusal is `429 rate_limited` with `Retry-After` and `RateLimit-Reset`, both in whole seconds of at least 1, and the problem's `retry_after`.

Each replica counts on its own, in memory: an instance of three replicas behind a load balancer lets up to three times each limit through. Size the limits for the replica count. A limit set to `off` is switched off; `0` or a negative value is refused at start, so a typo never lifts a limit silently. The client IP is the one `FLAGNETIC_TRUSTED_PROXIES` resolves, so behind a proxy list it there, or every client counts as the proxy.

### Client keys behind a shared address

The client-key limits count each key and client IP together, which assumes that one address is one device. Many devices often share one: an office network, a campus or a hotel behind one NAT address, and mobile carriers, which put thousands of phones behind each address of a carrier-grade NAT. Every app using the key behind that address then shares one budget per replica:

- **Concurrent ruleset streams.** Each app in the foreground holds a ruleset stream, so the 11th app open behind one address is refused its ruleset stream (`FLAGNETIC_RATE_LIMIT_CLIENT_CONCURRENT_STREAMS`, 10).
- **Ruleset stream connects.** When a replica drains, as on every deploy or restart, the ruleset streams it held reconnect within seconds: past 30 apps behind one address, the rest are refused until the minute ends (`FLAGNETIC_RATE_LIMIT_CLIENT_STREAM_CONNECTS`).
- **Event batches.** An app in the foreground posts a batch when it holds an exposure or an alias (within 5 seconds of recording it), and one evaluation summary every 60 seconds (`summaryInterval`) while it reads flags, so an idle app posts about one batch a minute and a busy one a few more: past 60 batches a minute, about 50 open apps behind one address, the rest are refused until the minute ends (`FLAGNETIC_RATE_LIMIT_CLIENT_EVENTS`). A refused batch is kept and sent again after a backoff, so the exposures of an experiment arrive late rather than lost.
- **Evaluations.** Each change of the environment makes every open app evaluate once, at about the same moment: past 120 open apps behind one address, the rest are refused until the minute ends (`FLAGNETIC_RATE_LIMIT_CLIENT_EVALUATE`), and so are their evaluations on start.
- **Failed authentications.** Only malformed and unknown keys count against an address, so an app still shipping a revoked or expired key is refused without blocking anyone. Past 30 in a minute, a key the replica does not already hold is refused from that address until the minute ends, while the keys it holds keep working (`FLAGNETIC_RATE_LIMIT_FAILED_AUTHENTICATIONS`). A replica holds a key once it has looked it up and while its listener for key changes is up, so right after a replica starts, or while it cannot listen, a valid key may be refused from such an address too.

A refused request is answered `429 rate_limited` with `Retry-After`, and an SDK keeps the values it holds and asks again once that time has passed, so a limit that is too low delays changes rather than breaking apps. Over IPv6 there is rarely a shared address: a client is counted by its /64, usually one phone or the devices of one home network.

For mobile apps, and web apps used from large offices, raise the client-key limits to the number of app instances you expect behind one address on one replica (a load balancer spreads them over the replicas, but after a deploy one replica may hold most of them), with headroom for evaluations: for example, for up to 1,000 apps behind one address, `FLAGNETIC_RATE_LIMIT_CLIENT_CONCURRENT_STREAMS=1000`, `FLAGNETIC_RATE_LIMIT_CLIENT_STREAM_CONNECTS=1000` and `FLAGNETIC_RATE_LIMIT_CLIENT_EVALUATE=2000` and `FLAGNETIC_RATE_LIMIT_CLIENT_EVENTS=2000`. If one replica may hold more than 10,000 open apps in all, raise `FLAGNETIC_RATE_LIMIT_CLIENT_STREAMS_PER_REPLICA` too, within the file descriptors the replica may open. `off` switches a limit off; the failed-authentication limit still keeps guessing keys slow. Watch `flagnetic_sdk_rate_limited_total{kind="client"}` to see whether your limits refuse real apps.

## Raw events

The [events](sdks/events.md) SDKs post are stored as received in tables partitioned by the UTC day they were received. `FLAGNETIC_EVENTS_RETENTION_DAYS` (30 by default) is the window within which an event's time is accepted and how long raw events are kept; an event ID is recognised as a retry for a year (see below).

Every replica runs the event retention worker once an hour; replicas running it at once take turns, so each partition is dropped once. A round:

- creates the partitions of today and the `FLAGNETIC_EVENTS_PARTITIONS_AHEAD` days after it (3 by default), so events arriving after midnight never wait for one;
- drops, one table at a time, every partition whose whole day is older than the retention. Rows are never deleted one by one: a dropped partition leaves nothing to vacuum. A drop waits at most 5 seconds for a transaction still writing the table (ingest queues behind it meanwhile) and otherwise leaves the table to the next round;
- purges the event IDs kept to recognise retries once they are a year old, or a day older than the retention if that is longer, 10,000 at a time. The IDs outlive the raw events by design: a verbatim replay of an old envelope passes the [clock skew](sdks/events.md) shift into the window, and only the recorded ID refuses it. The tables of event IDs (one row of project, ID and receipt time per event) therefore hold a year of events whatever `FLAGNETIC_EVENTS_RETENTION_DAYS` is, so size the database for them;
- forgets the SDKs of the SDK inventory not seen for `FLAGNETIC_SDK_INVENTORY_RETENTION_DAYS`.

What the rollups keep from the raw events (first exposures, exposure counts per day, conflicts, evaluations per day, when SDKs last evaluated each flag, events received per day) and alias links are kept forever: they outlive the partitions they were read from.

A rollup far enough behind, held back by a long transaction for longer than the retention, say, can find rows it had not read yet in a partition retention drops. The loss is never silent: in the drop's own transaction, the rollup's cursor moves to just before the first row still stored and a gap is recorded with the rollup, the range of rows lost, when they were received, how many there were and when they were dropped. Each gap adds its rows to `flagnetic_event_gap_rows_total` and is logged as a warning, `raw events dropped before a stream read them`. The rollup then goes on with the rows that are left; the aggregates simply never count the rows lost.

A sink's streams ([Sinks](sinks.md) explains how to run them, and [Exported events](exported-events.md) what they export) are held to the same rule, whatever the sink: enabled, disabled or stopped, delivering or failing, ticked by the delivery worker or not. Retention takes the sinks' streams of the table beside the rollups' before it takes the table, and in the drop's own transaction each stream that had rows in the dropped partitions gets a gap of the rows its project and environments admit and had not been delivered, its cursor moves to just before the first row still stored (never past the snapshot horizon), its batch in flight and lease are dropped so that the next batch is sent under a new delivery ID, and `sink.data_lost` is recorded and sent to the project's subscriptions. While a replay runs the loss is measured from the position the replay returns to. The pending dead letters none of whose rows is stored any more are expired. `GET /api/v1/projects/{project}/sinks/{sink}/gaps` lists a sink's gaps (the rows lost, when they were received and dropped, and when a member dismissed it), and `POST /api/v1/projects/{project}/sinks/{sink}/gaps/{gap}/dismiss` marks one as seen, which keeps it listed and takes it out of the sink's `gaps` count; dismissing twice keeps the first time. The event volume lists the rollups' gaps only.

`GET /api/v1/projects/{project}/events/volume?from=&to=` reads the events the project received per UTC day and type (`evaluation_summary`, `alias`, `exposure`), as the rollups counted them, with the gaps whose events were received within those days. A day without an event of a type is left out. Gaps are the instance's, not the project's: a rollup reads every project's rows, so a gap's `rows` counts every project's events lost. `from` and `to` are days, both included; `to` defaults to today and `from` to 29 days before `to`, and a range of more than 90 days is refused `400 invalid_request`.

In the console, **Event volume** in the project navigation shows the same over the **Range** of the last 7, 30 or 90 days: as a **Chart** of the events received per UTC day, stacked by type, or as a **Table** of the counts, the days a gap's received period meets marked under the chart and in the table, and a **Gaps** card listing each gap with its type, rollup, received period, events lost and when they were dropped.

Every 10 seconds, rollups read the raw events committed since their last round and keep what the API reads: first exposures, exposure counts per day and conflicts of each experiment, evaluations per day of each flag and when SDKs last evaluated it, and events received per day, aliases included. A rollup reads only the rows of transactions that have ended, along transaction IDs, so a row committing late is never skipped; one replica at a time moves each rollup, so nothing is counted twice. Any transaction left open in the database, by Flagnetic or anything else connected to it, holds every rollup back until it ends: `flagnetic_rollup_lag_seconds` shows it.

### After restoring a logical dump

Rollups and sinks remember where they stopped as a transaction ID of the PostgreSQL cluster. A physical copy of the cluster (`pg_basebackup`, a volume or provider snapshot, point-in-time recovery, a promoted replica) keeps the transaction counter, so they go on where they stopped. A logical dump (`pg_dump`, logical replication into a new cluster) restores the rows and the cursors as they were, while the new cluster numbers its transactions from the start again.

Flagnetic handles it: the database records which cluster last used it, and a replica starting on a cluster other than that one raises the offset it adds to the transaction ID of every new event, so that new events come after everything stored, and logs `the database came from another PostgreSQL cluster: event streams go on where they stopped`. Rollups and sinks go on from their cursors: nothing is counted or delivered twice, and nothing is skipped. Start one replica, or all of them, on the restored database as usual; the replica does so before it accepts an event. With logical replication, stop the replication (cut over) before starting the first replica on the new cluster: a row still arriving afterwards could land among the ones already passed and be skipped. A logical dump is a way to move an instance, not only a copy to read or to keep.

### A long transaction holds the rollups back

A rollup reads a row only once every transaction that could still commit a row before it has ended, so that a batch committing late is never skipped. It therefore stops at the oldest transaction still open that holds a transaction ID, one that has written anything (or locked a row) and not yet committed or rolled back, whatever it does and whichever database of the PostgreSQL server it runs in; a prepared transaction counts too, until it is committed or rolled back. Ingest goes on meanwhile: events are stored and answered `202` as usual, only the counts stop moving. When the transaction ends, the rollups catch up in bounded batches, each committed with its cursor, and nothing is lost or counted twice.

While it lasts, `flagnetic_rollup_lag_seconds` grows in step for every stream, exposure counts and first exposures stay where they were (`as_of` on an experiment's exposures does not move), `last_evaluated_at` and evaluations per day stop moving, and the event volume trails. The sample-ratio check and the other checks judge the counts they find, and the final check of an experiment stopped meanwhile waits for the rollup to read every exposure received by its stop, so it stays pending (`final: false`) until the transaction ends. To find the transaction, ask PostgreSQL for the oldest ones holding a transaction ID:

```sql
SELECT pid, datname, usename, application_name, state, now() - xact_start AS open_for, left(query, 100) AS query
FROM pg_stat_activity
WHERE backend_xid IS NOT NULL
ORDER BY age(backend_xid) DESC
LIMIT 5;

SELECT gid, database, owner, prepared FROM pg_prepared_xacts ORDER BY prepared;
```

End it with `SELECT pg_terminate_backend(<pid>)`, or `COMMIT PREPARED` or `ROLLBACK PREPARED` with its `gid`, once you know what it was doing. A session `idle in transaction` is the usual culprit, a console or migration tool left open; `idle_in_transaction_session_timeout` on the roles that connect by hand ends those by itself.

A transaction held open for longer than the retention turns the lag into a [gap](#raw-events): retention drops partitions holding rows the rollups have not read yet, records a gap for them, and they are never counted. The rollup's cursor still never passes the oldest transaction open, so whatever that transaction commits is read once it ends.

## Downloading the audit log

Anyone who can read a project downloads its audit entries with `GET /api/v1/projects/{project}/audit/export`; an instance admin downloads the instance log, of every project and of none, with `GET /api/v1/audit/export`, narrowed to projects' identifiers with `project`, to the entries that name no project (instance settings, members, sign-ins, project deletions) with `no_project=true`, or, given both, to those of the projects and of none together. Both take the filters of the list (`actor`, `actor_kind`, `action`, `entity_kind`, `entity_id`, `environment`, `from`, `to`, `q`, `kill_switch`, `change_request`) and take several values of a filter as the list does, and answer every matching entry in one response, newest first, as an attachment named `audit-{project key|instance}-{UTC time}.{ext}`.

`format=jsonl` (the default) writes one entry per line, each exactly the entry as `GET /api/v1/projects/{project}/audit/{entry}` answers. `format=csv` writes a header row, then a row per entry: `id`, `occurred_at`, `project_id`, `environment_id`, `actor_kind`, `actor_id`, `actor_name`, `actor_member_id`, `request_id`, `change_request_id`, `kill_switch`, `action`, `entity_kind`, `entity_id`, `entity_key`, `before` and `after`, the last two as compact JSON. A cell that begins with `=`, `+`, `-`, `@`, a tab or a carriage return is prefixed with `'`, so a spreadsheet shows it as text instead of running it.

The entries are counted first. A filter matching more than `FLAGNETIC_AUDIT_EXPORT_MAX_ENTRIES` (100,000 by default) is answered `422 export_too_large` before anything is sent: narrow it with `from` and `to` and download the log in periods. Within the cap, the entries are streamed a page at a time, newest first, from where the download started, so an entry written meanwhile appears in no half of the download, and a download holds a database connection only while it reads a page. A replica serves at most `FLAGNETIC_AUDIT_EXPORT_MAX_CONCURRENT` (4 by default) downloads at once; one asked beyond that is answered `429 too_many_exports` with `Retry-After`. A client that stops taking the download is dropped after `FLAGNETIC_HTTP_WRITE_TIMEOUT`. If the connection breaks while streaming, the download ends incomplete rather than cleanly, and has to be asked for again.

## Deleting a project

An owner of a project, or an instance admin, deletes it with `DELETE /api/v1/projects/{project}` under `If-Match` on the project's version, from a signed-in session: every API token is refused `403 session_required`, and a project token never holds `project.delete`. There is no restore, so download what you want to keep first (the console offers the audit log's download before asking you to type the project's key).

The deletion is one transaction. It locks the project's row, so no write in the project is half done, records `project.deleted` in the instance's audit log, with no project and the project's `id`, `key` and `name` in `before`, and deletes the project's row: every environment, flag, segment, experiment, change request, grant, SDK key, project token and webhook subscription goes with it by the cascades of the schema. When it commits:

- the key is free: a new project may take it at once, and shares nothing with the deleted one, not even its audit log, since audit entries name their project by identifier;
- the deleted project's audit entries stay, keeping its identifier: an instance admin reads them with `GET /api/v1/audit?project=<id>` and finds the deletion with `?action=project.deleted&entity_id=<id>`;
- its open and approved change requests end with it, recorded by `project.deleted` alone rather than one entry each;
- every replica drops the project's SDK keys and rulesets on the notifications their deletion sends, as for a revoked key or a deleted environment (see [Notification listeners](#notification-listeners)), so its SDK keys are refused within about a second and its SDK streams close on their next heartbeat.

The cascade of a project with millions of per-unit rows (first exposures, alias links) can take longer than a client waits. A client that disconnects cancels the request and PostgreSQL rolls the deletion back, so the project is still there. Call it again with a timeout long enough for the cascade (for example `curl --max-time 3600`, or a reverse proxy's read timeout raised for this path), and keep the session open until it answers.

Rows that refer to a project without a foreign key, the event IDs kept to recognise retries, cannot go in the deletion's transaction. Every replica runs the project purge worker once an hour, which deletes the rows of projects that no longer exist 1,000 at a time, each batch in a transaction of its own; replicas running it at once take turns. The raw events of a deleted project stay until retention drops their partitions (see [Raw events](#raw-events)); the rollups never count them.

## Webhook targets

A webhook subscription's target is `https` on the public internet. A target over plain `http` is refused unless `FLAGNETIC_WEBHOOK_ALLOW_HTTP` is set, and one whose name resolves to anything but a global unicast address (loopback, private, link-local, carrier-grade NAT or any other special-purpose range, or a NAT64 or 6to4 address embedding one) unless `FLAGNETIC_WEBHOOK_ALLOW_PRIVATE_NETWORKS` is set, so that whoever manages a project's webhooks cannot make the instance call into the network it runs in. The address is checked again at every connection a delivery makes, whatever the name resolved to when the subscription was written, and a delivery follows no redirect and uses no proxy from the environment. Set them for a receiver on the same host or a trusted network, such as in a trial or a test; see [Webhooks](webhooks.md).

## Metrics

Prometheus metrics are served on `/metrics` of a listener of their own, `FLAGNETIC_METRICS_LISTEN_ADDR` (`127.0.0.1:9090` by default, so only this host reaches it; the container image sets the variable to `:9090` and leaves what to publish to you; being a variable, it wins over `metrics_listen_addr` in a configuration file, so change it there with the variable), and never on the public listener. Keep the port inside your network. Setting the address empty switches metrics off and opens no port.

| Metric | Labels | What it tells |
|---|---|---|
| `flagnetic_http_requests_total` | `method`, `route`, `code` | Requests served. `route` is the matched route pattern or `unmatched`, `method` an HTTP method or `other`, so the label set stays bounded. `code` is the status answered, or `499` for a request whose client went away before it was answered, which is not a server failure and answers nothing. |
| `flagnetic_http_request_duration_seconds` | `method`, `route` | Time to serve a request (histogram). |
| `flagnetic_db_pool_acquired_conns`, `_idle_conns`, `_total_conns`, `_max_conns` | | The PostgreSQL pool of the replica. |
| `flagnetic_db_pool_acquires_total`, `_empty_acquires_total`, `_acquire_wait_seconds_total` | | Connections taken from the pool, how many had to wait, and how long they waited in total. |
| `flagnetic_worker_rounds_total`, `_failures_total`, `_panics_total` | `worker` | Rounds of each background worker, how many failed, and how many panicked. A failed or panicking round is logged and the next round runs. |
| `flagnetic_worker_round_duration_seconds` | `worker` | Time a worker's round took (histogram). |
| `flagnetic_auth_purged_rows_total` | `kind` | Rows the auth retention worker deleted: `sessions`, `email_failures`, `source_failures`, `known_source_failures`, `known_sources`, `invitations`, `password_resets`, `ceremonies` (exchanges with a [passkey](access.md#passkeys) nobody finished in time), `pending_sign_ins` (right passwords nobody [confirmed with a passkey](access.md#confirming-a-password-with-a-passkey) in time), `test_sign_ins` (results of [test sign-ins](sso.md#trying-a-sign-in-that-changes-nothing) past their ten minutes). |
| `flagnetic_management_refusals_total` | `operation`, `code` | Requests to the management API refused before their operation ran, by the operation and the problem code: no credential (`401 unauthenticated`), a bad or ended one (`401 invalid_token`, `token_expired`, `token_revoked`, `session_expired`), another origin (`403 cross_origin`), a project token outside its project (`403 forbidden`), an API token where a session is required (`403 session_required`), a missing scope (`403 insufficient_scope`), an unknown project (`404 not_found`), a missing permission (`403 forbidden`) and a sign-in that is not recent enough (`403 reauthentication_required`). See [How a request is judged](access.md#how-a-request-is-judged). |
| `flagnetic_management_streams` | | Management change streams (`GET /api/v1/projects/{project}/stream`, which the console holds for the project it shows) open on the replica. |
| `flagnetic_management_streams_refused_total` | | Management change streams refused `429 too_many_streams`: a member, or a project token, holds at most 10 open on one replica, whatever credentials they use. |
| `flagnetic_listener_up` | `channel` | Whether the replica is listening on a PostgreSQL notification channel, through which replicas tell each other about changes: 1 listening, 0 not. Each listener checks itself every 10 seconds by sending itself a notification, so a connection that went silent without failing is caught too. |
| `flagnetic_ruleset_materializations_total` | | Rulesets the replica built from PostgreSQL. It grows by one per environment change the replica serves, and, while the `rulesets` listener is down, by at most two per environment at a time and one per environment per 15 seconds for its streams. |
| `flagnetic_ruleset_propagation_seconds` | `environment` (its identifier) | Time from a change to an environment's ruleset to this replica's first answer carrying it (histogram, 0.01 s to 60 s). A version nobody asks for is not observed. The series of a deleted environment is dropped. |
| `flagnetic_protection_guard_seconds` | | Time [protection](governance.md#protected-environments) took to judge a write that reached a protected environment, refused or not (histogram, 1 ms to 2.5 s): one build of each such environment's ruleset inside the write. A write reaching no protected environment is not observed. |
| `flagnetic_sdk_rate_limited_total` | `endpoint`, `kind` | SDK API requests refused `429 rate_limited`, by endpoint (`ruleset`, `evaluate`, `events`, `stream`) and key kind (`server`, `client`, or `none` for a client IP refused for its failed authentications before its key is looked up). See [Rate limits on the SDK API](#rate-limits-on-the-sdk-api). |
| `flagnetic_events_ingested_total` | `kind` | [Events](sdks/events.md) SDKs posted that were stored, by kind (`evaluation_summary`, `alias`, `exposure`). |
| `flagnetic_events_dropped_total` | `reason` | Events SDKs posted that were not stored, by reason: a rejection code, `duplicate` for an event received before, or `unknown_flag` for a summary row naming a flag the project does not have. |
| `flagnetic_rollup_lag_seconds` | `stream` | Age of the oldest committed raw event a rollup has not read yet (`exposures`, `evaluation_summaries`, `aliases`), 0 when it has read them all. It grows while a long transaction anywhere in the database holds the rollups back. |
| `flagnetic_event_gap_rows_total` | `stream` | Raw events retention dropped before the stream reading them had read them: for a rollup (`exposures`, `evaluation_summaries`, `aliases`) rows its aggregates will never count, and for the sinks, counted by the event kind they export (`sink_exposure`, `sink_alias`, `sink_evaluation_summary`), rows no sink delivered. See [Raw events](#raw-events). |
| `flagnetic_webhook_outbox_depth` | | Events waiting in the outbox to be turned into [webhook deliveries](webhooks.md#deliveries), set after each round of the fan-out, every `FLAGNETIC_WEBHOOK_TICK` (5 s). It stays near 0; a value that only grows is a fan-out that fails round after round, which `flagnetic_worker_failures_total{worker="webhook_fanout"}` shows. |
| `flagnetic_webhook_deliveries_total` | `status` | Webhook deliveries settled, by status: `succeeded`, `failed` (refused by the receiver with a status a retry would not change) or `exhausted` (eight attempts failed). A rising `exhausted` or `failed` is a receiver to look at in its subscription's delivery log. An attempt whose outcome could not be recorded is logged as an error, or as `webhook delivery attempt not recorded: the lease was lost` when another replica took the delivery meanwhile. A delivery whose lease went before its attempt began is not attempted, and is logged as `webhook delivery attempt skipped: its lease was no longer held` and counted in `flagnetic_webhook_attempts_skipped_total`; a rising count means a replica claims more than it can attempt. A subscription the platform disables for failing persistently is logged as a warning, `webhook subscription disabled for failing persistently`, naming the subscription, and audited as `webhook.disabled`. |
| `flagnetic_webhook_attempts_skipped_total` | | Webhook delivery attempts skipped because their lease was no longer held when their turn came. The attempt is not made by this replica; a rate that climbs means attempts wait longer than their lease lasts. |
| `flagnetic_sink_batches_total` | `sink`, `event_kind`, `result` | Batches a sink attempted, by result: `ack` (the target took it), `transient` (the target did not answer, or answered a status a retry may cure: the batch is resent under the same delivery ID, with a backoff of one second doubling to five minutes), `rejected` (the target refuses the batch), `dead_lettered` (a rejection that was the last allowed, so the batch was set aside; counted beside `rejected`), `redelivered` or `redelivery_failed` (a member redelivered a dead letter, and the target took it or not). |
| `flagnetic_sink_lag_seconds` | `sink`, `event_kind` | Age of the oldest event a sink's stream has not delivered, 0 when it is caught up. It grows while the target fails, and while a long transaction anywhere in the database holds every stream back. |
| `flagnetic_sink_dead_letters` | `sink` | Dead letters waiting to be redelivered or discarded: neither redelivered, discarded nor expired. Read from the database whenever it is scraped, so every replica answers the same. A sink stopped after consecutive dead letters (`FLAGNETIC_SINK_STOP_AFTER_DEAD_LETTERS`) delivers nothing until it is resumed. |
| `flagnetic_sink_at_risk` | `sink` | 1 while the sink is at risk of losing events to retention, 0 otherwise: its oldest undelivered row is within `FLAGNETIC_EVENTS_LOSS_WARNING_HOURS` of the edge of retention. Read from the database whenever it is scraped. See [Sinks](sinks.md#at-risk-and-gaps). |
| `flagnetic_sink_rows_skipped_total` | `reason` | Rows a sink passed without exporting them: `environment_deleted`, since the key they would be exported under is gone with their environment. |
| `flagnetic_webhook_pruned_total` | `kind` | What the hourly webhook retention round removed: `deliveries` no longer pending made over 30 days ago, and `secrets`, the previous secrets whose rotation overlap is over. One replica prunes at a time. |
| `flagnetic_mail_sent_total` | `kind`, `result` | Mails the replica tried to send, by kind (`test`, `password_reset`, `invitation`, `webhook_disabled`) and result: `sent`, the class of the failure (`connection`, `tls`, `authentication`, `rejected`), or `error` for a failure before the SMTP server was reached, such as a sealed password the secret key no longer opens. A mail is counted once, when it is settled. See [Mail](mail.md#what-happens-when-a-send-fails). |
| `flagnetic_background_dropped_total` | `kind` | Work the replica runs after answering a request (mails, [password reset requests](access.md#asking-for-a-password-reset-by-mail) and the records of failed sign-ins) that was dropped because 256 such pieces of work were already running on it, by kind (`password reset request`, `sign-in failure audit`, or `mail ` and the kind of mail). Each drop is also logged as a warning, `background work dropped: too many running`. A dropped record of a failed sign-in is written before the answer instead, so none is lost. A dropped mail is not counted in `flagnetic_mail_sent_total`. |
| `flagnetic_sso_sign_ins_total` | `kind`, `result` | [Single sign-ons](sso.md#sign-in-errors) that ended, by kind of provider (`oidc`, `oauth2`, `saml`, or `unknown` when the sign-in failed before its provider was known) and result: `succeeded`, `linked`, `reauthenticated`, or the code the browser was told (`sso_failed`, `idp_error`, `member_not_found`, `member_deactivated`, `attempt_mismatch`, `identity_linked`, `sso_required`, `email_not_allowed`, `group_not_allowed`). |
| `flagnetic_sdk_inventory_dropped_total` | `reason` | Sightings of SDKs the [SDK inventory](sdks/keys.md#which-sdks-use-an-environment) did not record, by reason: `key_full` for a new row while its key already had 64 rows waiting for the round, `queue_full` for a new row while the replica held 1,024 rows waiting for its round, `write_failed` for sightings lost because writing them failed. Each round that drops any also logs one warning, `SDK inventory sightings dropped`, with the counts. |
| `go_*`, `process_*` | | The Go runtime and the process. |

Worth an alert: `flagnetic_listener_up` at 0 for more than a minute, which leaves that replica unable to trust what it caches and serving from PostgreSQL directly, often because something between the replica and PostgreSQL (a connection pooler in transaction mode, say) does not carry `LISTEN`; any increase of `flagnetic_worker_panics_total`, which is a bug to report with the stack from the log; `flagnetic_worker_failures_total` growing round after round for one worker, which is work not getting done; `flagnetic_rollup_lag_seconds` above a few minutes, which is a long transaction in the database delaying every experiment's counts and every flag's evaluations; any increase of `flagnetic_event_gap_rows_total`, which is raw events lost before they were counted; and `flagnetic_db_pool_acquired_conns` close to `flagnetic_db_pool_max_conns` for minutes, or a growing rate of `flagnetic_db_pool_acquire_wait_seconds_total`: the pool is saturated and requests will start to time out. Raise `FLAGNETIC_DB_MAX_CONNS` while `replicas × (FLAGNETIC_DB_MAX_CONNS + 7)` stays within what PostgreSQL's `max_connections` allows (the 7 are connections outside the pool; see [The connection budget](install.md#the-connection-budget)), or add replicas.

## Logs

Logs go to standard error, one JSON object per line by default (`FLAGNETIC_LOG_FORMAT=text` for a terminal), at `FLAGNETIC_LOG_LEVEL`. Secrets are written as `[redacted]`, and `DATABASE_URL` is logged without its password.

Every response carries an `X-Request-ID` header: the one the request came with when it came from a trusted proxy (`FLAGNETIC_TRUSTED_PROXIES`) and is well formed (letters, digits and `._:-`, at most 128 characters), otherwise a new one. A request from any other peer always gets a new ID, so an audit entry's `request_id` leads to the log lines of the request that made it; the ID a trusted proxy chose traces a request through the proxies in front, but is no proof of who made it, so rely on an audit entry's actor, never on its `request_id`, to know that. Every log line written while serving a request carries it as `request_id`, together with the matched `route`, so one request's lines can be found together.

Each request is logged once when it completes, as a `request` record with `method`, `route` (the matched route pattern, or `unmatched`), `path`, `status`, `duration`, `bytes` and `client_ip` (see [behind a reverse proxy](#behind-a-reverse-proxy)). `/healthz` and `/readyz` are left out. An unexpected error is answered with a bare `internal` problem and logged at error with its cause under the same request ID, so a client can report the ID and you can find the cause. A request whose client went away before it was answered (a browser navigating away, say) is logged with `status` 499 and its cause only at debug, as `request canceled by the client`: it is not a failure, so it never shows as a 500. A request that ran past a deadline of the server's, or that the replica ended when it stopped (see [stopping](#stopping)), is still a 500 logged at error.

## Stopping

On SIGTERM or SIGINT a replica stops in three steps:

1. **Drain** (`FLAGNETIC_SHUTDOWN_DRAIN`, 5 s by default): `/readyz` answers 503 at once, while every request that still arrives is served, except a new [ruleset stream](sdks/stream.md), which is refused `503 unavailable` with `Retry-After`. Every [ruleset stream](sdks/stream.md) and management change stream the replica holds is closed, and its SDK or console reconnects, usually to another replica. This gives load balancers time to notice and route away, so stopping one replica of several never refuses a request. `0` skips the drain.
2. **Grace** (`FLAGNETIC_SHUTDOWN_GRACE`, 15 s by default): the replica stops accepting connections and lets requests in flight finish.
3. **Cancel**, within 10 seconds of the end of the grace period: requests still running are cancelled; the workers and the notification listeners stop side by side (at most 3 s); what the requests counted since the last round, the remote evaluation counts and the SDK inventory, is written (at most 5 s); the mail still leaving, invitations and password resets, is awaited for what is left of the 10 s, so a mail to an SMTP server that does not answer is given up, never holding back the counts; and the database pool closes (at most 2 s).

A second signal skips whatever is left of the drain and the grace and goes straight to the cancel. Either way, a request the replica cancels is logged at error and counted as a 500: its client was still waiting for it.

Give the platform a stop timeout of at least drain plus grace plus the 10 seconds of the cancel: 30 seconds for the defaults (`stop_grace_period` in Compose, `terminationGracePeriodSeconds` in Kubernetes). The Helm chart refuses a `terminationGracePeriodSeconds` below `config.shutdown_drain` plus `config.shutdown_grace` plus 10 seconds, so raise it together with either.

A second SIGTERM or SIGINT at any point exits at once with code 1, for an operator at a terminal who does not want to wait.

## Docker Compose

[`deploy/compose.yaml`](../deploy/compose.yaml) runs PostgreSQL, a one-shot `migrate`, and the server with migrations on start turned off, a health check through `flagnetic healthcheck` and a stop grace covering the defaults. [Installing Flagnetic](install.md#with-docker-compose) walks through it.
