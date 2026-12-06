import { inviteMember, type Member, type MemberInvite } from "@flagnetic/api";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { UserPlusIcon } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";

import { InvitationLinkDialog, type IssuedMember } from "@/components/invitation-link-dialog";
import { InviteForm, type InviteProjects, type InviteValues } from "@/components/invite-form";
import { MemberAvatar } from "@/components/member-avatar";
import { MemberStatusBadge } from "@/components/member-status-badge";
import { Moment } from "@/components/moment";
import { QueryError } from "@/components/query-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { FacetFilter, useSearchFacet, useSearchFacetsReset } from "@/components/ui/facet-filter";
import { ListFooter } from "@/components/ui/list-footer";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { opensRow } from "@/components/ui/row-open";
import { Table, type TableColumn } from "@/components/ui/table";
import { Toolbar } from "@/components/ui/toolbar";
import { formatNumber } from "@/i18n/format";
import { unwrap } from "@/lib/errors";
import { memberName, memberStatuses, memberStatusName, validateMemberSearch } from "@/lib/members";
import {
  memberSearchQuery,
  meQuery,
  projectInvitationsQuery,
  projectsQuery,
  rolesQuery,
} from "@/lib/queries";
import { forgetsSecret } from "@/lib/mutations";
import { readAhead } from "@/lib/read-ahead";

export const Route = createFileRoute("/_signed-in/admin/members/")({
  validateSearch: validateMemberSearch,
  loader: ({ context, location }) =>
    readAhead(context, (read) => [
      read(memberSearchQuery(validateMemberSearch(location.search as Record<string, unknown>))),
    ]),
  component: Members,
});

/**
 * Every member of the instance, found by name or email and filtered by
 * the statuses they may be in, with inviting someone: the invitation is
 * mailed, or its one-time link is shown once, to pass on.
 */
function Members() {
  const { i18n, t } = useLingui();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const members = useQuery(memberSearchQuery(search));
  const status = useSearchFacet("status", { resets: [] });
  const reset = useSearchFacetsReset(["status"], { resets: [] });
  const [inviting, setInviting] = useState(false);
  const [issued, setIssued] = useState<IssuedMember>();
  const filtered = search.q !== undefined || search.status !== undefined;

  return (
    <Page>
      <PageHeader
        title={t`Members`}
        description={<Trans>Everyone who can sign in to this instance.</Trans>}
        actions={
          <Button onClick={() => setInviting(true)}>
            <UserPlusIcon aria-hidden />
            <Trans>Invite member</Trans>
          </Button>
        }
      />
      <Toolbar
        search={{
          value: search.q ?? "",
          placeholder: t`Name or email`,
          onChange: (q) =>
            void navigate({
              search: (prev) => ({ ...prev, q: q.trim() === "" ? undefined : q.trim() }),
              replace: true,
            }),
        }}
        facets={
          <FacetFilter
            label={t`Status`}
            options={memberStatuses.map((value) => ({
              value,
              label: memberStatusName(i18n, value),
            }))}
            {...status}
          />
        }
        {...reset}
      />
      {members.isError ? (
        <QueryError error={members.error} onRetry={() => void members.refetch()} />
      ) : (
        <>
          <MembersTable
            members={members.data ?? []}
            loading={members.isPending}
            empty={
              filtered ? (
                <Trans>No member matches the search and the status filter.</Trans>
              ) : (
                <Trans>No members yet.</Trans>
              )
            }
          />
          {members.data ? (
            <ListFooter
              label={t`Pages of members`}
              count={members.data.length}
              items={(n) => t`${plural(n, { one: "# member", other: "# members" })}`}
            />
          ) : null}
        </>
      )}

      <InviteDialog
        open={inviting}
        onClose={() => setInviting(false)}
        onInvited={(answer) => {
          setInviting(false);
          setIssued(answer);
        }}
      />
      <InvitationLinkDialog issued={issued} kind="invited" onClose={() => setIssued(undefined)} />
    </Page>
  );
}

function MembersTable({
  members,
  loading,
  empty,
}: {
  members: Member[];
  loading: boolean;
  empty: ReactNode;
}) {
  const { i18n, t } = useLingui();
  const { data: me } = useSuspenseQuery(meQuery);
  const self = me.member?.id;
  const columns = useMemo<TableColumn<Member>[]>(
    () => [
      {
        id: "member",
        header: t`Member`,
        cell: ({ row }) => {
          const { provider } = row.original;
          const name = memberName(row.original);
          return (
            <span className="flex items-center gap-3">
              <MemberAvatar name={row.original.display_name} email={row.original.email} />
              <span className="flex min-w-0 flex-col">
                <span className="flex flex-wrap items-center gap-2">
                  <Link
                    {...opensRow}
                    to="/admin/members/$member"
                    params={{ member: row.original.id }}
                    className="font-medium hover:underline"
                  >
                    {name}
                  </Link>
                  {row.original.id === self ? (
                    <Badge>
                      <Trans>You</Trans>
                    </Badge>
                  ) : null}
                  {row.original.instance_admin ? (
                    <Badge variant="muted">
                      <Trans>Instance admin</Trans>
                    </Badge>
                  ) : null}
                  {provider === null ? null : (
                    <span className="text-xs text-muted-foreground">
                      <Trans>Provisioned by {provider}</Trans>
                    </span>
                  )}
                </span>
                <span className="text-xs text-muted-foreground">{row.original.email}</span>
              </span>
            </span>
          );
        },
      },
      {
        id: "status",
        header: t`Status`,
        cell: ({ row }) => <MemberStatusBadge status={row.original.status} />,
      },
      {
        id: "projects",
        header: t`Projects`,
        cell: ({ row }) => formatNumber(i18n, row.original.project_count),
      },
      {
        id: "signed-in",
        header: t`Last sign-in`,
        cell: ({ row }) => <Moment value={row.original.last_sign_in_at} relative />,
      },
    ],
    [i18n, self, t],
  );
  return (
    <Card list>
      <Table
        caption={t`Members`}
        hideCaption
        stickyFirstColumn
        columns={columns}
        data={members}
        loading={loading}
        empty={empty}
        getRowId={(member) => member.id}
      />
    </Card>
  );
}

/**
 * Inviting someone by email and name, with a role in a project if the
 * instance admin chooses one; the answer says the invitation was mailed or
 * carries its one-time link. With a password they are created instead.
 */
function InviteDialog({
  open,
  onClose,
  onInvited,
}: {
  open: boolean;
  onClose: () => void;
  onInvited: (issued: IssuedMember) => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const roles = useQuery({ ...rolesQuery, enabled: open });
  const projects = useQuery({ ...projectsQuery, enabled: open });
  const invite = useMutation({
    mutationFn: (body: MemberInvite) => unwrap(inviteMember({ body })),
    ...forgetsSecret,
    meta: { toast: false },
    onSuccess: async (answer, body) => {
      await queryClient.invalidateQueries({ queryKey: ["members"] });
      // An invitation granting a role lists its member among the project's
      // invited members; one created with a password holds the role already,
      // so they are among its members and in the count the projects list shows.
      if (body.grant) {
        await queryClient.invalidateQueries({
          queryKey:
            body.password === undefined
              ? projectInvitationsQuery(body.grant.project).queryKey
              : projectsQuery.queryKey,
        });
      }
      // The link, or the password, lives in the dialog that shows it, never in the
      // mutation's state: reset detaches the mutation, and with no cache
      // time the mutation cache drops it, answer included, so the secret is
      // gone once that dialog closes.
      invite.reset();
      onInvited({ ...answer, password: body.password });
    },
  });
  const close = () => {
    invite.reset();
    onClose();
  };
  // A project is chosen only once both the projects and the roles to
  // grant there are read: a project without roles to choose from would
  // leave the form asking for a role it cannot offer.
  const offered: InviteProjects = projects.isError
    ? { status: "error", error: projects.error, retry: () => void projects.refetch() }
    : roles.isError
      ? { status: "error", error: roles.error, retry: () => void roles.refetch() }
      : projects.data === undefined || roles.data === undefined
        ? { status: "pending" }
        : { status: "success", projects: projects.data };
  const submit = ({ email, display_name, project, role, password }: InviteValues) =>
    invite.mutate({
      email,
      display_name,
      password,
      grant: project === "" ? undefined : { project, role },
    });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t`Invite a member`}
      description={
        <Trans>Someone new joins the instance, with a role in a project if you choose one.</Trans>
      }
    >
      {open ? (
        <InviteForm
          roles={roles.data ?? []}
          projects={offered}
          pending={invite.isPending}
          refusal={invite.error}
          onCancel={close}
          onSubmit={submit}
        />
      ) : null}
    </Dialog>
  );
}
