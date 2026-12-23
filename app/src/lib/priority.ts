/** Shared by appointments, job cards and tasks. Listed from most to least pressing. */
export const PRIORITIES = ['urgent', 'high', 'normal', 'low'] as const
export type Priority = (typeof PRIORITIES)[number]
export const PRIORITY_LABEL: Record<Priority, string> = { urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' }
export const priorityRank = (p: string | null | undefined): number => { const i = PRIORITIES.indexOf((p ?? 'normal') as Priority); return i < 0 ? 2 : i }
