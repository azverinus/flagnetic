import type { Flag } from "@flagnetic/api";
import { createContext, type RefObject, useContext } from "react";

/**
 * What a flag's page hands its tabs: the flag as read, once read, so no
 * tab waits on it again, and the header's Tester button, to which closing
 * the tester returns the keyboard.
 */
export type FlagPage = {
  project: string;
  flag: Flag;
  /** A member's name by identifier, for owners and authors. */
  nameOf: (member: string) => string;
  testerButton: RefObject<HTMLButtonElement | null>;
};

export const FlagPageContext = createContext<FlagPage | null>(null);

/** The flag of the page a tab is shown in. */
export function useFlagPage(): FlagPage {
  const page = useContext(FlagPageContext);
  if (!page) throw new Error("A flag's tab is shown inside the flag's page.");
  return page;
}
