/** Evidry cannot run tests safely as asked. The message says what the user can do. */
export class RunnerError extends Error {
  override name = 'RunnerError';
}
