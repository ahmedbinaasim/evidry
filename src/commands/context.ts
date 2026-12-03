// What a command needs from the machine it runs on, so that tests can stand in for it.
export interface Output {
  out(text: string): void;
  err(text: string): void;
}

export interface Context {
  cwd: string;
  env: Record<string, string | undefined>;
  /** Asks the person a yes or no question. Absent when nobody can be asked. */
  ask?: (question: string) => Promise<boolean>;
}
