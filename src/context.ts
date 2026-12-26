import type { Os } from "./data/recipe.ts";

/** How far a slow step is. `total` is undefined when the size isn't known. */
export type Progress = {
  label: string;
  done: number;
  total: number | undefined;
  unit: "bytes" | "steps";
};

/**
 * Everything a command needs from the outside world. Tests pass in their own.
 */
export type Context = {
  /** The server's main folder. */
  root: string;
  os: Os;
  fetch: typeof fetch;
  /** URL or local path of the registry's index.json. */
  registry: string;
  githubToken?: string | undefined;
  log: (message: string) => void;
  progress: (progress: Progress) => void;
  /**
   * Asks a yes/no question. `enter` is the answer when the admin just presses
   * Enter.
   */
  confirm: (question: string, enter: boolean) => Promise<boolean>;
  /** Free bytes on the disk of the server folder. */
  freeSpace: () => number;
  /** On Linux, whether programs for 32-bit systems work too. */
  runs32Bit: boolean;
  /**
   * Runs another program in the server folder, and hands it the terminal.
   * Returns its exit code, or null if the admin stopped it.
   */
  run: (program: string, args: string[]) => Promise<number | null>;
};
