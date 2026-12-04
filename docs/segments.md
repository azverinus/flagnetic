---
title: "Segments"
description: "Reusable, named sets of conditions on context attributes that rules include with in_segment and not_in_segment."
---

# Segments

A **segment** is a reusable, named set of conditions on context attributes, such as "customers on a paid plan in Europe". A rule names it with an `in_segment` or `not_in_segment` condition instead of repeating its conditions, and every rule naming it follows when it changes. Segments live under `/api/v1/projects/{project}/segments`; editing one needs `segment.edit` and deleting one `segment.delete` (see [Access](access.md#permissions)).

## What a segment holds

| Field | Rule |
|---|---|
| `key` | A lowercase letter, then lowercase letters, digits, `-` and `_`, at most 64 in all. Unique in the project and never changes. |
| `name`, `description` | A name of 1 to 200 characters, a description of at most 2,000. |
| `private` | Whether it is a **private segment** (below). |
| `conditions` | At most 20 attribute conditions, all of which must hold for a context to be in the segment. |

A segment holds attribute conditions only: each names an attribute or unit type the project declares, an operator defined for its type and a value that operator accepts, as [Targeting](targeting.md) lists them. Segments do not nest, and do not name flags: a condition of kind `in_segment`, `not_in_segment` or `prerequisite` in a segment is refused. A segment with no conditions holds every context.

`POST /segments` creates one (`409 already_exists` for a key in use), and `PATCH /segments/{segment}` changes its name, description, private switch or conditions, which are replaced as a list; sending a new key is `immutable`. What does not fit is refused `422 invalid_segment`, each violation pointing at its field.

## Private segments

A private segment's conditions never leave the server: only server-side evaluation uses it. A client SDK key learns the value a rule naming it serves to a context the client sends, and nothing about which rule served it or why.

## Where a segment is used

`GET /segments` lists the project's segments by key, each with a `usage_count`: how many flags have a rule naming it, archived flags included, each flag counted once whatever its environments. `GET /segments/{segment}/usages` lists every rule naming it: one reference per flag, environment and rule, by flag key, environment order and rule position, each with its `rule`: the rule's `id`, its `position` among the configuration's rules (from 1, in evaluation order) and its `description`.

A rule naming a segment that does not exist is refused `unknown_segment`. A segment that a rule still names, an archived flag's included, is not deleted (`409 in_use`, `references` naming each flag, environment and rule, as the usages do), since the rule would name nothing and a restored flag would come back broken.

## Changes and history

Every segment carries a `version` answered as an `ETag`; changing or deleting one names the version it was based on in `If-Match` and is refused `428 precondition_required` without it and `412 version_mismatch` once someone else changed it, as for flags (see [Editing at the same time](flags.md#editing-at-the-same-time)). Creating or deleting a segment, and changing its conditions or private switch, moves the ruleset of every environment of the project on; a new name or description does not. Each accepted write records `segment.created`, `segment.updated` or `segment.deleted` with the segment before and after it.

## In the console

**Segments** in the project navigation lists the project's segments with whether each is private, how many conditions it holds, how many flags use it and when it was last changed. The toolbar above the list searches the key or name and filters by a **Private** facet (private, not private, or both); the filters are kept in the address. **New segment**, offered to a member holding `segment.edit`, opens a dialog asking for the name, key, description and private switch; creating the segment opens its page on **Definition**, where its conditions are added. Each condition names an attribute or unit type, an operator of its type and a value typed for it, as a rule's conditions do (see [Targeting](targeting.md)).

A segment's page names its key, how many conditions it holds, how many flags use it and who changed it last and when, and has three tabs, each with its own address:

- **Definition** edits the segment as a draft: its details (name, description, private switch; the key never changes) and its conditions, which also read as one sentence above them. **Save** sends what changed under the version the page was opened at, and while flags use the segment it names them and asks first, since their rules follow the change; leaving with unsaved changes asks first; a refusal is shown on the field or condition it names. While a protected environment's rules use the segment, a banner says so up front, and a change to the conditions or the private switch is proposed as a change request (**Propose changes**); a new name or description is saved at once. If someone saved the segment meanwhile, saving shows who and when with a diff of their change, and offers to reload, losing the edits, or to keep the edits and save them onto the newer version.
- **Used by** lists every rule naming the segment, archived flags included: the flag, a link to it in that environment, the environment, and the rule by its number and description, such as "Rule 2, Beta testers on recent apps".
- **History** lists the segment's audit entries, newest first; a row opens in place to what it changed.

The page's **More actions** menu holds **Clone**, which opens the create dialog filled from the segment (its key and name marked as a copy) and creates a new segment with the same conditions, and **Delete**, offered to a member holding `segment.delete` and refused while a rule names the segment, naming each flag, environment and rule.
