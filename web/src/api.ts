declare global {
  interface Window {
    plannerBack?: () => boolean
    PlannerAndroid?: { refresh: () => void; requestShare?: () => void }
  }
}
type Failure = { code: string; message: string; details?: unknown; retryable?: boolean }
export class ApiError extends Error {
  constructor(
    public status: number,
    public problem: Failure,
  ) {
    super(problem.message)
  }
}
let session = new AbortController()
export function endSession() {
  session.abort()
  session = new AbortController()
}
export async function api<T>(path: string, body?: unknown, options?: Pick<RequestInit, 'keepalive'>): Promise<T> {
  const { signal } = session
  const payload = JSON.stringify(body)
  const result = await fetch(path, {
    signal,
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Planner': '1', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: payload,
    cache: 'no-store',
    redirect: 'error',
    // Large selections can still transfer while the tab is loaded, beyond
    // the browser's 64 KiB budget for outstanding keepalive requests.
    keepalive: options?.keepalive && new Blob([payload]).size <= 64 * 1024,
  })
  if (!signal.aborted && result.status === 401) {
    window.dispatchEvent(new Event('planner:unpaired'))
  }
  if (!result.ok) {
    const problem = await result.json().catch(() => null)
    throw new ApiError(
      result.status,
      typeof problem?.error?.code === 'string' &&
        typeof problem.error.message === 'string' &&
        (result.status < 500 || typeof problem.error.retryable === 'boolean')
        ? problem.error
        : {
            code: 'request_failed',
            message: 'Request failed (' + result.status + '). Try again.',
            retryable: result.status >= 500,
          },
    )
  }
  return (await result.json()) as T
}
