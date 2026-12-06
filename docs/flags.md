---
title: "Flags"
description: "Flag definitions, configurations per environment, rules, rollouts, overrides, prerequisites, the kill switch, revert, copy and compare."
---

# Flags

A **flag** is a named, typed switch defined once per project. What it is lives in its **flag definition**, the same in every environment; what it serves lives in its **flag configuration**, one per environment, each changed on its own. This page describes both through the management API (`/api/v1/projects/{project}/flags`), which the console is built on. Conditions and their operators are in [Targeting](targeting.md), reusable sets of conditions in [Segments](segments.md), and the permissions every operation needs in [Access](access.md#permissions).

## Flag definitions

`POST /flags` creates a flag; `PATCH /flags/{flag}` changes its definition for every environment at once.

| Field                 | Rule                                                                                                                                                                                                      |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key`                 | Names the flag in code, such as `checkout.newFlow`: a letter, then letters, digits, `_`, `.` and `-`, at most 128 in all. Unique in the project, case sensitively, and never changes.                     |
| `type`                | The **flag type**: `boolean`, `string`, `number` or `json`. Never changes.                                                                                                                                |
| `name`, `description` | A name of 1 to 200 characters, a description of at most 2,000.                                                                                                                                            |
| `variations`          | The values the flag can serve, in order (see below).                                                                                                                                                      |
| `owner`               | The member accountable for the flag: an active member holding a grant in the project, or an instance admin (`invalid_owner` otherwise). It defaults to the calling member; a project token must name one. |
| `tags`                | At most 50, each of 1 to 64 characters, no two alike.                                                                                                                                                     |
| `lifetime`            | `permanent`, or `temporary` with an `expected_removal_at`. A flag created without a lifetime is temporary, and a temporary flag given no date is expected to be removed 90 days after it is created.      |
| `automatic_exposure`  | Whether SDKs record an exposure when the flag is evaluated, instead of waiting for an explicit call.                                                                                                      |

A key, type or other field that does not fit is refused `422 invalid_flag`, each violation pointing at its field; sending a new key or type is `immutable`.

### Variations

A **variation** is one of the values a flag can serve. Each has a `key` (letters, digits, `_`, `.` and `-`, 1 to 64 characters, unique in the flag), a `value` of the flag's type of at most 64 KiB as compact JSON, nesting arrays and objects at most 32 deep and holding only numbers a 64-bit float holds (`1e999` is refused `invalid_value`), a `name` that defaults to the key, and a `description`. A boolean flag always has exactly the variations `true` and `false`, and is created without listing them; every other flag lists at least one, and none more than 50.

A `PATCH` replaces the variations as a list, matched by key. Removing a variation that is still served is refused `409 in_use`, with `references` naming each flag and environment that names it: as the off or fallthrough variation, in a rule or rollout, in an override, or as the variation another flag requires as a prerequisite. An experiment of the flag that lists the variation, whatever its status, is a reference too (`kind` `experiment`, no environment).

### A new flag, a new environment

A flag is created switched off in every environment of its project. A boolean flag serves `false` when off and `true` when on; any other flag serves its first variation either way until its configuration says otherwise. An environment created later gives every existing flag, archived ones included, a configuration of the same kind.

### Archive, restore, delete

`POST /flags/{flag}/archive` hides a flag from SDKs in every environment and keeps its definition and configurations; `POST /flags/{flag}/restore` brings it back as it was archived. Archiving an archived flag, or restoring one that is not, changes nothing. A flag another flag still requires as a prerequisite is not archived (`409 in_use`, naming the flags that require it).

An archived flag's definition can still be edited, except the keys and values of its variations (`409 archived`): an archived flag is in no ruleset, so nothing would judge the change against a [protected environment](governance.md#protected-environments), and restoring the flag serves exactly what was archived. A variation's name and description are edited as before. None of its configurations can be written (`409 archived`), and no condition or prerequisite may start naming it (`archived_flag`).

`DELETE /flags/{flag}` deletes a flag with its configuration in every environment, and only an archived one (`409 not_archived`), so deleting is a deliberate second step after archiving.

## Flag configurations

`GET /flags/{flag}` answers the definition with the configuration in every environment, each carrying its own version, and in `last_evaluated` when SDKs last evaluated the flag in each (see [Evaluations](#evaluations)); `GET /flags/{flag}/environments/{environment}` answers one configuration and `PUT` on the same path replaces it whole.

A configuration holds:

- `on`: whether the flag is switched on in the environment.
- `off_variation`: the **off variation**, served while the flag is off and when a prerequisite fails.
- `fallthrough`: the **fallthrough variation**, served when the flag is on and no rule matches.
- `prerequisites`: other flags that must serve a given variation for this one to be evaluated.
- `overrides`: variations fixed for single units.
- `rules`: ordered rules, each with conditions and what it serves.

### How a flag is evaluated

For one flag and one context, in an environment:

1. A flag that is off serves its off variation (reason `off`).
2. The first **override** whose unit type is in the context with the same unit ID serves its variation (reason `override`).
3. The flag's prerequisites, in order: each must serve the variation it names, and the first that does not makes the flag serve its off variation (reason `prerequisite_failed`).
4. The rules, top to bottom: a rule matches when all its conditions hold, and the first that matches serves (reason `rule`, or `rollout` when its rollout includes the unit). A rollout that does not include the unit, or whose unit type the context lacks, lets evaluation continue with the next rule.
5. When no rule matched, the fallthrough variation (reason `fallthrough`).

The reference evaluator documents the full algorithm, which every SDK implements alike.

### Rules

A **rule** has an `id`, an optional `description` (at most 2,000 characters), up to 20 conditions, and a `serve`. A configuration holds at most 50 rules.

The server gives a new rule its identifier: a write sends a new rule without an `id`, and sends every rule it keeps with the `id` the server answered, so a rule keeps its identity, and its rollout its salt, however the rules are reordered or edited. An `id` that is not one of the current configuration's rules is refused `unknown_rule`, and the same `id` twice `duplicate`.

A rule serves:

- `{"kind": "variation", "variation": "on"}`: one variation to every context it matches.
- `{"kind": "rollout", "unit_type": "user", "variation": "on", "percentage": 2500}`: a **rollout**, serving the variation to a share of the units of that unit type, in basis points from 0 to 10,000 (2500 is 25%).

- `{"kind": "experiment", "experiment": "checkout_title_test"}`: an **experiment** of the flag (see [Experiments](experiments.md)), which assigns units to variations by its own weights, traffic allocation and salts. A rule serves a draft or running experiment of its flag, and several rules, in one environment or in several, may serve the same one; the write is refused `422` with `unknown_experiment` for a key the project has not, `experiment_of_another_flag` for an experiment of a different flag and `experiment_not_servable` for a stopped or archived one, each pointing at the rule's `/serve/experiment`. A rule that served the experiment already keeps serving it whatever its status, so stopping or archiving an experiment never blocks an edit of the other rules; SDKs receive it only while the experiment runs.

While the experiment is a draft, a rule serving it is kept in the configuration but left out of the ruleset SDKs receive, so preparing an experiment never changes what anyone is served. While it is running, the rule carries the experiment's key, unit type, salts, traffic allocation and weights.

A flag with a draft or running experiment cannot be archived: it is refused `409 in_use`, with `references` naming each experiment.

### Rollouts and salts

Which units a rollout includes is deterministic: a unit's **bucket**, from 0 to 9,999, is computed from the rollout's **salt** and the unit's ID, and the unit is in when its bucket is below the percentage. Growing the percentage therefore never moves a unit that was already in, and every SDK and the server agree on every unit.

The server gives a new rollout a salt of 16 random characters. A write omits the salt or sends it unchanged (any other is `immutable`), and changing a rule's percentage, variation or conditions keeps it. The salt changes only through `POST /flags/{flag}/environments/{environment}/rules/{rule}/regenerate-salt`, which reshuffles the rollout: units in it may fall out and others come in. A rule that is not a rollout is refused `409 not_a_rollout`.

### Overrides

An **override** fixes a variation for one unit in one environment: `{unit_type, unit_id, variation, note}`. The unit type is one the project declares, the unit ID is 1 to 256 bytes, and the note, at most 200 characters once trimmed, says why. A configuration holds at most 200 overrides, one per unit type and unit ID. Each override records `added_by`, the member who last wrote it: an override a full write leaves as it was keeps its author, any other is the writer's.

Besides a full write, one override is set with `PUT /flags/{flag}/environments/{environment}/overrides/{unit_type}/{unit_id}` (`{variation, note}`) and removed with `DELETE` on the same path (`404 not_found` when the unit has none). Neither needs `If-Match`, so fixing a tester's account never conflicts with someone editing the rules, and each still moves the configuration's version on.

Override notes and authors stay on the server: SDKs receive the unit and the variation only.

### Prerequisites

A **prerequisite** requires another flag of the project to serve a given variation for the same context. A configuration lists flag-level prerequisites (`{flag, variation}`, no flag twice), and a rule may hold a condition of kind `prerequisite`. Both name a flag that is not archived and not the flag itself, and one of its variations.

In each environment, the chain of prerequisites through flag-level lists and conditions together is acyclic and at most 5 flags deep, archived flags counted. A write closing a cycle is refused `prerequisite_cycle` and one making a chain too deep `prerequisite_too_deep`, each with the flag keys of the chain in `params.path`. A flag requiring itself is the shortest cycle.

### Validation

Every write of a configuration is checked against the project before it is stored, and refused `422 invalid_configuration` with a JSON Pointer to each field to fix: variations of the flag and of the flags it requires, declared attributes and unit types, existing segments, flags that are not archived, operators and values that fit each attribute's type, prerequisite chains, and the limits (`too_many` with `params.max`).

### Switching on and off, the kill switch

A `PUT` that changes nothing SDKs receive but `on` is recorded as `flag.switched_on` or `flag.switched_off`; any other as `flag.configuration_updated`.

The **kill switch**, `POST /flags/{flag}/environments/{environment}/kill` with an optional `reason` of at most 2,000 characters, switches the flag off in the environment so it serves its off variation to everyone, and changes nothing else. It needs no `If-Match`, so it is never refused because the page it was pressed on is old, and it still moves the configuration's version on. It answers `{changed, configuration}`: a flag that is already off changes nothing and records nothing. Its audit entry `flag.killed` carries the reason and is marked as a kill switch, so the audit log lists kill switch uses with the `kill_switch` filter. It is the one write a [protected environment](governance.md#protected-environments) takes directly; every other write that changes what its SDKs receive is refused `403 change_request_required`.

### What reaches SDKs

Each environment has a **ruleset**: its flags, segments and declarations as SDKs evaluate them, with a version that only grows. A write moves the version of every environment whose ruleset it changes: a configuration write its own environment; creating a flag, a change to its variations, automatic exposure or archival, creating or deleting a segment, a change to its conditions or private switch, and declaring or deleting a unit type or attribute, every environment of the project. Deleting an archived flag changes no ruleset, since none holds it. Changes to names, descriptions, tags, owners, lifetimes, rule descriptions and override notes change no ruleset. Archived flags, rule descriptions, override notes and authors never reach a ruleset.

## Revert

`POST /flags/{flag}/environments/{environment}/revert` with `{"version": 4}` **reverts** the flag's configuration in the environment to the version it had at that point of its history, exactly as the audit log recorded it: on or off, the off and fallthrough variations, prerequisites, overrides with their notes and authors, and rules with their identifiers and salts, so the same units fall in every rollout again.

- The version is looked up only in the history of this flag in this environment (`404 version_not_found` otherwise).
- `If-Match` names the configuration's current version, not the one reverted to.
- The configuration is validated as a replace would be, so a variation, segment, attribute or flag removed since refuses the revert, its violations pointing into the configuration it would write.
- A revert that would add or remove a rule serving an experiment, or change which experiment a rule serves, is refused `409 experiment_rules_changed` (see [Experiments](experiments.md#reverts-and-copies-keep-experiment-rules)).
- It is a new change, recorded as `flag.reverted` with the version returned to: the history keeps both what was reverted and the revert. Reverting to what the configuration already is changes nothing and records nothing.
- In a protected environment it is proposed as a change request instead (see [Reverting a protected environment](governance.md#reverting-a-protected-environment)).
- It leaves the flag's definition and the project's segments as they are now.

## Copy and compare

`POST /flags/{flag}/environments/{environment}/copy` with `{"from": "staging", "include_overrides": false}` makes the flag's configuration in this environment what it is in `from`: its rules with their identifiers and salts, so the same units fall in every rollout in both environments, its prerequisites, and its off and fallthrough variations. The target keeps whether the flag is on or off, so a copy never switches it on by accident, and keeps its own overrides unless `include_overrides` asks for the source's, with their notes and authors. `If-Match` names the target's version. The copy is validated as a replace would be; copying from the environment itself is `invalid_configuration`, and a copy that would add or remove a rule serving an experiment in this environment, or change which experiment a rule serves, is `409 experiment_rules_changed`. It is recorded as `flag.configuration_copied` with the source environment and its version.

To compare, `GET /flags?differs_between=staging,production` lists the flags whose configurations differ between two environments in what their rulesets carry: on or off, the off and fallthrough variations, prerequisites, overrides by unit type, unit ID and variation, and rules with their identifiers, conditions and serves, salts included, in order. Rule descriptions, override notes and authors, and versions are not compared. Two environments that differ only there list nothing.

## Listing flags

`GET /flags` lists the project's flags, each with its **flag state** in every environment: `{environment, on, has_rules, has_rollout, has_experiment, last_evaluated_at}`, its `updated_at`, and its `stale_reasons`: every reason it is stale for, as [the stale-flag list](#stale-flags) judges them and in its order, empty for a flag that is not stale and for an archived one.

| Parameter                 | Lists                                                                                                                              |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `q`                       | Flags whose key or name contains the text, whatever its case.                                                                      |
| `type`, `tag`, `owner`    | Flags of one of those types, carrying one of those tags, owned by one of those members.                                            |
| `archived`                | The archived flags instead of the others.                                                                                          |
| `environment` and `state` | Flags whose configuration in that environment is in one of those states: `on`, `off`, has `rules`, a `rollout` or an `experiment`. |
| `differs_between`         | Flags whose configurations differ between two environments (above).                                                                |
| `stale`                   | With `true`, the flags stale for some reason, as [the stale-flag list](#stale-flags) judges them; with `archived`, none.           |
| `stale_reason`            | Flags stale for one of those reasons, as [the stale-flag list](#stale-flags) judges them; with `archived`, none.                   |
| `sort`                    | By `key` (the default) or `name` in byte order, or by `updated`, the last change to the definition first.                          |

Every parameter given applies. `type`, `tag`, `owner`, `state` and `stale_reason` each take up to 50 values by repeating the parameter (`?tag=payments&tag=checkout`) and list the flags matching any of them; a single value lists as it always has. More than 50 values is refused `400 invalid_request`, as is a `type`, `state` or `stale_reason` the API does not know, named in the answer.

Pages hold `limit` flags; `next_cursor` fetches the next page under the same `sort` and filters. Every page's `total` counts the flags its filters list, whichever page it is, so a list can show "51–100 of 137".

In the console, **Flags** in the project navigation lists the project's flags in one environment, chosen above the list with **Environment**: the one the address names, else the one this browser showed last in the project, else the first. Each row shows the flag's name and key, marked **Stale** with its reasons when it is stale, its type, its state in that environment (on or off, and whether it has rules, whether a rule serves a rollout or an experiment), a dot per environment for its state in every environment (each named on hover), owner, tags and last update; a flag opens on its Targeting tab in that environment. The views **All**, **Stale** and **Archived** sit beside the environment. The toolbar searches by text and filters by **State** in the environment shown, **Type**, **Owner** and **Tag**, each taking several values, any of which lists a flag, and by **Differs from** another environment, listing the flags whose configurations differ from the one shown; the Stale view adds **Stale for**, its reasons. The **Flag** and **Updated** column headers order the list by key, name or last update. The footer counts the flags the filters list, 50 a page with **Previous** and **Next**; the view, the filters, the order and the page are kept in the address so a view can be shared. **New flag**, offered to a member holding `flag.edit`, opens a dialog creating a flag of any type: a boolean flag is created with its `true` and `false`, any other starts with two variations to fill in, and the owner is the member creating it unless they choose another member of the project. Creating it opens the flag's page.

A flag's page has a header with the flag's name, then its key (with a copy button), type, owner, lifetime and tags, and the tabs **Targeting**, **Environments**, **Evaluations**, **History** and **Settings**, each its own address; the key in the breadcrumb opens a searchable list of the project's flags, to move to another on the same tab. The header offers **Tester**, **Edit**, which opens Settings, and a menu with **Compare environments**, **Copy configuration from…** (a dialog choosing the environment copied from and the one copied into, written at once as the copy operation above, never into a protected environment), **Revert…**, which opens the history narrowed to changes of a configuration, and archiving, restoring and deleting. **Settings** edits the definition for every environment, its variations included, and holds the danger zone: archiving, restoring and deleting (an archived flag only, typing its key), where a refusal names what still requires the flag. If someone saved the definition while it was open, saving shows who and when with a diff of their change, and offers to reload, losing the edits, or to keep the edits and save them onto the newer version. **Environments** lists the flag in every environment: on or off, how many rules, the rollouts and experiments they serve, and when an SDK last evaluated it, each with **Open**, which opens Targeting there, and **Copy from…**. **Targeting** shows the configuration of one environment, chosen in the environment bar above it (the one the address names, else the one this browser showed last in the project, else the first). A bar pinned at its top while it scrolls names the environment edited, with its state and lock, a switcher to another, how many changes the draft holds, a menu with **Copy targeting from…**, **Compare with another environment** and **Revert…**, and **Discard** and **Save changes**, or **Propose changes** in a protected environment. A line below it says that the targeting applies to that environment only, and that the name, variations and owner are shared by every environment and edited in Settings; every card's title names the environment. While the flag is on, **Kill switch** on the Serving card switches it off at once after a reason of at least 10 characters, showing who used it last and why; in a protected environment it also asks for the flag's key to be typed out.

Everything else on the Targeting tab is a draft of that environment's configuration, saved together: whether the flag is on, the off variation and the fallthrough, the prerequisites, the overrides (each added in a dialog naming its unit type, unit ID, variation and an optional note, replacing the unit's override if it has one) and the rules. A prerequisite, override or rule the draft removes stays in its place struck through, with **Undo**, until the draft is saved or discarded. **Copy targeting from…** fills the draft with another environment's off variation, fallthrough, prerequisites and rules, and its overrides only on request; the environment stays on or off as it is, and the copied rules are new rules, so a rollout gets a new salt when the draft is saved (**Copy configuration from…** in the flag's menu keeps the salts, and writes at once). Each rule holds up to 20 conditions on an attribute (the operators and value inputs follow the attribute's type: lists as chips, full semantic versions, dates and times), on a segment, or on another flag's variation, and serves a variation or a rollout, whose salt is shown and is regenerated only on request, after a warning. Rules reorder by dragging, with their arrow buttons, or with Alt+Arrow Up and Down. **Save** replaces the configuration under the version the draft was loaded at. Leaving the tab, the page or the environment with a draft asks first, and offers to save (or propose) and continue, to discard the draft, or to keep editing; a reload or a closed browser tab asks through the browser. A refusal is shown on the rule and condition it names. If someone saved the configuration meanwhile, saving shows who and when with a diff of their change, and offers to reload and reapply the draft (rules matched by identifier; new cards, and edited cards whose rule they removed, are appended and marked) or to discard it.

The History tab lists every change to the flag, its definition and its configuration in every environment, newest first, narrowed by environment, action and actor (kept in the address); a row opens in place to what it changed and links to its audit entry, and one that changed a configuration offers **Revert to this version**, or to the version before the change (the configuration's first version included), to a member holding `flag_configuration.revert`, confirming against the version the configuration is at now. **Compare environments** shows the flag's configurations in two environments side by side, marking every part SDKs would receive differently, and each side's copy button copies the other side into it as the copy operation above does, the target staying on or off, its overrides replaced only on request.

## Evaluations

SDKs report how often they evaluated each flag in [evaluation summaries](sdks/events.md), and the server counts every flag of every remote evaluation it answers. `GET /flags/{flag}/environments/{environment}/evaluations?from=&to=` reads them per UTC day they were received, by `source`, variation and reason: `sdk` for what SDKs reported, `remote_evaluation` for what the server answered. The two are separate series, never added together: a client SDK is sent every flag at once, whether its application reads it or not, and counts again the ones it reads. `from` and `to` are days, both included; `to` defaults to today and `from` to 29 days before `to`, and a range of more than 90 days is refused `400 invalid_request`. A count stops at the largest 64-bit integer rather than overflow.

`last_evaluated_at`, on the flag's `last_evaluated` and on each flag state of the list, is when an SDK last evaluated the flag in the environment: the end of the latest interval an evaluation summary covered, or the latest exposure recorded, never later than the server received them; null when no SDK ever did. Remote evaluations never move it, so a flag sent to client SDKs in every answer, yet read by no application, still shows as never evaluated.

Both lag the SDKs by the rollup's round of 10 seconds, and by as long as a transaction left open in the database holds the rollups back ([Operations](operations.md#a-long-transaction-holds-the-rollups-back)). A summary row naming a flag deleted since counts in no flag's evaluations.

In the console, a flag's Evaluations tab shows, for the environment chosen in its bar, when an SDK last evaluated the flag there and its evaluations over the last 7, 30 or 90 days (30 by default): as charts, one per UTC day for what SDKs reported and one for remote evaluations, each stacked by variation, or as a table of every count by day, source, variation and reason. The environment, the range and the view are kept in the address.

## Stale flags

`GET /stale-flags` lists the project's stale flags, the ones to clean up, by key in byte order, `limit` per page (50 by default, at most 200) and `cursor` set to the previous page's `next_cursor`. Each item carries the flag's `key`, `name`, `owner`, `lifetime`, `expected_removal_at`, `last_evaluated` in every environment, and its `reasons`, in this order:

| Reason | When |
| --- | --- |
| `lifetime_exceeded` | A temporary flag past its expected removal. |
| `not_evaluated` | No SDK evaluated the flag or recorded an exposure of it in any environment for 30 days. Judged only when the project received an SDK's evaluation summary on one of those days, since an application whose SDKs send none would look unevaluated whatever it reads, and only for a flag created more than 30 days ago, which may not be deployed yet. Remote evaluations do not count (see [Evaluations](#evaluations)). |
| `owner_inactive` | The owner is deactivated, or is neither an instance admin nor holding a grant in the project: nobody is left to ask before deleting the flag. |
| `finished_rollout` | Every environment is on and serves the same variation to everyone, with no prerequisite and no override: through no rule at all, or through a first rule without conditions serving a rollout at 100 %. An environment switched off never counts, so a flag never switched on is not a finished rollout. The code can keep that one variation's branch. |
| `experiment_overdue` | A running experiment on the flag is past its expected end, from the UTC day after it. The item's `experiment` names it with its `expected_end_at`; when several are, the one due earliest. |

`reason` (repeatable) lists only the flags stale for one of the reasons given. Archived flags are never listed. The flags list judges the same reasons: each of its flags carries its `stale_reasons`, and `stale=true` lists only the stale ones under its other filters. The report reads `last_evaluated_at`, so it lags the SDKs as evaluations do. Webhook subscribers receive the same report every week as [the stale-flag digest](webhooks.md#the-stale-flag-digest).

In the console, the flags list's **Stale** view lists the stale flags under the list's other filters, each marked **Stale** with its reasons, and **Stale for** narrows it to the flags stale for any of the reasons checked; the reasons are kept in the address. The address the stale flags once had, `stale-flags`, opens that view with the reasons it named.

## Project figures

`GET /projects/{project}/summary` (`project.read`) answers the counts of a project and its environments, each counted as its own list would list it:

| Field | Counts |
| --- | --- |
| `flags` | `total` flags not archived, the `temporary` ones among them, the `stale` ones as [the stale-flag list](#stale-flags) judges them, and the `archived` ones. |
| `experiments` | The experiments in each status: `draft`, `running`, `stopped`, `archived`. |
| `segments` | The project's segments. |
| `change_requests_awaiting_me` | The open change requests `awaiting_my_decision=true` lists for the caller: those of others, for a member holding `change_request.approve`; 0 for anyone else, a project token included. |
| `sdks_seen_24h` | The rows of [the SDK inventory](sdks/keys.md#which-sdks-use-an-environment) of every environment last seen in the past 24 hours, by the kind of key, `server` or `client`. |
| `environments` | Each environment in environment order: its `flags_on` (flags not archived and on there), `experiments_running` (running experiments a rule there serves, the flag on or off), `sdks_seen_24h`, `sdk_keys` (keys accepted now: neither revoked nor past their expiry, a rotated key still in its overlap counted), `ruleset_version` and `last_changed_at`, when its ruleset last changed, its creation while it has not changed since. |

Every list behind a figure needs `project.read`, so every figure is present. The answer costs a bounded number of queries whatever the number of flags. A project also carries `flag_count` (flags not archived) and `environment_count` beside `member_count`, in `GET /projects` and `GET /projects/{project}`, and an environment its `created_at`.

### Environment order

A project's environments are listed in one order everywhere: the API's lists and every list, strip and bar of the console. A new environment comes after the others. `PUT /projects/{project}/environments/order` with `{"keys": ["production", "staging", "development"]}` puts them in another order; it needs `environment.manage`, the permission creating an environment needs, and answers the environments in the new order, each with its `sort_order`, numbered from 1 when the order changes. `keys` names every environment of the project exactly once: otherwise it is `422 invalid_environment_order`, with `unknown_environment` or `duplicate_environment` at `/keys/{i}` and `missing_environment` at `/keys` naming each environment left out in `params.key`, so an order sent before someone created or deleted an environment is refused. The order is written in one transaction and recorded as `environments.reordered`, with the project as the entity and its keys in order before and after; the order the project already has writes and records nothing. No environment's version moves, since the order belongs to the project, so a rename or protection change based on the version read before a reorder still succeeds. Reordering takes no `If-Match`: of two at once, the last wins.

### Environments in the console

**Environments**, in the sidebar's **Project** group, lists the project's environments in [their order](#environment-order), which every list of environments in the console follows: name, key, protection, the SDK keys accepted now and the day each was created, with a count of the environments and of the protected ones under the table. Those who manage environments put them in order by dragging a row by the handle before its name, or with **Move up** and **Move down** in its menu; the order is saved at once, and should it be refused the list shows the order kept and says why. A row's name opens the environment's page; its menu renames the environment or deletes it, typing its key (a protected one only once unprotected, the menu saying so). **New environment** asks for a key, a name and whether it starts **Protected**, a switch members without `environment.protect` see disabled with what it takes; creating it gives every flag a configuration there, switched off. A protected one is created and then protected; should the protection be refused, the new environment is deleted again and the refusal shown in the dialog, so none is left serving unprotected.

An environment's page has a header with its name, then its key (with a copy button), its protection, the flags on there out of the project's flags not archived, the SDKs seen there in the past 24 hours and when its ruleset last changed, with **Download ruleset** beside it, a dialog saying what the document is before it saves it. The key in the breadcrumb opens a searchable list of the project's environments, to move to another on the same tab. The tabs, each its own address, are:

- **Flags**: the project's flags with their state there, filtered by text, state, type, owner and tag (kept in the address), each opening on its Targeting tab in this environment. In an environment that is not protected each row has a switch, for a member holding `flag_configuration.update`, that switches the flag on or off there under the configuration's version, as the Targeting tab does; a protected environment says that flags are switched through a change request and has no switch.
- **Experiments**: the experiments a rule there serves, with their status, flag and expected end, an overdue or alerting one marked.
- **SDKs**: [the SDK inventory](sdks/keys.md#which-sdks-use-an-environment) of the environment.
- **SDK keys**: [its SDK keys](sdks/keys.md#in-the-console).
- **Settings**: its name, its [protection](governance.md#protected-environments), its ruleset's version with its download, and its deletion.

## Trying a configuration

`POST /environments/{environment}/evaluate` evaluates flags for a context as the environment's SDKs would, with the full reason of each result: the served value and variation, the reason, the rule that served, an error code, and for a rollout the unit's bucket and the rollout's salt. It evaluates every flag that is not archived, or those `flags` names. With a `draft` (`{flag, configuration}`) it evaluates that flag's unsaved configuration in place of its saved one, validated as a replace would be and never stored. It answers the environment's `ruleset_version` beside the results (every write that changes a ruleset moves its version to the greater of the previous version plus one and the server clock in milliseconds, so versions only increase and a version is never handed out twice, even after a database failover or restore that lost recent writes), needs only `project.read`, and records no exposure.

```json
{
  "context": {
    "units": { "user": "u-1001" },
    "attributes": { "plan": "pro", "app_version": "2.4.0" }
  },
  "flags": ["new_checkout"]
}
```

A unit ID over 256 bytes, or an attribute holding a string over 1,024 bytes, is refused `422 invalid_context`.

In the console, **Tester** on a flag's page (or the `t` key) opens a wide sheet over the Targeting tab that evaluates the flag in the environment edited for a context of units and typed attributes: against the saved configuration, or with **Use unsaved draft** against the draft being edited, which is never saved. It shows the value, the variation, the reason, the rule that served, for a rollout the unit's bucket and the salt, and whether an override decided. **Evaluate in all environments** evaluates the same context in every environment of the flag, against what each has saved (the draft too for the environment edited, when it is used), and lists the results side by side. The last 10 contexts evaluated in a project are kept in this browser to pick again. The tester needs only read access, so a viewer can answer why a user sees what they see.

## Editing at the same time

Every flag definition and every flag configuration carries a `version`, which counts its accepted changes from 1 and is answered as an `ETag` (`"7"`) on every read of it and every write. Every update, replace, delete, archive, restore, revert, copy and salt regeneration names the version it was based on in `If-Match` (`"7"` or `7`), read as HTTP reads it: `*` matches any entity that exists, a list (`"6", "7"`) matches when it holds the current version, and a weak tag (`W/"7"`) matches nothing, so it is refused `412`; the kill switch and the writes of a single override need none. A write without it is refused `428 precondition_required`, a header that is neither `*` nor a list of entity tags `400 invalid_request`, and one based on a version that moved on `412 version_mismatch`, whose `current_version` is the version now: two people editing the same flag never overwrite each other unseen. Both are judged after the request is validated, so a write that is invalid as well says what to fix first. A write that changes nothing stores nothing, keeps the version and records nothing, and answers the entity as it is. Segments, projects, environments, unit types and attributes behave the same way. A version counts one entity's life: deleting a flag and creating another under its key starts again at 1, so a version held from before the deletion can name the new flag's version. Read an entity again after it was deleted and created anew; a change request of the deleted flag goes with it.

In the console, a save meeting a newer version shows who saved it and when, with a diff of their change, in place of a refusal. The configuration editor offers to reload and reapply the draft or to discard it; the flag definition, segment, project settings, environment, unit type and attribute forms offer to reload, losing the edits, or to keep the edits and save the fields changed onto the newer version, which keeps the other change in every field the member left alone.

## History

Every accepted write records one audit entry, with the whole definition or configuration, version included, before and after it; this is what revert reads. Flags record `flag.created`, `flag.updated`, `flag.archived`, `flag.restored` and `flag.deleted`, and per environment `flag.switched_on`, `flag.switched_off`, `flag.configuration_updated`, `flag.override_set`, `flag.override_removed`, `flag.salt_regenerated`, `flag.killed`, `flag.reverted` and `flag.configuration_copied`. A flag's history across its environments is `GET /projects/{project}/audit?entity_id={flag id}` (see [The audit log](access.md#the-audit-log)).
