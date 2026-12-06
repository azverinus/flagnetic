const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const defaultLength = 24;

/** One character of the alphabet, each as likely as any other. */
function drawCharacter(allowed: string): string {
  // A byte past the last whole multiple of the alphabet would favour its
  // first characters, so it is drawn again.
  const limit = 256 - (256 % allowed.length);
  const byte = new Uint8Array(1);
  do crypto.getRandomValues(byte);
  while (byte[0]! >= limit);
  return allowed[byte[0]! % allowed.length]!;
}

/**
 * A password drawn in the browser for the member with the email: 24
 * letters and digits, about 143 bits, or as many as `minLength` when the
 * instance asks for more. It never holds the part of the email before the
 * @, which the password policy refuses.
 */
export function generatePassword(email: string, minLength = 0): string {
  const local = email.trim().toLowerCase().split("@")[0]!;
  // One character is left out of the draw; a longer part is so unlikely to
  // turn up that drawing again is enough.
  const allowed =
    local.length === 1
      ? [...alphabet].filter((character) => character.toLowerCase() !== local).join("")
      : alphabet;
  const length = Math.max(defaultLength, minLength);
  for (;;) {
    const password = Array.from({ length }, () => drawCharacter(allowed)).join("");
    if (local === "" || !password.toLowerCase().includes(local)) return password;
  }
}
