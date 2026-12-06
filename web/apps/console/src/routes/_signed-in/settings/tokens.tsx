import { msg } from "@lingui/core/macro";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { TokenList } from "@/components/token-list";
import { tokenPolicy } from "@/lib/personal-tokens";
import { meQuery, myTokensQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

export const Route = createFileRoute("/_signed-in/settings/tokens")({
  staticData: { crumb: msg`API tokens` },
  loader: ({ context }) => readAhead(context, (read) => [read(myTokensQuery)]),
  component: Tokens,
});

function Tokens() {
  const { data: me } = useSuspenseQuery(meQuery);
  return <TokenList instanceAdmin={me.member?.instance_admin ?? false} policy={tokenPolicy(me)} />;
}
