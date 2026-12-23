/**
 * The in-app guide. One list of questions per screen (keyed by its route).
 * Text is English and goes through the translator; write screen labels as [[Label]] using the exact English label
 * so each step shows the label as the user sees it.
 */
export interface HelpTopic {
  /** the question, as a user would ask it */
  q: string
  /** short numbered steps */
  steps: string[]
  /** one extra line: a caution or a shortcut */
  tip?: string
  /** shown only with one of these permissions ("a|b") */
  perm?: string
  /** shown only when this module is on */
  feature?: string
  /** extra search words */
  keys?: string
}

export const HELP: Record<string, HelpTopic[]> = {
  '/tasks': [
    { q: 'How do I add a task for myself or a colleague?', keys: 'todo follow up reminder',
      steps: ['Press [[New task]].', 'Write what needs doing, then choose the [[Priority]] and who it is [[For]].', 'Add a due day and time if it has a deadline, then press [[Save]].'],
      tip: 'Late and urgent tasks are listed first. [[Everyone]] shows the whole team’s tasks.' },
    { q: 'How do I finish, reopen or delete a task?',
      steps: ['Press the round tick beside the task to finish it. It moves to [[Done]].', 'To bring it back, open [[Done]] and press the arrow beside it.', 'To delete, press the pencil, then [[Delete]].'] },
  ],
}
