import type { Experiment } from "@flagnetic/api";
import { createContext, useContext } from "react";

import type { ExperimentAction } from "./experiment-transitions";

/**
 * What an experiment's page hands its tabs: the experiment as read, once
 * read, so no tab waits on it again; the header's transitions, which a
 * tab opens from its own buttons; and whether the definition holds edits
 * not yet saved, which the transitions wait on.
 */
export type ExperimentPage = {
  project: string;
  experiment: Experiment;
  /** A member's name by identifier, for owners and authors. */
  nameOf: (member: string) => string;
  /** Opens the dialog of one of the header's transitions. */
  ask: (action: ExperimentAction) => void;
  /** Whether the definition on the Settings tab holds unsaved edits. */
  editing: boolean;
  setEditing: (editing: boolean) => void;
};

export const ExperimentPageContext = createContext<ExperimentPage | null>(null);

/** The experiment of the page a tab is shown in. */
export function useExperimentPage(): ExperimentPage {
  const page = useContext(ExperimentPageContext);
  if (!page) throw new Error("An experiment's tab is shown inside the experiment's page.");
  return page;
}
