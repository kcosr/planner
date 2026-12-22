import { useRef } from 'react'
import { uid } from './calendar'
import type { Attempt } from './records'
import { useFormDraft, type FormDraft } from './store'

export type Sent = {
  attempt: Attempt
  /** Whether the draft on screen is still the one that was sent. */
  current: () => boolean
  remember?: FormDraft['remember']
}

/** A save that a form can repeat, and what it sent. */
export type SentEntry = Attempt & {
  content: string
  matchingTags: string[]
  matchingLists: (string | undefined)[]
  field?: symbol
  title?: string
  scope?: string
  /** Retry in the error notice, only while the outcome is unknown. */
  retry?: () => void
  /** Whether its task has shown up in the plan. */
  arrived?: boolean
  /** Its draft or its task is gone, so a late reply must leave the current input alone. */
  ended?: boolean
}

/** Look through all unanswered versions of the draft, newest first.
 * A remote edit can change the default list or remove the tag chooser.
 * An explicit choice can also return to a formerly automatic destination.
 */
export function entryAttempt(
  unconfirmed: SentEntry[],
  { choice, tags, list, selectedList }: { choice?: string; tags: string[]; list: string; selectedList?: string },
  ...sending: unknown[]
): SentEntry {
  const content = JSON.stringify(sending)
  const previous = unconfirmed.findLast(
    (entry) =>
      !entry.ended &&
      entry.content === content &&
      entry.matchingLists.includes(selectedList) &&
      (!choice || entry.matchingTags.includes(choice)),
  )
  return (
    previous ?? {
      content,
      operation: uid(),
      id: uid(),
      matchingTags: choice ? [choice] : tags,
      matchingLists: [selectedList, list],
    }
  )
}

/**
 * Saving the same content again repeats the original request, so a lost reply
 * can't add or change anything twice. Changed content is a new request.
 * Retry in the error notice can confirm a save after the draft was edited or
 * closed, so pass the choices on screen to tell which draft it belongs to.
 */
export function useAttempt(...draft: unknown[]) {
  const last = useRef<{ key: string; attempt: Attempt } | undefined>(undefined)
  const { current, remember, unconfirmed, matches, retryUnchanged } = useFormDraft(JSON.stringify(draft))
  function send(...content: unknown[]): Sent {
    const key = JSON.stringify(content)
    if (last.current?.key !== key) last.current = { key, attempt: { operation: uid(), id: uid() } }
    const { attempt } = last.current
    return {
      attempt,
      current,
      remember(retry) {
        if (!retry && last.current?.attempt === attempt) last.current = undefined
        remember(retry)
      },
    }
  }
  return Object.assign(send, { unconfirmed, matches, retryUnchanged })
}
