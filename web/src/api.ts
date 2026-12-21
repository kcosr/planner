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
export async function api<T>(path: string, body?: unknown): Promise<T> {
  const result = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Planner': '1', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: JSON.stringify(body),
    cache: 'no-store',
    redirect: 'error',
  })
  if (result.status === 401) {
    window.dispatchEvent(new Event('planner:unpaired'))
  }
  if (!result.ok) {
    const problem = await result.json().catch(() => null)
    throw new ApiError(
      result.status,
      problem?.error ?? { code: 'request_failed', message: 'Request failed (' + result.status + '). Try again.' },
    )
  }
  return (await result.json()) as T
}
