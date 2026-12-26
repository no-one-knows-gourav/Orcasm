/** From least to most urgent. */
export const PRIORITIES = ['background', 'interactive', 'critical'] as const;

export type Priority = (typeof PRIORITIES)[number];
