/** Something that can generate text: a pretend model now, MLX later. */
export interface Engine {
  /**
   * Produces text piece by piece. When `signal` is aborted, it stops before
   * starting the next token. A token in progress is always finished.
   */
  generate(prompt: string, signal: AbortSignal): AsyncIterable<string>;
}
