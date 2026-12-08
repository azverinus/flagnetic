import type { AuthProvider, GroupMappings, Project, Role } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PlusIcon, UsersIcon, XIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";

import { StepActions } from "@/components/provider-connection";
import { Code, ProviderTypeName } from "@/components/provider-facts";
import { QueryError } from "@/components/query-error";
import { ScimGroups } from "@/components/scim-groups";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { FormRefusal } from "@/components/ui/form-page";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { roleName } from "@/lib/access-names";
import { providerType, sendsGroups } from "@/lib/auth-providers";
import {
  bodyOf,
  checkRows,
  groupMappingsQuery,
  type MappingRow,
  mappingRows,
  newRow,
  projectLabel,
  replaceGroupMappings,
  type RowErrors,
  runSummary,
  type SavedMappings,
  sameMappings,
} from "@/lib/group-mappings";
import { formRefusal } from "@/lib/problem-messages";
import { meQuery, projectsQuery, rolesQuery } from "@/lib/queries";
import { scimGroupsQuery } from "@/lib/scim";

/** The role list's entry that is no role: no role of the server can be called this. */
const instanceAdmin = "/instance-admin";

/** Who gets what through the provider, while the step is folded. */
export function AccessSummary({ provider }: { provider: AuthProvider }) {
  const { i18n } = useLingui();
  const mappings = useQuery(groupMappingsQuery(provider.slug));
  const projects = useQuery(projectsQuery);
  if (!mappings.data) return null;
  if (mappings.data.items.length === 0) return <Trans>Nobody gets a role through it yet</Trans>;
  return mappings.data.items.map((mapping, index) => {
    const who = mapping.all_members ? <Trans>Every member</Trans> : <Code>{mapping.group}</Code>;
    const role = roleName(i18n, mapping.role ?? "");
    const project = projectLabel(projects.data ?? [], mapping.project ?? "");
    return (
      <span key={index}>
        {index > 0 ? " · " : null}
        {mapping.instance_admin ? (
          <Trans>{who}: Instance admin</Trans>
        ) : (
          <Trans>
            {who}: {role} in {project}
          </Trans>
        )}
      </span>
    );
  });
}

export type ProviderAccessProps = {
  provider: AuthProvider;
  /** Whether the provider is being set up, so a save goes on to the next step. */
  draft: boolean;
  /** The rows are saved and applied, or there was nothing new to save and `changed` is false. */
  onSaved: (changed: boolean) => void;
  /** Told whether the rows hold edits not saved yet. */
  onDirty: (dirty: boolean) => void;
};

/**
 * What people may do once the provider let them in: a row gives a role in a
 * project, or instance admin, to a group or to every member the provider
 * knows. Saving replaces the whole list and the server runs it at once for
 * every member the provider knows, so the step says how many grants that
 * made and removed.
 */
export function ProviderAccess(props: ProviderAccessProps) {
  const { provider } = props;
  const mappings = useQuery(groupMappingsQuery(provider.slug));
  const projects = useQuery(projectsQuery);
  const roles = useQuery(rolesQuery);
  const pushed = useQuery(scimGroupsQuery(provider.slug));
  const failed = [mappings, projects, roles].find(
    (read) => read.isError && read.data === undefined,
  );

  return (
    <>
      <ScimGroups provider={provider.slug} />
      {failed ? (
        <QueryError error={failed.error} onRetry={() => void failed.refetch()} />
      ) : mappings.data === undefined || projects.data === undefined || roles.data === undefined ? (
        <Skeleton aria-busy className="h-24 w-full" />
      ) : (
        <GroupMappingsForm
          {...props}
          saved={mappings.data}
          projects={projects.data}
          roles={roles.data}
          pushesGroups={(pushed.data?.length ?? 0) > 0}
        />
      )}
    </>
  );
}

function GroupMappingsForm({
  provider,
  draft,
  onSaved,
  onDirty,
  saved,
  projects,
  roles,
  pushesGroups,
}: ProviderAccessProps & {
  saved: SavedMappings;
  projects: readonly Project[];
  roles: readonly Role[];
  /** Whether the directory pushed groups, which a row can name whatever a sign-in sends. */
  pushesGroups: boolean;
}) {
  const { i18n, t } = useLingui();
  const queryClient = useQueryClient();
  const { slug, display_name: name } = provider;
  const type = providerType(provider);
  const [rows, setRows] = useState<MappingRow[]>(() => mappingRows(saved.items));
  // The list the rows were built from: a save names its version, so a list
  // that changed meanwhile is refused instead of put back as the member saw it.
  const [base, setBase] = useState(saved);
  const edited = !sameMappings(rows, base.items);
  const moved = saved.etag !== base.etag;
  if (moved && (!edited || sameMappings(rows, saved.items))) {
    // Nothing of the member's is lost by taking the list as it is now.
    setBase(saved);
    if (edited === false) setRows(mappingRows(saved.items));
  }
  const changedMeanwhile = moved && edited && !sameMappings(rows, saved.items);
  // What the form found wrong, once a save was tried.
  const [errors, setErrors] = useState<(RowErrors | undefined)[]>();
  const [summary, setSummary] = useState<string>();
  const dirty = !sameMappings(rows, saved.items);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);

  const save = useMutation({
    mutationFn: (body: GroupMappings) => replaceGroupMappings(slug, body, base.etag),
    meta: { toast: false },
    onError: () => {
      // A refusal may be the list having moved on: read it, so the form can say so.
      void queryClient.invalidateQueries({ queryKey: groupMappingsQuery(slug).queryKey });
    },
    onSuccess: async ({ run, etag }, body) => {
      const next = { items: body.items, etag };
      // A read started before the save would otherwise land after it and put
      // the list from before the save back on screen.
      await queryClient.cancelQueries({ queryKey: groupMappingsQuery(slug).queryKey });
      queryClient.setQueryData(groupMappingsQuery(slug).queryKey, next);
      setBase(next);
      // Members' grants changed under every project.
      void queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey });
      void queryClient.invalidateQueries({ queryKey: ["members"] });
      // A mapping to instance admin may have promoted or demoted the caller.
      void queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
      const done = runSummary(i18n, run);
      setSummary(done);
      toast.success(t`The roles of ${name} are saved and applied.`);
      onSaved(true);
    },
  });

  const edit = (next: MappingRow[]) => {
    setRows(next);
    setErrors(undefined);
    setSummary(undefined);
    save.reset();
  };
  const change = (id: string, patch: Partial<MappingRow>) =>
    edit(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  // The only project there is needs no choosing.
  const add = (allMembers: boolean) =>
    edit([
      ...rows,
      { ...newRow({ allMembers }), project: projects.length === 1 ? projects[0]!.key : "" },
    ]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found = checkRows(i18n, rows);
    if (found.some((row) => row !== undefined)) {
      setErrors(found);
      return;
    }
    if (dirty) save.mutate(bodyOf(rows));
    else onSaved(false);
  };

  const pointers = rows.flatMap((_, at) =>
    ["group", "project", "role", "instance_admin"].map((field) => `/items/${at}/${field}`),
  );
  const namesGroups = sendsGroups(type) || pushesGroups || rows.some((row) => !row.allMembers);
  const github = type === "github";

  return (
    <form noValidate onSubmit={submit} className="flex min-w-0 flex-col gap-4">
      {rows.length === 0 ? (
        <p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">
          <Trans>Nobody gets a role through {name} yet. A new member would see no project.</Trans>
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          <div
            aria-hidden
            className="grid grid-cols-[minmax(0,1fr)_10rem_minmax(0,1fr)_2rem] gap-2 text-xs text-muted-foreground max-sm:hidden"
          >
            <span>
              <Trans>Who</Trans>
            </span>
            <span>
              <Trans>Role</Trans>
            </span>
            <span>
              <Trans>Project</Trans>
            </span>
          </div>
          <ul aria-label={t`Roles given through the provider`} className="flex flex-col gap-2">
            {rows.map((row, index) => (
              <MappingRowFields
                key={row.id}
                row={row}
                index={index}
                github={github}
                projects={projects}
                roles={roles}
                errors={errors?.[index]}
                refusal={save.error}
                onChange={(patch) => change(row.id, patch)}
                onRemove={() => edit(rows.filter((other) => other.id !== row.id))}
              />
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => add(true)}>
          <PlusIcon aria-hidden />
          <Trans>Add a role for every member</Trans>
        </Button>
        {namesGroups ? (
          <Button type="button" variant="outline" onClick={() => add(false)}>
            <PlusIcon aria-hidden />
            {github ? <Trans>Add an organization or team</Trans> : <Trans>Add a group</Trans>}
          </Button>
        ) : null}
      </div>
      <p className="text-sm text-muted-foreground">
        {github ? (
          <Trans>
            An organization is written <Code>acme</Code>, a team <Code>acme/backend</Code>.
          </Trans>
        ) : namesGroups ? (
          <Trans>A group is matched exactly as the provider spells it, case included.</Trans>
        ) : (
          <Trans>
            <ProviderTypeName type={type} /> sends no groups, so a role here is for every member of
            the provider.
          </Trans>
        )}{" "}
        <Trans>
          Saving applies the rows at once to everybody the provider knows, and removing a row takes
          its roles away. Roles given by hand stay, and the last active instance admin is never
          demoted this way.
        </Trans>
      </p>
      {changedMeanwhile ? (
        <Banner
          tone="error"
          role="alert"
          title={<Trans>Someone else changed these roles after you opened them.</Trans>}
          action={
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setBase(saved);
                edit(mappingRows(saved.items));
              }}
            >
              <Trans>Show the current roles</Trans>
            </Button>
          }
        >
          <Trans>
            Saving would replace their change, so it is refused. Your edits are kept until you take
            the current roles, which drops them.
          </Trans>
        </Banner>
      ) : null}
      <FormRefusal refusal={formRefusal(save.error, pointers)} />
      <p role="status" className="text-sm empty:hidden">
        {summary}
      </p>
      <StepActions
        draft={draft && !changedMeanwhile}
        dirty={dirty && !changedMeanwhile}
        pending={save.isPending}
      />
    </form>
  );
}

/** One row: who, the role, the project it is for, and its removal; on a phone who stands above. */
function MappingRowFields({
  row,
  index,
  github,
  projects,
  roles,
  errors,
  refusal,
  onChange,
  onRemove,
}: {
  row: MappingRow;
  index: number;
  github: boolean;
  projects: readonly Project[];
  roles: readonly Role[];
  errors: RowErrors | undefined;
  refusal: unknown;
  onChange: (patch: Partial<MappingRow>) => void;
  onRemove: () => void;
}) {
  const { i18n, t } = useLingui();
  const number = index + 1;
  const at = `/items/${index}`;
  // A project or a role gone since the row was saved stays choosable as it
  // is, so the row shows what it holds.
  const known = projects.some((project) => project.key === row.project);
  return (
    <li
      aria-label={t`Row ${number}`}
      className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2rem] items-start gap-2 max-sm:border-b max-sm:pb-3 max-sm:last:border-0 sm:grid-cols-[minmax(0,1fr)_10rem_minmax(0,1fr)_2rem]"
    >
      <div className="max-sm:col-span-2">
        {row.allMembers ? (
          <FixedValue>
            <UsersIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <Trans>Every member</Trans>
          </FixedValue>
        ) : (
          <RowField
            label={t`Group`}
            error={errors?.group}
            refusal={refusal}
            pointer={`${at}/group`}
          >
            <Input
              value={row.group}
              autoComplete="off"
              spellCheck={false}
              placeholder={github ? "acme/backend" : t`group name`}
              className="font-mono text-xs"
              onChange={(event) => onChange({ group: event.target.value })}
            />
          </RowField>
        )}
      </div>
      <div className="max-sm:row-start-2">
        <RowField
          label={t`Role`}
          error={errors?.role}
          refusal={refusal}
          pointer={row.target === "role" ? `${at}/role` : `${at}/instance_admin`}
        >
          <Select
            value={row.target === "instance_admin" ? instanceAdmin : row.role}
            placeholder={t`Choose a role`}
            onValueChange={(role) =>
              onChange(
                role === instanceAdmin ? { target: "instance_admin" } : { target: "role", role },
              )
            }
          >
            {roles.map((role) => (
              <SelectItem key={role.name} value={role.name}>
                {roleName(i18n, role.name)}
              </SelectItem>
            ))}
            {row.allMembers ? null : (
              <SelectItem value={instanceAdmin}>{t`Instance admin`}</SelectItem>
            )}
          </Select>
        </RowField>
      </div>
      <div className="max-sm:row-start-2">
        {row.target === "instance_admin" ? (
          <FixedValue>
            <span className="truncate text-muted-foreground">
              <Trans>The whole instance</Trans>
            </span>
          </FixedValue>
        ) : (
          <RowField
            label={t`Project`}
            error={errors?.project}
            refusal={refusal}
            pointer={`${at}/project`}
          >
            <Select
              value={row.project}
              onValueChange={(project) => onChange({ project })}
              placeholder={t`Choose a project`}
            >
              {known || row.project === "" ? null : (
                <SelectItem value={row.project}>{row.project}</SelectItem>
              )}
              {projects.map((project) => (
                <SelectItem key={project.key} value={project.key}>
                  {projectLabel(projects, project.key)}
                </SelectItem>
              ))}
            </Select>
          </RowField>
        )}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="mt-0.5 max-sm:col-start-3 max-sm:row-start-1"
        aria-label={t`Remove row ${number}`}
        onClick={onRemove}
      >
        <XIcon aria-hidden />
      </Button>
    </li>
  );
}

/** What stands in a row where there is nothing to choose, as tall as the fields beside it. */
function FixedValue({ children }: { children: ReactNode }) {
  return (
    <p className="flex h-9 min-w-0 items-center gap-2 rounded-md border bg-muted/50 px-3 text-sm">
      {children}
    </p>
  );
}

/** A field of a row whose column is named above the rows: the label is for a screen reader. */
function RowField({
  label,
  ...field
}: Omit<Parameters<typeof Field>[0], "label"> & { label: string }) {
  return <Field {...field} className="gap-1 [&>label]:sr-only" label={label} />;
}
