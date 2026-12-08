import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

/**
 * The sentence for the error a failed single sign-on, or a password no longer
 * taken while its passkey was awaited, sends the member back to the sign-in
 * page with (`/sign-in?error=`). Each is a stable code; the
 * page says what happened and whom to ask, and never what the identity
 * provider answered, since a page anyone can open must not echo it. An
 * enforced email sent to the wrong door names the provider it must use.
 */
export function ssoErrorMessage(i18n: I18n, code: string, providerName?: string): string {
  switch (code) {
    case "sso_failed":
      return i18n._(
        msg`Signing in through the identity provider failed. Try again; if it keeps failing, ask your instance admin to check the provider.`,
      );
    case "idp_error":
      return i18n._(
        msg`The identity provider refused the sign-in or did not answer in full. Try again; if it keeps failing, ask your instance admin.`,
      );
    case "member_not_found":
      return i18n._(
        msg`No member of this instance matches that account. Ask an instance admin to invite you.`,
      );
    case "member_deactivated":
      return i18n._(msg`You are deactivated here. Ask an instance admin to reactivate you.`);
    case "attempt_mismatch":
      return i18n._(
        msg`That sign-in was started in another browser or window, so it was not completed. Start it again from here.`,
      );
    case "sso_required":
      return providerName
        ? i18n._(msg`Your email address signs in through ${providerName} only. Use its button.`)
        : i18n._(
            msg`Your email address signs in through your company's identity provider only. Use its button.`,
          );
    // What to do about these two the page says beside them, since it depends
    // on the account that was used.
    case "email_not_allowed":
      return i18n._(msg`Only work addresses can sign in this way`);
    case "group_not_allowed":
      return providerName
        ? i18n._(msg`Your ${providerName} account is not in a group that may sign in here`)
        : i18n._(msg`Your account is not in a group that may sign in here`);
    case "local_login_disabled":
      return i18n._(
        msg`This instance signs nobody in with a password. Sign in through your identity provider instead.`,
      );
    default:
      return i18n._(msg`Signing in did not work (${code}). Try again, or ask your instance admin.`);
  }
}

/**
 * The sentence for the error a failed linking sends the member back to
 * their personal settings with (`/settings?error=`): the codes are those of
 * a sign-in, and `identity_linked` is the one only linking has. A member
 * whose email domain is enforced to one provider is refused linking any
 * other with `sso_required`.
 */
export function linkErrorMessage(i18n: I18n, code: string, providerName?: string): string {
  switch (code) {
    case "identity_linked":
      return i18n._(
        msg`That account at the identity provider is already linked to another member, so nothing was linked. Sign in to the provider as the account you want to link.`,
      );
    case "attempt_mismatch":
      return i18n._(
        msg`That linking was started in another browser, window or session, so nothing was linked. Start it again from here.`,
      );
    case "sso_failed":
      return i18n._(
        msg`Linking through the identity provider failed, so nothing was linked. Try again; if it keeps failing, ask your instance admin to check the provider.`,
      );
    case "idp_error":
      return i18n._(
        msg`The identity provider refused the request or did not answer in full, so nothing was linked. Try again; if it keeps failing, ask your instance admin.`,
      );
    case "sso_required":
      return i18n._(
        msg`Your email address signs in only through the auth provider its domain is enforced to, so nothing was linked.`,
      );
    case "group_not_allowed":
      return providerName
        ? i18n._(
            msg`Your ${providerName} account is not in a group that may sign in here, so nothing was linked. Ask an instance admin which group you need to be in.`,
          )
        : i18n._(
            msg`That account is not in a group that may sign in here, so nothing was linked. Ask an instance admin which group you need to be in.`,
          );
    default:
      return i18n._(msg`Linking did not work (${code}). Try again, or ask your instance admin.`);
  }
}

/**
 * The sentence for the error a failed re-authentication through a provider
 * sends the member back to their personal settings with. The codes and the
 * address are those of a failed linking, but nothing was being linked: what
 * the member was about to change is as it was.
 */
export function reauthenticationErrorMessage(
  i18n: I18n,
  code: string,
  providerName?: string,
): string {
  switch (code) {
    case "attempt_mismatch":
      return i18n._(
        msg`You signed in at the provider as somebody else, or came back in another browser or session, so nothing was changed. Start again, and use your own account there.`,
      );
    case "sso_failed":
      return i18n._(
        msg`The identity provider did not confirm it is you, so nothing was changed. Try again; if it keeps failing, ask your instance admin to check the provider.`,
      );
    case "idp_error":
      return i18n._(
        msg`The identity provider refused to confirm it is you or did not answer in full, so nothing was changed. Try again; if it keeps failing, ask your instance admin.`,
      );
    case "group_not_allowed":
      return providerName
        ? i18n._(
            msg`Your ${providerName} account is no longer in a group that may sign in here, so nothing was changed. Ask an instance admin which group you need to be in.`,
          )
        : i18n._(
            msg`The identity provider no longer lists you in a group that may sign in here, so nothing was changed. Ask an instance admin which group you need to be in.`,
          );
    case "sso_required":
      return i18n._(
        msg`Your email address signs in only through the auth provider its domain is enforced to, so nothing was changed. Confirm through that one.`,
      );
    default:
      return i18n._(
        msg`Confirming it is you did not work (${code}), so nothing was changed. Try again, or ask your instance admin.`,
      );
  }
}
