import { useEffect, useEffectEvent, useState } from 'react'
import { sharedFields } from './links'
import { bundled, requestShare } from './offline'

type Fields = ReturnType<typeof sharedFields>

function readShare(event: MessageEvent) {
  // WebView.postWebMessage sends plain data with no source window. Ignore
  // frames, browser windows and unrelated messages.
  if (event.source !== null || typeof event.data !== 'string') return
  try {
    const data: unknown = JSON.parse(event.data)
    if (!data || typeof data !== 'object' || !('type' in data) || data.type !== 'planner.share') return
    if (!('subject' in data) || typeof data.subject !== 'string') return
    if (!('text' in data) || typeof data.text !== 'string' || !data.text.trim()) return
    return sharedFields(data.subject, data.text)
  } catch {
    return
  }
}

export function useAndroidShare(busy: boolean, open: (fields: Fields) => void, notify: (text: string) => void) {
  const [pending, setPending] = useState<Fields | null>(null)
  const present = useEffectEvent(open)
  useEffect(() => {
    if (pending || (!bundled && !window.PlannerAndroid?.requestShare)) return
    const receive = (event: MessageEvent) => {
      const fields = readShare(event)
      if (!fields) return
      window.removeEventListener('message', receive)
      setPending(fields)
      if (document.querySelector('dialog[open]')) notify('Finish this dialog to add the shared task.')
    }
    window.addEventListener('message', receive)
    requestShare()
    return () => window.removeEventListener('message', receive)
  }, [pending, notify])

  useEffect(() => {
    if (!pending || busy) return
    // A date picker or nested confirmation can live outside Workspace state.
    // Wait for the last dialog to close before presenting the next draft.
    const tryOpen = () => {
      if (document.querySelector('dialog[open]')) return
      observer.disconnect()
      present(pending)
      setPending(null)
    }
    const observer = new MutationObserver(tryOpen)
    observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ['open'] })
    tryOpen()
    return () => observer.disconnect()
  }, [pending, busy])
}
