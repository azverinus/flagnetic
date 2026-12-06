import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, Outlet } from "@tanstack/react-router";

import { useMemberActions } from "@/components/member-actions";
import { MemberStatusBadge } from "@/components/member-status-badge";
import { Moment } from "@/components/moment";
import { QueryError } from "@/components/query-error";
import { Badge } from "@/components/ui/badge";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Page } from "@/components/ui/page";
import { PageHeader, PageTitle } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { TabLinks } from "@/components/ui/tabs";
import { ApiError } from "@/lib/errors";
import { memberName } from "@/lib/members";
import { memberQuery, meQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import type { Member } from "@flagnetic/api";

/**
 * One member as a page, for an instance admin: who they are and the
 * changes an instance admin makes to them in the header, then the tabs
 * Sessions, API tokens and Sign-in methods, each its own address under
 * the member's.
 */
export const Route = createFileRoute("/_signed-in/admin/members/$member")({
  staticData: { crumb: msg`Member` },
  loader: ({ context, params: { member } }) =>
    readAhead(context, (read) => [read(memberQuery(member))]),
  component: MemberLayout,
});

function MemberLayout() {
  const { member: id } = Route.useParams();
  const member = useQuery(memberQuery(id));
  const { data: me } = useSuspenseQuery(meQuery);

  if (member.data === undefined) {
    if (member.isError) {
      // An address whose identifier is no identifier at all names no
      // member either.
      if (
        member.error instanceof ApiError &&
        (member.error.status === 404 || member.error.status === 400)
      ) {
        return <MemberNotFound />;
      }
      return (
        <Page>
          <QueryError error={member.error} onRetry={() => void member.refetch()} />
        </Page>
      );
    }
    return (
      <Page aria-busy>
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-24 w-full" />
      </Page>
    );
  }
  // Another member's page starts afresh: its dialogs are its own.
  return <MemberFrame key={member.data.id} member={member.data} self={me.member?.id === id} />;
}

/**
 * The member's header: their name, whether they are an instance admin, a
 * line of facts (email, status, who provisioned them, their projects,
 * their last sign-in, since when they are a member) and the actions in
 * one menu, then why a provisioned member cannot be edited here, then the
 * tabs.
 */
function MemberFrame({ member, self }: { member: Member; self: boolean }) {
  const { t } = useLingui();
  const actions = useMemberActions({ member, self });
  const name = memberName(member);
  const projects = member.project_count;
  const params = { member: member.id };
  const provider = member.provider;

  return (
    <Page>
      <PageHeader
        title={name}
        badge={
          member.instance_admin ? (
            <Badge variant="muted">
              <Trans>Instance admin</Trans>
            </Badge>
          ) : undefined
        }
        meta={[
          <span key="email">{member.email}</span>,
          <MemberStatusBadge key="status" status={member.status} />,
          provider === null ? null : (
            <span key="provider">
              <Trans>
                Provisioned by{" "}
                <Link
                  to="/admin/auth-providers/$provider"
                  params={{ provider }}
                  className="hover:underline"
                >
                  {provider}
                </Link>
              </Trans>
            </span>
          ),
          t`${plural(projects, { one: "# project", other: "# projects" })}`,
          <span key="signed-in">
            {member.last_sign_in_at === null ? (
              <Trans>Never signed in</Trans>
            ) : (
              <Trans>
                Last sign-in <Moment value={member.last_sign_in_at} relative />
              </Trans>
            )}
          </span>,
          <span key="since">
            <Trans>
              Member since <Moment value={member.created_at} />
            </Trans>
          </span>,
        ]}
        more={actions.items}
      />
      {provider === null ? null : (
        <Banner title={<Trans>Provisioned by {provider}</Trans>}>
          <Trans>
            Its directory decides their email, name and whether they are active, so those cannot be
            edited here.
          </Trans>
        </Banner>
      )}
      <TabLinks
        label={t`What ${name} holds`}
        links={[
          { to: "/admin/members/$member/sessions", params, label: t`Sessions` },
          { to: "/admin/members/$member/api-tokens", params, label: t`API tokens` },
          { to: "/admin/members/$member/sign-in-methods", params, label: t`Sign-in methods` },
        ]}
      />
      <Outlet />
      {actions.dialogs}
    </Page>
  );
}

function MemberNotFound() {
  return (
    <Page measure="form">
      <PageTitle>
        <Trans>Member not found</Trans>
      </PageTitle>
      <p className="text-sm text-muted-foreground">
        <Trans>No member has this identifier. The link may be mistyped or old.</Trans>
      </p>
      <Button className="self-start" asChild variant="outline">
        <Link to="/admin/members">
          <Trans>Go to the members</Trans>
        </Link>
      </Button>
    </Page>
  );
}
