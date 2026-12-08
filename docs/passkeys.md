---
title: "Passkeys"
description: "Signing in with a fingerprint, a face or a PIN: switching passkeys on, adding and using them, confirming a password with one, requiring them, recovering from a lost one, and what moving the instance to another address does."
---

# Passkeys

> **Experimental.** Passkeys are off until an instance admin switches them on under **Experimental features** in the console, and may still change between minor versions. Switching them off takes effect at once: passkeys are neither offered nor accepted, a password alone signs members in again, and the sessions opened with a passkey alone end. The passkeys are kept, and work again once the feature is back on. [Switching passkeys on and off](#switching-passkeys-on-and-off) has the details.

A passkey is a sign-in kept by a phone, a computer, a security key or a password manager and opened with a fingerprint, a face or a PIN. It replaces the password, or confirms it. Unlike a password it cannot be phished: the browser gives it only to the address it was created for.

This guide is for members, and for the instance admins and operators who look after them. [Access](access.md#passkeys) describes the same through the API, with every refusal and audit entry.

## The instance's address

Passkeys belong to the host name in `FLAGNETIC_BASE_URL`, so settle that address before anybody adds one.

- Set `FLAGNETIC_BASE_URL` to the address members open the console at, such as `https://flags.example.com`.
- The host must be a domain name. An IP address, or a single word such as `https://flags`, has no passkeys; `localhost` does, for trying them out.
- Members open the console at that very address, over HTTPS (plain HTTP works on `localhost` only).

Without such an address the console says that passkeys are unavailable, and the API answers `409 passkeys_unavailable`.

> **Changing the host ends every passkey.** A passkey made for `flags.example.com` does not work at `flags.example.org`, and nothing can convert it. Members who hold one are still asked for it after their password, so they cannot sign in with the password either until their old passkeys are removed. Read [Moving to another address](#moving-to-another-address) before you change it.

## Switching passkeys on and off

An instance admin opens **Experimental features** in the instance navigation and switches **Passkeys** on. Every replica applies it within a second. Nothing changes for a member until they add a passkey or you [require one](#requiring-passkeys). If passkeys were on before, whoever added one then is asked for it again.

Switching them off asks first, and says how many members hold a passkey and how many are left without a way in. It also asks you to confirm it is you when you signed in more than 10 minutes ago.

- A password alone is enough again, also where a passkey was required. While [local login](sso.md#sso-enforcement-and-local-login) is off a password signs nobody in, so switch that on first unless everybody has a linked account at an auth provider.
- Sessions opened with a passkey alone end at once, yours too if you signed in that way. Sessions opened with a password and a passkey stay.
- A member who has neither a password nor a linked account at a working auth provider cannot sign in. While local login is on, a [password reset link](access.md#resetting-a-members-password) lets them back in.
- You cannot switch passkeys off while one is your own only way in.
- The passkeys and the [requirement](#requiring-passkeys) are kept, and apply again when passkeys are back on.

[Experimental features](operations.md#experimental-features) describes the same switch through the API.

## Adding a passkey

1. Open your personal settings, **Sign-in methods**. The card **Passkeys** is there while the feature is on.
2. Press **Add a passkey**. If you signed in more than 10 minutes ago, the console first asks you to confirm it is you: with a passkey you hold already, with your password if you hold no passkey, or through an auth provider you linked.
3. Name it after where it lives, such as *Work laptop*, and press **Continue**. The browser asks where to keep it, and for your fingerprint, face or PIN.

Add a second one on another device, or on a security key, so that losing one does not lock you out. A device keeps one passkey of yours for the instance, and you can hold up to 10. The list says where each is kept:

| In the list | Meaning |
|---|---|
| *Synced between devices* | A password manager has copied it to your other devices, and losing one of them loses nothing. |
| *Not synced yet* | It can be synced but has no copy so far. Losing the device now loses it. |
| *On one device only* | It never leaves the device it was made on, such as a security key. |

You rename and remove a passkey from the menu of its row. Removing one also asks for a recent sign-in, and your last way in cannot be removed: add another passkey, set a password or link an auth provider first. The instance mails you when a passkey of yours is added or removed, if it [sends mail](mail.md#what-is-mailed). If you did not do it, tell an instance admin.

**When you are invited.** While **Passkey sign-in** is on, the invitation page offers **Create a passkey** beside the password form, wherever a password would be accepted too. You then join without a password.

**Without a password.** Once you can sign in with a passkey alone, you can remove your password under **Sign-in methods**. To have one again, ask an instance admin for a password reset link: **Forgot your password?** mails nothing to a member who has no password.

## Signing in with a passkey

On the sign-in page press **Sign in with a passkey**, choose the passkey the browser offers and unlock it. There is no email to type. Many browsers also suggest your passkey when you click the email field.

A passkey alone is enough, whatever the instance requires: holding the device and unlocking it are two proofs already.

It does not sign you in when:

- your email domain is [enforced](sso.md#sso-enforcement-and-local-login) to an auth provider: the page names the provider to use;
- an instance admin switched **Passkey sign-in** off: the button is gone, and the passkey still confirms your password;
- you opened the console at another address than the instance's own.

## Confirming a password with a passkey

While you hold a passkey, your password alone no longer signs you in. After the password the page asks you to **Confirm with your passkey**, so somebody who learned the password gets no further. The same happens after you set a new password with a reset link.

You have 5 minutes and five tries. After that the sign-in page opens again and says that the sign-in was cancelled: start with the password once more.

Signing in through an auth provider never asks for a passkey, since the provider decides how you prove who you are there.

## Requiring passkeys

An instance admin chooses who must confirm a password with a passkey under **Auth settings**, on the card **Passkeys**:

| Require a passkey with the password | Who is asked |
|---|---|
| **Off**, the default | Only members who hold a passkey. |
| **Instance admins** | Also every instance admin. |
| **Everyone** | Also every member who signs in with a password. |

A member the requirement covers who holds no passkey is asked to **Add a passkey to continue** right after their next password, and is then signed in. Sessions already open stay open, and members who sign in through an auth provider are not asked.

Before you switch it on:

1. **Add a passkey of your own.** The setting is refused while it would cover you and you hold none.
2. **Ask members to add theirs, and give them time.** The first passkey is trusted on the password alone: whoever knows the password of a member without a passkey can add the first one, and is then the one who holds it.
3. **Tell members what they need**: a device or a password manager that keeps passkeys. Someone without either cannot finish signing in with a password.

**Passkey sign-in**, on the same card, decides whether a passkey alone signs members in. Switched off, it ends the sessions opened that way, and passkeys still confirm passwords.

To run the instance without passwords altogether, switch **Local login** off too, on the card **Sign-in**. You need a passkey or a linked account at an enabled auth provider yourself, and passwords stop working for everybody, so check first that every member has another way in. While local login is off a passkey accepts no invitation: new members join through an auth provider. A password reset link does not work either, so to let in a member who lost their only passkey, switch local login on until they have set a password and added a new one.

## When a passkey is lost

A member who still has another passkey, or an auth provider linked, signs in with that and removes the lost one under **Sign-in methods**. Otherwise somebody has to remove it for them.

### An instance admin removes it

1. Make sure it is really the member who asks: removing their passkeys makes their password enough again.
2. Open **Members**, the member's page and its tab **Sign-in methods**.
3. Press **Remove** beside the lost passkey, or **Remove all**. It stops working at once. If a device was stolen, also revoke the member's sessions in the tab **Sessions**: those already open stay open.
4. If the passkey was their only way in, the page says so and offers **Issue a password reset link**. Hand the link to the member, who sets a password with it. While local login is off neither a password nor the link signs them in: switch **Local login** on first, under **Auth settings**.

The member then signs in with their password, and adds a new passkey on the spot if one is required of them.

### An operator removes it

When no instance admin can sign in, somebody with the database's credentials runs the command where the server runs:

```sh
flagnetic admin reset-passkeys ada@example.com
```

It removes every passkey of that member and prints how many there were; the member is not mailed. Their password signs them in again, once `flagnetic admin unlock` has switched local login back on if it was off. If they have none, let [another instance admin](operations.md#the-first-instance-admin) issue them a password reset link; `flagnetic admin create` makes one when there is nobody else.

[`flagnetic admin unlock`](operations.md#break-glass-flagnetic-admin-unlock) is the other emergency command: it stops requiring passkeys, switches passkey sign-in and local login back on and lifts every enforced domain. It removes no passkey, so a member who lost theirs needs `reset-passkeys` as well.

## Moving to another address

Moving the instance to another host ends every passkey, as [above](#the-instances-address). The instance does not know that the old ones are dead: it goes on asking for them after a password, and counts them as a way in. Plan for it:

1. **Before the move**, have every member who signs in with a passkey alone get a password or link an auth provider. At least one instance admin needs a password they know, and **Local login** has to be on for it to work.
2. **Change `FLAGNETIC_BASE_URL`** and restart every replica. The addresses registered at your [auth providers](sso.md) are built from it too, so register the new ones there.
3. **Let an instance admin in**: run `flagnetic admin reset-passkeys` with their email. They sign in at the new address with their password, and add a new passkey.
4. **Remove everybody else's old passkeys**, on each member's page with **Remove all** or with the same command. From then on a member's password signs them in, and they add a new passkey.

If the address was changed by mistake, set it back: the passkeys made for it work again.
