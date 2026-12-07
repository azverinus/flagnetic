import { msg } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";

import { SessionList } from "@/components/session-list";
import { authMethodsQuery, mySessionsQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

export const Route = createFileRoute("/_signed-in/settings/sessions")({
  staticData: { crumb: msg`Sessions` },
  loader: ({ context }) =>
    readAhead(context, (read) => [read(mySessionsQuery), read(authMethodsQuery)]),
  component: SessionList,
});
