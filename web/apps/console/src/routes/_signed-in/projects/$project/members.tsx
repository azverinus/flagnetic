import {
  deleteGrant,
  type Grant,
  type MemberInvitation,
  type ProjectMember,
  zRoleName,
} from "@flagnetic/api";
import { Card } from "@/components/ui/card";
import { Page } from "@/components/ui/page";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { MailIcon, PlusIcon, XIcon } from "lucide-react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useContext, useMemo, useState } from "react";

import { Can } from "@/components/can";
import { GrantForm } from "@/components/grant-form";
import { InvitationLinkDialog } from "@/components/invitation-link-dialog";
import { MemberAvatar } from "@/components/member-avatar";
import { InvitedMembers, ProjectInviteDialog } from "@/components/project-invitations";
import { QueryError } from "@/components/query-error";
import { RowDialog, RowMenu, RowMenuItem, withRowActions } from "@/components/row-dialogs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import { FacetFilter, useSearchFacet, useSearchFacetsReset } from "@/components/ui/facet-filter";
import { PageHeader } from "@/components/ui/page-header";
import { Table, type TableColumn } from "@/components/ui/table";
import { Toolbar } from "@/components/ui/toolbar";
import { Tooltip } from "@/components/ui/tooltip";
import { AccessContext, useCan } from "@/lib/access";
import { type Permission, roleName } from "@/lib/access-names";
import { unwrap } from "@/lib/errors";
import { memberName, memberStatusName } from "@/lib/members";
import { useListMutation } from "@/lib/mutations";
import {
  grantOrigin,
  grantSourceLabel,
  type ListedMember,
  ssoGrantRemovalReason,
} from "@/lib/project-members";
import { meQuery, projectsQuery, projectInvitationsQuery, projectMeQuery } from "@/lib/queries";
import { readAhead, readKnownMembers } from "@/lib/read-ahead";
import { valuesOf } from "@/lib/search-params";
import { useKnownMembers } from "@/lib/use-known-members";
import { projectSettingsArea } from "@/components/area-screens";

/** The members shown: those whose name or email holds `q`, holding any of the roles in `role`. */
export type MembersSearch = { q?: string; role?: string[] };

export const Route = createFileRoute("/_signed-in/projects/$project/members")({
  validateSearch: (search: Record<string, unknown>): MembersSearch => {
    const out: MembersSearch = {};
    if (typeof search.q === "string" && search.q.trim() !== "") out.q = search.q;
    const role = valuesOf(search.role).filter((name) => zRoleName.safeParse(name).success);
    if (role.length > 0) out.role = role;
    return out;
  },
  staticData: {
    crumb: msg`Members`,
    area: projectSettingsArea,
  },
  loader: ({ context, params: { project } }) =>
    readAhead(context, (read) => [
      ...readKnownMembers(read, project, context.member),
      read(projectMeQuery(project)).then(({ permissions }) =>
        permissions.includes("grant.manage") ? read(projectInvitationsQuery(project)) : [],
      ),
    ]),
  component: Members,
});

const permission: Permission = "grant.manage";

/** No member named yet, while the members who may have made a grant are read. */
const noNames: ReadonlyMap<string, string> = new Map();

/** A grant with the member holding it, as the removal dialog names both. */
type GrantOf = { grant: Grant; member: ListedMember };

/**
 * Who holds what in the project: every member holding a grant, with each
 * grant side by side, where it comes from, who made it and when. An
 * instance admin also sees the instance admins holding none, themselves
 * among them, since they can do everything here all the same.
 */
function Members() {
  const { i18n, t } = useLingui();
  const { project } = Route.useParams();
  const { roles } = useContext(AccessContext);
  const canManage = useCan(permission);
  const { listed, instanceAdmin, failure, candidates, ...known } = useKnownMembers(project);
  const names = known.names ?? noNames;
  const { data: me } = useSuspenseQuery(meQuery);
  const self = me.member?.id;
  const [granting, setGranting] = useState(false);
  const [grantingTo, setGrantingTo] = useState<ProjectMember>();
  const [removing, setRemoving] = useState<GrantOf>();
  const [inviting, setInviting] = useState(false);
  const [issued, setIssued] = useState<{
    answer: MemberInvitation;
    kind: "invited" | "reissued";
  }>();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const roleFacet = useSearchFacet("role", { resets: [] });
  const { filtered, onReset } = useSearchFacetsReset(["role"], { resets: [] });
  const shown = useMemo(() => (listed ? matching(listed, search) : undefined), [listed, search]);

  const columns = useMemo(() => {
    const columns: TableColumn<ListedMember>[] = [
      {
        id: "member",
        header: t`Member`,
        cell: ({ row }) => {
          const name = memberName(row.original);
          return (
            <span className="flex items-center gap-3">
              <MemberAvatar name={name} email={row.original.email} />
              <span className="flex min-w-0 flex-col">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="truncate font-medium">{name}</span>
                  {row.original.member === self ? (
                    <Badge>
                      <Trans>You</Trans>
                    </Badge>
                  ) : null}
                  {row.original.instance_admin ? (
                    <Badge variant="muted">
                      <Trans>Instance admin</Trans>
                    </Badge>
                  ) : null}
                </span>
                <span className="truncate text-xs text-muted-foreground">{row.original.email}</span>
              </span>
            </span>
          );
        },
      },
      {
        id: "status",
        header: t`Status`,
        cell: ({ row }) => (
          <span className={row.original.status === "active" ? undefined : "text-muted-foreground"}>
            {memberStatusName(i18n, row.original.status)}
          </span>
        ),
      },
      {
        id: "grants",
        header: t`Grants`,
        cell: ({ row }) =>
          row.original.grants.length === 0 ? (
            <span className="text-muted-foreground">
              <Trans>Every permission, without a grant</Trans>
            </span>
          ) : (
            <ul className="flex flex-wrap items-center gap-2">
              {row.original.grants.map((grant) => (
                <li key={grant.id}>
                  <GrantBadge
                    grant={grant}
                    holder={memberName(row.original)}
                    origin={grantOrigin(i18n, names, grant)}
                    onRemove={
                      canManage ? () => setRemoving({ grant, member: row.original }) : undefined
                    }
                  />
                </li>
              ))}
            </ul>
          ),
      },
    ];
    return withRowActions(columns, canManage, (row) => {
      const name = memberName(row);
      return (
        <RowMenu name={name}>
          <RowMenuItem label={t`Grant a role to ${name}`} onSelect={() => setGrantingTo(row)}>
            <Trans>Grant a role</Trans>
          </RowMenuItem>
        </RowMenu>
      );
    });
  }, [canManage, i18n, names, self, t]);

  const grantRole = (
    <div className="flex flex-wrap gap-2">
      <Can permission={permission} whenMissing="disable">
        <Button variant="outline" onClick={() => setInviting(true)}>
          <MailIcon aria-hidden />
          <Trans>Invite by email</Trans>
        </Button>
      </Can>
      <Can permission={permission} whenMissing="disable">
        <Button onClick={() => setGranting(true)}>
          <PlusIcon aria-hidden />
          <Trans>Grant a role</Trans>
        </Button>
      </Can>
    </div>
  );
  const grantForm = (member?: string, onDone = () => setGranting(false)) => (
    <GrantForm
      project={project}
      candidates={candidates}
      projectMembersOnly={!instanceAdmin}
      roles={roles}
      member={member}
      onDone={onDone}
    />
  );

  return (
    <Page>
      <PageHeader
        title={t`Members`}
        description={
          <Trans>
            Who holds a role in this project. Instance admins can do everything in it without one.
          </Trans>
        }
        actions={listed ? grantRole : undefined}
      />
      {failure ? (
        <QueryError error={failure.error} onRetry={failure.retry} />
      ) : (
        <>
          <Toolbar
            search={{
              value: search.q ?? "",
              onChange: (q) =>
                void navigate({
                  search: (prev) => ({ ...prev, q: q.trim() === "" ? undefined : q }),
                  replace: true,
                }),
              placeholder: t`Search by name or email`,
            }}
            facets={
              <FacetFilter
                label={t`Role`}
                options={roles.map((role) => ({
                  value: role.name,
                  label: roleName(i18n, role.name),
                }))}
                {...roleFacet}
              />
            }
            filtered={filtered}
            onReset={onReset}
          />
          <Card list>
            <Table
              caption={t`Members of the project`}
              hideCaption
              columns={columns}
              data={shown ?? []}
              empty={<Trans>No member matches.</Trans>}
              // Who made each grant is named once every member it may be is read.
              loading={listed === undefined || known.names === undefined}
              getRowId={(member) => member.member}
            />
          </Card>
        </>
      )}

      {canManage ? (
        <InvitedMembers
          project={project}
          names={names}
          namesPending={known.names === undefined}
          onReissued={(answer) => setIssued({ answer, kind: "reissued" })}
        />
      ) : null}

      <ProjectInviteDialog
        project={project}
        open={inviting}
        onClose={() => setInviting(false)}
        onInvited={(answer) => {
          setInviting(false);
          setIssued({ answer, kind: "invited" });
        }}
      />
      <InvitationLinkDialog
        issued={issued?.answer}
        kind={issued?.kind ?? "invited"}
        onClose={() => setIssued(undefined)}
      />
      <Dialog open={granting} onOpenChange={setGranting} title={t`Grant a role`}>
        {granting ? grantForm() : null}
      </Dialog>
      <RowDialog
        row={grantingTo}
        onClose={() => setGrantingTo(undefined)}
        title={(member) => {
          const name = memberName(member);
          return t`Grant a role to ${name}`;
        }}
      >
        {(member) => grantForm(member.member, () => setGrantingTo(undefined))}
      </RowDialog>
      <RemoveGrantDialog
        project={project}
        removing={removing}
        onDone={() => setRemoving(undefined)}
      />
    </Page>
  );
}

/**
 * The members a search shows: whose name or email holds its text, in any
 * case, and who hold any of its roles. The project's members are read in
 * one list, so they are found here rather than asked of the server.
 */
function matching(members: readonly ListedMember[], search: MembersSearch): ListedMember[] {
  const text = search.q?.trim().toLocaleLowerCase() ?? "";
  const roles = new Set(search.role ?? []);
  return members.filter(
    (member) =>
      (text === "" ||
        member.display_name.toLocaleLowerCase().includes(text) ||
        member.email.toLocaleLowerCase().includes(text)) &&
      (roles.size === 0 || member.grants.some((grant) => roles.has(grant.role))),
  );
}

/**
 * One grant as a badge: its role and, for a grant an auth provider's
 * group mapping made, which provider. Where it comes from, who made it and
 * when are its tooltip, read out as its description. A grant made by hand
 * is removed from its badge; one the directory made is removed there,
 * which its tooltip says instead.
 */
function GrantBadge({
  grant,
  holder,
  origin,
  onRemove,
}: {
  grant: Grant;
  holder: string;
  origin: string;
  /** Removing the grant, for a caller who may; none for a caller who may not. */
  onRemove: (() => void) | undefined;
}) {
  const { i18n, t } = useLingui();
  const role = roleName(i18n, grant.role);
  const sso = grant.source === "sso";
  const about = sso ? (
    <>
      <span className="block">{origin}</span>
      <span className="block">{ssoGrantRemovalReason(i18n, grant.provider ?? "")}</span>
    </>
  ) : (
    origin
  );
  return (
    <span className="inline-flex h-6 items-center gap-1 rounded-sm border px-1.5 text-xs">
      <Tooltip content={about}>
        {/* Focusable, so the keyboard reaches what its tooltip says. */}
        <span
          tabIndex={0}
          className="rounded-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {role}
          {sso ? (
            <span className="text-muted-foreground"> · {grantSourceLabel(i18n, grant)}</span>
          ) : null}
        </span>
      </Tooltip>
      {onRemove && !sso ? (
        <button
          type="button"
          aria-label={t`Remove ${role} from ${holder}`}
          onClick={onRemove}
          className="-mr-0.5 grid size-4 place-items-center rounded-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <XIcon aria-hidden className="size-3" />
        </button>
      ) : null}
    </span>
  );
}

/** The confirmation of removing one grant, which leaves the member's others alone. */
function RemoveGrantDialog({
  project,
  removing,
  onDone,
}: {
  project: string;
  removing: GrantOf | undefined;
  onDone: () => void;
}) {
  const { i18n, t } = useLingui();
  const removal = useListMutation(
    (grant: Grant) => unwrap(deleteGrant({ path: { project, grant: grant.id } })),
    // Every read of every project, the projects list among them: the
    // caller's own permissions, and the projects they can open, change
    // when they remove their own grant.
    projectsQuery.queryKey,
    onDone,
  );
  const role = removing ? roleName(i18n, removing.grant.role) : "";
  const holder = removing ? memberName(removing.member) : "";
  const others = (removing?.member.grants.length ?? 0) - 1;
  return (
    <ConfirmDialog
      open={removing !== undefined}
      onOpenChange={(open) => {
        if (!open) {
          removal.reset();
          onDone();
        }
      }}
      title={t`Remove ${role} from ${holder}`}
      confirmLabel={<Trans>Remove grant</Trans>}
      destructive
      pending={removal.isPending}
      refusal={removal.error}
      onConfirm={() => removing && removal.mutate(removing.grant)}
    >
      <p>
        {others > 0 ? (
          <Trans>
            {holder} no longer holds {role} in this project and keeps their other roles here.
          </Trans>
        ) : removing?.member.instance_admin ? (
          <Trans>
            {holder} no longer holds any role in this project and can still do everything in it as
            an instance admin.
          </Trans>
        ) : (
          <Trans>
            {holder} no longer holds any role in this project and leaves its members. They stay a
            member of the instance.
          </Trans>
        )}
      </p>
    </ConfirmDialog>
  );
}
