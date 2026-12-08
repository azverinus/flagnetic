# The console

The console is a React single-page app in `apps/console`, built into the Flagnetic binary. This page is for whoever adds or changes a screen: how a screen is laid out, which primitive holds what, and the copy rules. Read it before writing a route; ESLint refuses the mistakes it names.

## The shell

Every signed-in screen has the same frame of two zones:

1. **The sidebar** floats at the left: the project switcher, then every screen of the project in groups (Project: Overview, Flags, Segments, Experiments, Environments, Change requests, Attributes, Unit types; Activity: Audit log, Event volume), then two folding groups, Settings (the project's settings screens) and Instance (instance admins only), then the account row. A folding group opens by itself while one of its screens is open and otherwise remembers whether the member left it open. The sidebar shows what the member may open and nothing else; groups never appear in addresses. Under 768 px it becomes a drawer; folded, it is an icon rail.
2. **The page** sits in a frame beside the sidebar, under a header with the sidebar toggle and the breadcrumb. It is composed from the primitives below and is the only zone a screen author writes. A choice that changes what the whole page shows belongs to the page itself, in the places the next table names; nothing beside the page holds one.

## Opening a screen

A screen opens whole: its route reads what it shows before the router shows it, and the screen before it stays until then. A new route declares a `loader` that calls `readAhead` (`src/lib/read-ahead.ts`) with every query its component and the parts of it read first, including those a dialog opened from it needs at once:

```ts
loader: ({ context, params: { project } }) =>
  readAhead(context, (read) => [read(flagsQuery(project)), read(environmentsQuery(project))]),
```

The component still reads through `useQuery`; the loader only fills the cache. A read that fails or takes longer than a second does not hold the screen back, so the screen keeps its error and its `Skeleton` for those. While a navigation waits, the shell draws a thin line across the top of the window.

`tests/accessibility.spec.ts` opens every screen and create dialog with the API answering as over a network, and fails one that shows a placeholder or moves after it is painted.

## Where a second-level choice goes

| The choice                                                                          | Goes to                                                                       |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Which screen of an area (project settings, instance)                                | The sidebar, a link in the area's folding group                               |
| Which part of one page (personal settings; a flag's or an environment's tabs)       | Page-level tabs in the address (`TabLinks`)                                   |
| Which environment a list shows (the flags list)                                     | An `EnvironmentPicker` above the list                                         |
| Which environment an object shows (a flag's or an experiment's)                     | The `EnvironmentBar` under the object's tabs                                  |
| Which saved slice of a list (all, stale, archived; awaiting my decision, mine, all) | A `SegmentedControl` in the row above the list's `Toolbar`                    |
| Narrowing a list by facets                                                          | The list's `Toolbar`, a `FacetFilter` per facet                               |
| A period (the dates of a log, the days of a chart)                                  | An `OptionPicker` in the list's `Toolbar`, a `DayRangePicker` above the chart |
| Search and sort                                                                     | The list's `Toolbar`, or a `SortHeader` on the column                         |
| Showing the same data as a chart or a table                                         | A `SegmentedControl` beside the `DayRangePicker`                              |

Facets apply at once and each writes its own search parameter, so a filtered list has an address. A list's saved slices are _views_; the word never names an exposure.

## Primitives

All live in `apps/console/src/components/ui/`. A screen uses them and sets no width, centring, page padding or uppercase of its own.

**`Page`** owns the width and the padding. `measure="full"` fills the page up to 1600 px, for lists and objects; `measure="form"` keeps a 672 px reading measure, for forms and short notices. Both are left-aligned, so content starts at the same edge on every screen. Loading, error, not-found and forbidden states render through it too.

```tsx
<Page measure="full">
  <PageHeader title={t`Flags`} actions={<Button>…</Button>} />…
</Page>
```

**`PageHeader`**: title (cut after one line, on a phone after two), optional description, actions, an optional "more" menu. At most one filled button; destructive actions are outlined or in the menu. `icon` stands before the title, in a large `IconTile` (an auth provider's); `badge` sits beside the title (Archived); `meta` is the line of facts under it, separated by dots, an absent fact left out.

```tsx
<PageHeader
  title={flag.name}
  badge={<Badge variant="muted">Archived</Badge>}
  meta={[<CopyableValue value={flag.key} />, typeName, owner]}
/>
```

**`Card`, `CardHeader`, `CardContent`** are the only section surface. Do not draw your own bordered box. A list's card (`list`) keeps a minimum height so a short list does not shrink the page to a strip. `badge` sits beside the title.

```tsx
<Card>
  <CardHeader title={t`Prerequisites`} description={t`Flags that must serve first.`} />
  <CardContent>…</CardContent>
</Card>
```

**`TabLinks`** (`components/ui/tabs.tsx`): page-level tabs that are links, so each part of the page has its own address; the current one is marked as the current page, and a tab may carry a `count`. `Tabs` is the same pill for views inside one card.

```tsx
<TabLinks
  label={t`Webhook`}
  links={[
    { to: "…/settings", label: t`Settings` },
    { to: "…/deliveries", label: t`Deliveries`, count: 12 },
  ]}
/>
```

**`Dialog`** is centred, `size` `md` (32rem, the default), `lg` (42rem) or `2xl` (48rem); its body scrolls under a fixed heading and its actions (`DialogActions`) are pinned at the bottom. A click outside never closes it. With `dirty`, or a `DialogForm` inside with `dirty`, Escape, the close button and Cancel ask "Discard changes?" first.

```tsx
<Dialog open={open} onOpenChange={setOpen} title={t`Create flag`} size="lg">
  <DialogForm
    onSubmit={submit}
    onCancel={() => setOpen(false)}
    submitLabel={t`Create`}
    dirty={form.formState.isDirty}
  >
    …
  </DialogForm>
</Dialog>
```

**`Sheet`** slides in from the right, `size` `md` (28rem, the default) for one row's form or `wide` (48rem) for a table beside the page, such as the tester's answers or an audit entry.

**`LeaveGuard`** asks before unsaved work is left behind: any navigation in the console (a route, a tab, the environment in the address) opens a question with **Discard changes** and **Keep editing**, plus **Save and continue** (or a `saveLabel` such as "Propose and continue") where the page passes `onSave`, a save that answers whether it saved; a save that does not go through keeps the member on the page. Closing or reloading the browser's tab asks the browser's own question. `keeps` lets through a navigation that leaves the page on screen. **`UnsavedChangesBar`** is the bottom bar of a form with unsaved changes, saying how many when given `count`; it asks through a `LeaveGuard`, configured by `leave`.

```tsx
<UnsavedChangesBar
  dirty={dirty}
  count={changes}
  onDiscard={discard}
  onSave={save}
  leave={{ onSave: saveAndAnswer, saveLabel: t`Propose and continue` }}
/>
```

**`EnvironmentPicker`**: a button naming the environment a page shows ("Environment: Production", a lock when protected, the lamp when `states` are given) that opens a searchable list of every environment. `useEnvironmentInAddress(project, environments)` (`lib/`) holds the choice in the `environment` search parameter: the one the address names, else the one this browser showed last in the project, else the first in the project's order; it writes that to the address and remembers it, and `choose` drops the page's `cursor`.

```tsx
const { environment, choose } = useEnvironmentInAddress(project, environments);
<EnvironmentPicker environments={environments} value={environment} onChange={choose} />;
```

**`EnvironmentBar`**: an object's environments as chips in the project's order, as many as fit (at most `max`, 6), each with its lock and lamp; the rest under "More (N)" with a search. The environment in force is pressed and never hidden: beyond the row, it takes the last chip's place. Apply a choice through the address, so a `LeaveGuard` sees it.

**`StateCell`**: a flag's state in one environment, the lamp over "Rules · Rollout · Experiment", or "No rules" when only the fallthrough serves. **`EnvironmentStrip`**: one dot per environment in the project's order, filled where the flag serves and hollow where it does not, each naming its environment and state in a tooltip and to a screen reader; it stands for every environment in one narrow column.

```tsx
<StateCell state={flag.states.find((state) => state.environment === environment)} />
<EnvironmentStrip environments={environments} states={flag.states} />
```

**`Banner`**: a notice in the tone `info`, `warning` or `error`, with a title, text and an `action`. `role="alert"` for one that follows the member's action, `role="status"` for one that comes and goes; without a role it is a region named by its title.

```tsx
<Banner
  tone="warning"
  title={t`A protected environment uses this segment`}
  action={<Button variant="outline">…</Button>}
>
  Changes are proposed for review.
</Banner>
```

**`DangerZone`** and **`DangerZoneRow`**: the card of an object's destructive actions, each row its explanation and an outlined destructive button.

```tsx
<DangerZone>
  <DangerZoneRow
    title={t`Archive this flag`}
    description={t`SDKs stop receiving it.`}
    action={<Button variant="destructive">…</Button>}
  />
</DangerZone>
```

**`StatCard`**: a dashboard figure, its label, the number large, a line under it, the whole card a link with `link`.

```tsx
<StatCard
  label={t`Flags`}
  value={formatNumber(i18n, 37)}
  sub={t`4 temporary`}
  link={{ to: "/projects/$project/flags", params: { project } }}
/>
```

**`KeyValue`** and **`KeyValueItem`**: facts as a definition list, the term beside the value (`layout="rows"`) or above it, flowing across the width (`layout="columns"`); `named` names each value by its term.

```tsx
<KeyValue layout="columns">
  <KeyValueItem term={t`Status`}>{statusName}</KeyValueItem>
</KeyValue>
```

**`ChoiceCards`**: one choice among a few that each need a sentence, as radio cards with a title and a description. A card may carry an `icon` and a `badge`; `options` may be groups, each with its own label.

```tsx
<ChoiceCards
  label={t`Kind`}
  value={kind}
  onChange={setKind}
  columns={3}
  options={kinds.map((k) => ({ value: k, title: nameOf(k), description: descriptionOf(k) }))}
/>
```

**`Guide`** and **`GuideStep`** (`guide-step.tsx`): a setup done in numbered steps, each a card that folds to one line saying what is set (`summary`), what it lacks (`missing`) and whether it holds edits not saved (`unsaved`). The page keeps one step open and decides which comes next; a folded step stays mounted, so nothing typed is lost.

```tsx
<Guide>
  <GuideStep
    number={2}
    title={<Trans>Connection</Trans>}
    done={lacks === 0}
    missing={lacks}
    summary={<ConnectionSummary provider={provider} />}
    open={open === 2}
    onToggle={() => setOpen(open === 2 ? null : 2)}
  >
    <ProviderConnection provider={provider} />
  </GuideStep>
</Guide>
```

**`CopyList`** and **`CopyRow`** (`components/copy-list.tsx`): values to enter somewhere else, each under the name the other side gives its field, with a button that copies it.

**`TagsInput`**: a field of several short values (email domains, group names), each a tag with a button that removes it. `split` takes what was typed or pasted apart, `check` refuses a value and says why.

**`ExpandableHistory`** (`components/expandable-history.tsx`): an object's audit entries as rows that open in place to what they changed; `expanded` adds the actions of an open row (Revert to this version), `actions` a control at the end of every row.

```tsx
<ExpandableHistory
  caption={t`History of the flag`}
  entries={entries}
  place={place}
  expanded={(entry) => <RevertButton entry={entry} />}
/>
```

**`Toolbar`**: one row with search, then the facets, then "Reset" while any facet is set, then the list's own controls at the end (`actions`).

```tsx
const reset = useSearchFacetsReset(["type", "tag"]);
<Toolbar
  search={{ value: q, onChange: setQ, placeholder: t`Key or name` }}
  facets={
    <>
      <FacetFilter label={t`Type`} options={types} {...useSearchFacet("type")} />
      <FacetFilter label={t`Tag`} options={tags} {...useSearchFacet("tag")} />
    </>
  }
  {...reset}
/>;
```

**`FacetFilter`** (`facet-filter.tsx`): a dashed button with the facet's name opening a checklist (`mode="multiple"`, the default) or a radio list (`mode="single"`), with a search past eight options and "Clear". The button shows the option in force or "N selected". `useSearchFacet(param)` holds it in a search parameter: one value is the plain parameter, several are the parameter repeated (`?type=string&type=json`), and a change drops the page's `cursor`.

**`SegmentedControl`**: two to four views of one list or ways to show it, as toggle buttons (`aria-pressed`). By default its choice is the search parameter `param`, the first option being the plain address; `value` and `onValueChange` make it controlled.

```tsx
<SegmentedControl
  label={t`View`}
  param="view"
  options={[
    { value: "all", label: t`All` },
    { value: "stale", label: t`Stale` },
  ]}
/>
```

**`OptionPicker`**: a button reading "Range: Last 30 days" that opens a radio menu, for a choice that changes what a card or page shows. `DayRangePicker` (`components/daily-chart.tsx`) is the range of the daily charts.

```tsx
<OptionPicker label={t`Range`} value={days} options={ranges} onChange={setDays} />
```

**`ListFooter`**: under a list, "1–12 of 37 flags" where the list answers a total, "12 flags" otherwise, then Previous and Next; a missing handler disables its button.

```tsx
<ListFooter
  label={t`Pages of flags`}
  count={items.length}
  total={total}
  items={(n) => t`${plural(n, { one: "# flag", other: "# flags" })}`}
  onNext={next}
/>
```

**`Table`**: the list's table, with tabular numbers. Where a row has a page, a sheet or a dialog of its own, spread `opensRow` (`row-open.ts`) on the link or button that opens it: a click anywhere in the row then presses it, other controls in the row keep their own clicks, and the link stays what the keyboard and a screen reader use. Never put a click handler on the row itself.

```tsx
<Link {...opensRow} to="/projects/$project/flags/$flag" params={{ project, flag: flag.key }}>
  {flag.name}
</Link>
```

**`SortHeader`** (`sort-header.tsx`): a column's header as the button that sorts the list by it, or as a menu when the column sorts several ways; pass the column's order to `Table`'s `sorted` so the header carries `aria-sort`.

**`Lamp`**: the state lamp, a filled dot when an environment serves the flag and a hollow one when it does not, always followed by the word. Use it where an environment's serving state is named and nowhere else; protection is a lock beside the name.

```tsx
<Lamp on={environment.on} />
```

**`SplitBar`**: one bar of segments in the series colours with a legend of name and share, for a rollout or an experiment's weights.

**`Badge`**: lifecycle words (Draft, Running, Archived) in the secondary role; a semantic colour only where the state asks for action.

**`ExperimentalBadge`** (`components/experimental-badge.tsx`): marks what belongs to an experimental feature, as the `badge` of its card or page or beside its name in a row. While the feature is off, what belongs to it is not shown at all: ask `useExperimentalFeature("passkeys")` (`lib/experimental-features.ts`), and do not read ahead what is not shown.

```tsx
const on = useExperimentalFeature("passkeys");
if (!on) return null;
return <SettingsSection title={<Trans>Passkeys</Trans>} badge={<ExperimentalBadge />} />;
```

**`IconTile`**: the bordered square an icon stands in at the start of a row, such as a passkey's or a provider's; `large` is the one of a page's title.

**`OneLine`**: a name, key or URL held to one line at a set width (`sm`, `md`, `lg`) and cut with an ellipsis, whole in `title`; `mono` for a key. It is how a table cell or a badge caps a value a person typed.

**`Moment`** (`components/moment.tsx`): a date and time in the member's language. `relative` reads as how long ago up to seven days; the full time is always in `title`. `day` is the date alone. `full` is the exact time in mono, for records such as the audit log.

**`FormPage`, `Field`, `SettingsSection`, `EmptyState`, `Details`** cover forms, settings blocks, an empty list and an inline "Details" disclosure.

A measure the kit does not offer is a reason to extend the kit, not to write a class in a route. `max-w-full` (a child not outgrowing its parent) is the one `max-w-` class allowed outside the kit.

## Tokens and type

Colours are tokens in `apps/console/src/styles.css`; use the token, never a hex value or a palette colour.

| Token                                             | Light                                  | Dark                                   | Use                                         |
| ------------------------------------------------- | -------------------------------------- | -------------------------------------- | ------------------------------------------- |
| `--background`                                    | `oklch(1 0 0)`                         | `oklch(0.145 0 0)`                     | the window and the page                     |
| `--sidebar`                                       | `oklch(0.985 0 0)`                     | `oklch(0.205 0 0)`                     | the floating sidebar, the frame of the page |
| `--card`, `--popover`                             | `oklch(1 0 0)`                         | `oklch(0.175 0 0)`, `oklch(0.205 0 0)` | sections, menus                             |
| `--raised` (`--muted`, `--secondary`, `--accent`) | `oklch(0.97 0 0)`                      | `oklch(0.235 0 0)`                     | table header, hovered row, tab list         |
| `--border`                                        | `oklch(0.922 0 0)`                     | white at 10%                           | hairlines                                   |
| `--input`                                         | `oklch(0.87 0 0)`                      | white at 18%                           | field borders                               |
| `--foreground`                                    | `oklch(0.145 0 0)`                     | `oklch(0.985 0 0)`                     | text                                        |
| `--foreground-secondary`                          | `oklch(0.439 0 0)`                     | `oklch(0.8 0 0)`                       | secondary text                              |
| `--muted-foreground`                              | `oklch(0.505 0 0)`                     | `oklch(0.74 0 0)`                      | meta text                                   |
| `--primary`                                       | `oklch(0.205 0 0)`                     | `oklch(0.922 0 0)`                     | the primary action, selection               |
| `--primary-ink`                                   | `--foreground`                         | `--foreground`                         | text that marks a link or a success         |
| `--ring`                                          | `oklch(0.556 0 0)`                     | `oklch(0.556 0 0)`                     | focus ring                                  |
| `--state-on`                                      | `#16a34a`                              | `#4cc38a`                              | serving state, a passed test sign-in        |
| `--state-risk`                                    | `#b45309`                              | `#e2a336`                              | a state that asks for attention             |
| `--destructive`                                   | `#cc2222`                              | `#e85a5e`                              | destructive actions                         |
| `--series-1` to `--series-4`                      | greys from `0.205` to `0.75` lightness | greys from `0.922` to `0.45` lightness | variations in bars and charts               |

The console has no brand colour. The primary action is black in the light theme and white in the dark one; colour appears only where a state calls for it. The one exception is the icon of an auth provider: `ProviderIcon` draws it in the vendor's own colours, which are not tokens, because vendors do not let their marks be recoloured. A mark that is black on white by its vendor's rules follows the text colour, so it turns white in the dark theme.

State colours are always paired with a word or an icon. Both themes must pass axe.

Type is Geist and Geist Mono, bundled by the build (no request leaves the instance). Page title 24/28 at 600; card title 16/24 at 500; body and controls 14/20; labels 14 at 500; meta 12 to 13, muted; keys and identifiers 12.5 in mono. 600 is for page titles only. Radius is 10 for controls, 14 for cards, the sidebar and the page frame, 4 to 6 for tags and keycaps. Tables and counts use tabular numbers.

## Copy

- Every string a member reads is a Lingui message with its `ru-RU` translation, in the same change.
- A hint is one sentence of at most 120 characters. It stands under its control, never between the label and the control, so that fields side by side line up. Longer content that matters goes under a `Details` disclosure; a hint that restates its label is deleted.
- A page description appears only where it adds to the title.
- Sentence case everywhere. No uppercase styling.
- An empty list shows its create action in the empty state only.
- Use the terms of `docs/glossary.md` verbatim: _state lamp_, _view_ (never for an exposure).

## Running and checking

```bash
task web:dev       # serve the console with live reload, proxying to a binary at FLAGNETIC_URL
task web:check     # typecheck, lint, format-check, unit tests and catalog check
task web:extract   # extract messages into the catalogs after changing a string
task web:e2e       # Playwright against the real binary and a throwaway PostgreSQL
```

While working, run one test file with `pnpm --dir web --filter @flagnetic/console exec vitest run <file>`. The accessibility sweep checks every routed screen in both themes for axe violations, sideways scroll at 768 px and 390 px, and overlapping controls.

## The lint rule

`web/eslint.config.js` fails a class-name string in a route or a screen component (anything outside `components/ui/`) that contains `max-w-` (except `max-w-full`), `mx-auto`, `p-6`, `px-6`, `pt-6` or `uppercase`, with or without a variant prefix or the important modifier. The message names the primitive to use. `apps/console/src/test/screen-classes.test.ts` holds a failing and a passing screen, so loosening the rule fails a test.
