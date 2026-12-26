export interface MemoryBudgetConfig {
  /** The most text the agent can keep in mind, counted in tokens. */
  maxContextTokens: number;
  /** Above this much context memory, the agent is the first to be moved to disk. */
  softCapMB: number;
}

/** How much memory an agent may use for its context. */
export class MemoryBudget {
  readonly maxContextTokens: number;
  readonly softCapMB: number;

  constructor({ maxContextTokens, softCapMB }: MemoryBudgetConfig) {
    for (const [name, value] of Object.entries({ maxContextTokens, softCapMB })) {
      if (!Number.isInteger(value) || value < 1) {
        throw new Error(`Memory budget: ${name} must be a positive whole number`);
      }
    }
    this.maxContextTokens = maxContextTokens;
    this.softCapMB = softCapMB;
    Object.freeze(this);
  }
}
