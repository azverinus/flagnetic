---
title: "Flagnetic documentation"
description: "Documentation of Flagnetic, self-hosted feature flags and experiments: guides, SDKs, integrations and the API reference."
---

# Flagnetic documentation

- [A first flag in ten minutes](quickstart.md): compose up, bootstrap, a project, a flag and an SDK key, evaluated from the Go or JavaScript SDK, then flipped and seen to change.
- [Installing Flagnetic](install.md): Docker Compose, Kubernetes or the binary, TLS and a reverse proxy, PostgreSQL connections.
- [Running on Kubernetes](kubernetes.md): the Helm chart, PostgreSQL, the Secret, migration modes, routes, metrics, scaling, network policy and upgrades.
- [Upgrading Flagnetic](upgrades.md): from 0.x to 1.0, rolling upgrades between 1.x releases with the chart, Compose or systemd, what adjacent minors means, and going back.
- [Verifying a release](verify.md): checking the image, the chart and each SDK package's attestation, downloading the SBOM, and what protects Go modules.
- [Glossary](glossary.md): the vocabulary the code, the API, the docs and the console use.
- [Access](access.md): permissions, roles, grants, scopes and API tokens, auth providers, and how members sign in and prove who they are.
- [Passkeys](passkeys.md), experimental: signing in with a fingerprint, a face or a PIN, confirming a password with one, requiring them, recovering from a lost one, and moving the instance to another address.
- [Flags](flags.md): flag definitions, configurations per environment, rules, rollouts, overrides, prerequisites, the kill switch, revert, copy and compare.
- [Experiments](experiments.md): an experiment's lifecycle, the rules serving it, salts and assignment, exposures, aliases across sign-up, alerts, and what a client key learns.
- [The sample-ratio check](sample-ratio-check.md): the statistic, when it is skipped, its two thresholds, a worked example and the warehouse SQL reproducing it.
- [Governance](governance.md): protected environments, which writes they refuse, and the kill switch exception.
- [Change requests](change-requests.md): proposing a flag's configuration for review, its diff and its states.
- [Mail](mail.md): the SMTP server and setting up common relays, its TLS modes, the test mail, what is mailed and in which language, and troubleshooting by failure class.
- [Single sign-on](sso.md): OIDC, OAuth2 and SAML auth providers and setting them up with Keycloak, Entra ID, Okta, Google, GitHub and Yandex ID, their domains, group mappings, SSO enforcement, how a sign-in matches a member, and what each sign-in error means.
- [Provisioning members with SCIM](scim.md): SCIM tokens, setting up Entra ID and Okta, how Users are created, adopted, updated and deprovisioned, and what a provisioned member's directory decides.
- [Webhooks](webhooks.md): subscribing a receiver to a project's events, its secret, the targets the platform calls, and the event catalogue.
- [Sinks](sinks.md): a project's copy of its raw events in ClickHouse, object storage or a signed webhook: configuring, guarding, testing and enabling a sink, health, failure classes, dead letters, replay, at risk and gaps, the console's screens, metrics.
- [Exported events](exported-events.md): the export schema and its compatibility promise, the ClickHouse DDL, the object key scheme, the webhook envelope, and a SQL recipe reproducing first exposures, the sample-ratio check and assignments.
- [Exporting and importing a project](transfer.md): the project document field by field and its compatibility promise, create, merge and replace, dry runs and `If-Match`, protection and owners, the audit trail, the console, the CLI, importing from Firebase Remote Config, and the demo project.
- [Segments](segments.md) and [Targeting](targeting.md): reusable sets of conditions, and the operators and limits of every condition.
- [Operations](operations.md) and the [configuration reference](configuration.md): running the server, how changes reach SDKs across replicas, and what to watch.

## SDKs

- [Choosing an SDK](sdks/README.md): every SDK with its install line, mode, key, runtimes and propagation.
- [Go SDK](../sdks/go/README.md), its [OpenFeature provider](../sdks/go-openfeature/README.md), and the [evaluator](../eval/README.md) every Go program shares.
- [Ruby SDK](sdks/ruby.md): the `flagnetic` gem with its Rails integration and test helper, and the `flagnetic-openfeature` provider.
- [Python SDK](sdks/python.md): the PyPI package `flagnetic`, its test helper and OpenFeature provider, and how it runs under pre-forking servers and asyncio.
- [Dart and Flutter SDK](sdks/dart.md): the pub.dev packages `flagnetic` and `flagnetic_flutter`, the client mode on devices and the web, the Flutter widgets, and how soon each app serves a change.
- [JavaScript SDK](sdks/javascript.md): the npm package `flagnetic`, its server mode, browser client, React bindings and OpenFeature providers, and how soon each serves a change.
- [SDK keys](sdks/keys.md): server and client keys, rotation with an overlap, revocation, allowed origins, calls from browsers, and which SDKs use an environment.
- [Downloading the ruleset](sdks/ruleset.md): the server SDK's ruleset, its versions, conditional requests, compression and schema versions.
- [Remote evaluation](sdks/evaluate.md): served values for a context posted by an SDK that holds no ruleset, what each key learns, and the context's limits.
- [Events](sdks/events.md): evaluation summaries, aliases and exposures an SDK posts, each judged on its own and stored once.
- [The ruleset stream](sdks/stream.md): each new ruleset version as soon as a replica has it, heartbeats, reconnection and propagation.
- [Compatibility and support](compatibility.md): what 1.0 promises for each surface, how a deprecation is announced on the wire, which versions get fixes, and what is not a contract.
- [Versioning and compatibility](sdks/compatibility.md): which server and schema versions each SDK version supports, and what a client key can learn.
- [Behaviour matrix](sdks/behaviour-matrix.md): which protocol scenario each SDK passes, generated by each SDK's own tests.
- [Implementing an SDK](sdks/conformance.md): the conformance suite in the order an SDK author works through it.
