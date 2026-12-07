import type { Passkey } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { UserRoundKeyIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Moment } from "@/components/moment";

export type PasskeyListProps = {
  passkeys: readonly Passkey[];
  /** What the list is, for a screen reader. */
  label: string;
  /** The controls at the end of a passkey's row. */
  actions: (passkey: Passkey) => ReactNode;
};

/**
 * A member's passkeys as rows, not a table, so that they fit a phone: each
 * by its name, with where it is kept, when it was added and when it last
 * proved who the member is.
 */
export function PasskeyList({ passkeys, label, actions }: PasskeyListProps) {
  return (
    <ul aria-label={label} className="flex flex-col divide-y">
      {passkeys.map((passkey) => (
        <li key={passkey.id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
          <span
            aria-hidden
            className="grid size-8 shrink-0 place-items-center rounded-lg border bg-background"
          >
            <UserRoundKeyIcon className="size-4" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-sm font-medium wrap-anywhere">{passkey.name}</span>
            <span className="text-xs text-muted-foreground">
              <PasskeyPlace passkey={passkey} />
              {" · "}
              <Trans>
                Added <Moment value={passkey.created_at} relative />
              </Trans>
              {" · "}
              {passkey.last_used_at === null ? (
                <Trans>Never used</Trans>
              ) : (
                <Trans>
                  Last used <Moment value={passkey.last_used_at} relative />
                </Trans>
              )}
            </span>
          </div>
          {actions(passkey)}
        </li>
      ))}
    </ul>
  );
}

/** Where a passkey is kept, which says whether losing one device loses it. */
function PasskeyPlace({ passkey }: { passkey: Passkey }) {
  const { t } = useLingui();
  if (passkey.device_bound) return t`On one device only`;
  return passkey.backed_up ? t`Synced between devices` : t`Not synced yet`;
}

/** What a passkeys card says on an instance whose address no passkey can belong to. */
export function PasskeysUnavailable() {
  return (
    <PasskeyNotice>
      <Trans>
        Passkeys are unavailable on this instance until its operator gives it a public address with
        a domain name.
      </Trans>
    </PasskeyNotice>
  );
}

/** What a member's own passkeys card says while passkeys are switched off. */
export function PasskeysSwitchedOff() {
  return (
    <PasskeyNotice>
      <Trans>
        Passkeys are an experimental feature, and they are off on this instance. An instance admin
        can switch them on.
      </Trans>
    </PasskeyNotice>
  );
}

/** A passkeys card with no rows to show, and why. */
export function PasskeyNotice({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-dashed px-4 py-3 text-sm text-muted-foreground [&_svg]:size-5 [&_svg]:shrink-0">
      {icon}
      <p>{children}</p>
    </div>
  );
}
