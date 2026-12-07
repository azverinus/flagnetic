import { msg } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";

import { ExperimentalFeaturesScreen } from "@/components/experimental-features";
import { experimentalFeaturesQuery, validateSwitchOffResume } from "@/lib/experimental-features";
import { readAhead } from "@/lib/read-ahead";

export const Route = createFileRoute("/_signed-in/admin/experimental-features")({
  validateSearch: validateSwitchOffResume,
  staticData: { crumb: msg`Experimental features` },
  loader: ({ context }) => readAhead(context, (read) => [read(experimentalFeaturesQuery)]),
  component: ExperimentalFeaturesPage,
});

function ExperimentalFeaturesPage() {
  const { switch_off } = Route.useSearch();
  const navigate = Route.useNavigate();
  const resuming = switch_off !== undefined;
  // The page picked it up as it opened; a reload must not open it again.
  useEffect(() => {
    if (resuming) void navigate({ search: {}, replace: true });
  }, [navigate, resuming]);
  return <ExperimentalFeaturesScreen switchingOff={switch_off} />;
}
