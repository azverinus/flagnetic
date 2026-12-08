import type { AuthProvider } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";

import { DisabledAction } from "@/components/can";
import { ActionRow } from "@/components/provider-test";
import { QueryError } from "@/components/query-error";
import { TestSignInResult } from "@/components/test-sign-in-result";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { connected, type GuideStepNumber } from "@/lib/auth-providers";
import { ApiError } from "@/lib/errors";
import { problemMessage } from "@/lib/problem-messages";
import { testSignInQuery } from "@/lib/test-sign-in";

/** The start of a test sign-in, run from several places of the page. */
export type TestSignInStart = {
  isPending: boolean;
  error: unknown;
  mutate: () => void;
};

/**
 * Takes the admin through the identity provider in this tab and shows what
 * came back: what it sent, and what a sign-in would have done with it.
 */
export function TestSignInStep({
  provider,
  start,
  test,
  onGo,
}: {
  provider: AuthProvider;
  start: TestSignInStart;
  /** The result the browser came back with, if it did. */
  test: string | undefined;
  onGo: (step: GuideStepNumber) => void;
}) {
  const { i18n, t } = useLingui();
  const name = provider.display_name;
  const ready = connected(provider);
  const button = (
    <Button variant="outline" disabled={start.isPending} onClick={() => start.mutate()}>
      <Trans>Test sign-in</Trans>
    </Button>
  );
  return (
    <>
      <ActionRow
        title={<Trans>Test sign-in</Trans>}
        action={
          ready ? (
            button
          ) : (
            <DisabledAction reason={t`Fill in the connection in step 2 first.`}>
              {button}
            </DisabledAction>
          )
        }
      >
        <Trans>
          You sign in at {name} and come back here, to see what it sent and what a real sign-in
          would do. No member, role or session is changed.
        </Trans>
      </ActionRow>
      {start.error ? (
        <Banner tone="error" role="alert" title={<Trans>The test sign-in did not start</Trans>}>
          <p>
            {problemMessage(
              i18n,
              start.error instanceof ApiError ? start.error : new ApiError(0, {}),
            )}
          </p>
        </Banner>
      ) : null}
      {test === undefined ? null : (
        <Outcome key={test} provider={provider} test={test} start={start} onGo={onGo} />
      )}
    </>
  );
}

/** The result the address names, or why there is none to show. */
function Outcome({
  provider,
  test,
  start,
  onGo,
}: {
  provider: AuthProvider;
  test: string;
  start: TestSignInStart;
  onGo: (step: GuideStepNumber) => void;
}) {
  const result = useQuery(testSignInQuery(provider.slug, test));
  if (result.data) {
    return (
      <TestSignInResult
        provider={provider}
        result={result.data}
        pending={start.isPending}
        onAgain={start.mutate}
        onGo={onGo}
      />
    );
  }
  if (!result.isError) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        <Trans>Reading the result…</Trans>
      </p>
    );
  }
  if (result.error instanceof ApiError && result.error.status === 404) {
    return (
      <Banner role="status" title={<Trans>The result of this test is gone</Trans>}>
        <p>
          <Trans>
            It is kept for 10 minutes, and only for the instance admin who ran the test. Run it
            again to see a new one.
          </Trans>
        </p>
      </Banner>
    );
  }
  return <QueryError error={result.error} onRetry={() => void result.refetch()} />;
}
