import '../themes/tokens'
import { useEffect, useState, type FormEvent } from 'react'
import {
  Bot,
  CalendarDays,
  Check,
  ChevronLeft,
  Copy,
  History,
  KeyRound,
  Laptop,
  Loader,
  Plus,
  RefreshCw,
  Search,
  Smartphone,
  X,
} from 'lucide-react'
import { Dialog, IconButton } from '../app/ui'
import { api } from '../api'
import { bundled, pairedOrigin, request } from '../offline'
import { connectionLabels, usePhoneStatus } from '../SyncButton'
import './access.css'

const permissions = { read: 'Read only', write: 'Read and write', custom: 'Custom' } as const
const toolGroups = {
  display: 'Show on my device',
  selection: 'Read selected tasks',
  read: 'Read',
  write: 'Write',
  delete: 'Delete',
} as const
type Preset = keyof typeof permissions
type Client = {
  id: string
  name: string
  kind: 'agent' | 'device'
  preset: Preset | null
  created: string
  tools: string[]
}
type Tool = { name: string; description: string; kind: keyof typeof toolGroups }
type Directory = { current: string; clients: Client[]; tools: Tool[] }
type Invite = { code: string; expires: string }
type Result = { token: string; id: string }
const message = (error: unknown) =>
  error instanceof Error ? error.message : 'Could not reach Planner. Check your connection.'

type OwnerPath =
  | '/api/access'
  | '/api/activity'
  | `/api/activity?before=${number}`
  | '/api/agents'
  | '/api/grants'
  | '/api/revoke'
  | '/api/codes'

// Owner actions always need a live server. Never put them in the phone edit queue.
async function admin<T>(path: OwnerPath, body?: object): Promise<T> {
  if (!bundled) return api<T>(path, body)
  if (path === '/api/access' && !pairedOrigin(await request('status')))
    throw new Error('Connect this phone to a Planner server to manage devices, agents and shared activity.')
  return request<T>('admin', { path, body })
}

async function loadDirectory() {
  const directory = await admin<Directory>('/api/access')
  if (
    !directory ||
    typeof directory.current !== 'string' ||
    !Array.isArray(directory.clients) ||
    !directory.clients.every(
      (c) =>
        c &&
        typeof c.id === 'string' &&
        typeof c.name === 'string' &&
        typeof c.created === 'string' &&
        ['agent', 'device'].includes(c.kind) &&
        (c.preset === null || Object.hasOwn(permissions, c.preset)) &&
        Array.isArray(c.tools) &&
        c.tools.every((t) => typeof t === 'string'),
    ) ||
    !Array.isArray(directory.tools) ||
    !directory.tools.every(
      (t) =>
        t && typeof t.name === 'string' && typeof t.description === 'string' && Object.hasOwn(toolGroups, t.kind),
    )
  ) {
    throw new Error('Could not read devices and agents. Refresh to try again.')
  }
  return directory
}

export function Pairing({ onPaired }: { onPaired: () => void }) {
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function pair(event: FormEvent) {
    event.preventDefault()
    if (busy || bundled) return
    if (!name.trim() || code.length !== 6) {
      setError('Enter a device name and your six-digit code.')
      return
    }
    setBusy(true)
    setError('')
    try {
      await api('/api/pair', { name: name.trim(), code })
      onPaired()
    } catch (error) {
      setError(message(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="signin pairing">
      <form className="stack" onSubmit={pair}>
        <div className="brand">
          <CalendarDays aria-hidden /> Planner
        </div>
        <section className="stack compact">
          <h1>Pair this device</h1>
          <p>
            Get a code from <b>Devices and agents</b> on a paired device, or from the server terminal.
          </p>
        </section>
        <label>
          Device name
          <input
            required
            autoFocus
            autoComplete="off"
            placeholder="Kitchen tablet"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          Pairing code
          <input
            required
            className="inviteDigits"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="000000"
            pattern="[0-9]{6}"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          />
        </label>
        {error && (
          <p role="alert" className="notice error">
            {error}
          </p>
        )}
        <button disabled={busy} className="primary">
          {busy ? 'Pairing…' : 'Pair device'}
        </button>
        <small>This browser will stay paired until you revoke access or clear its site data.</small>
        <details>
          <summary>Need your first code?</summary>
          <p>
            Start Planner on your computer, or run <code>planner pair --database &lt;path&gt;</code> with your
            Planner database. Each code works once for five minutes.
          </p>
        </details>
      </form>
    </main>
  )
}

function McpEndpoint() {
  const { status, error } = usePhoneStatus()
  if (!bundled) return <CopyValue label="MCP endpoint" value={location.origin + '/mcp'} />
  if (error || status?.mode !== 'paired' || !status.origin)
    return <small>MCP endpoint unavailable. Check sync details.</small>
  return (
    <CopyValue
      key={status.origin}
      label={'MCP endpoint · ' + connectionLabels[status.connection]}
      value={status.origin + '/mcp'}
    />
  )
}

function CopyValue({ label, value, secret = false }: { label: string; value: string; secret?: boolean }) {
  const [status, setStatus] = useState('')
  const copy = async (field: HTMLInputElement) => {
    field.focus()
    field.select()
    try {
      await navigator.clipboard.writeText(value)
      setStatus('Copied')
    } catch {
      // Clipboard APIs can be unavailable on a plain HTTP LAN.
      setStatus('Selected. Use Copy on your device.')
    }
  }
  return (
    <div className="stack compact copyValue">
      <label>
        {label}
        <span className="row">
          <input
            readOnly
            aria-label={label}
            value={value}
            className={secret ? 'mono' : ''}
            onFocus={(e) => e.target.select()}
          />
          <IconButton
            className="icon border"
            label={'Copy ' + label}
            onClick={(e) => {
              void copy(e.currentTarget.previousElementSibling as HTMLInputElement)
            }}
          >
            {status === 'Copied' ? <Check /> : <Copy />}
          </IconButton>
        </span>
      </label>
      {status && <small role="status">{status}</small>}
    </div>
  )
}

function PairCode({ invite, close }: { invite: Invite; close: () => void }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.ceil((Date.parse(invite.expires) - now) / 1000)
  return (
    <div className="accessCode row">
      <div className="grow stack compact">
        {seconds > 0 ? (
          <>
            <strong className="inviteDigits">{invite.code}</strong>
            <small>
              Use once within {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}. Enter this code
              on the new device.
            </small>
          </>
        ) : (
          <p>Code expired. Create another to pair a device.</p>
        )}
      </div>
      <IconButton label="Hide code" onClick={close}>
        <X />
      </IconButton>
    </div>
  )
}

function AgentEditor({
  entry,
  tools,
  save,
  busy,
  back,
}: {
  entry?: Client
  tools: Tool[]
  save: (name: string, preset: Preset, grants: string[]) => void
  busy: boolean
  back: () => void
}) {
  const read = tools.filter((t) => t.kind === 'read').map((t) => t.name)
  const write = tools.filter((t) => t.kind === 'read' || t.kind === 'write').map((t) => t.name)
  const [name, rename] = useState(entry?.name ?? '')
  const [selected, setSelected] = useState(entry?.tools ?? read)
  const [query, search] = useState('')
  const [preset, setPreset] = useState<Preset>(entry?.preset ?? 'read')
  const [confirm, setConfirm] = useState(false)
  const deletions = tools.filter((t) => t.kind === 'delete' && selected.includes(t.name))
  const term = query.trim().toLowerCase()
  const visible = tools.filter((t) =>
    `${toolGroups[t.kind]} ${t.name} ${t.description}`.toLowerCase().includes(term),
  )
  const groups = Object.entries(toolGroups)
    .map(([kind, label]) => ({ kind, label, group: visible.filter((t) => t.kind === kind) }))
    .filter(({ group }) => group.length)
  const bulkGroups = groups.filter(({ kind }) => kind === 'read' || kind === 'write' || kind === 'delete')
  function selectTools(group: Tool[], checked: boolean) {
    setSelected((current) => {
      const next = new Set(current)
      for (const { name } of group) {
        if (checked) next.add(name)
        else next.delete(name)
      }
      return [...next]
    })
  }
  const saveLabel = entry ? 'Update permissions' : 'Create agent'
  return (
    <form
      className="stack accessForm"
      onSubmit={(e) => {
        e.preventDefault()
        if (busy || !name.trim()) return
        if (deletions.some((t) => !entry?.tools.includes(t.name))) setConfirm(true)
        else save(name.trim(), preset, selected)
      }}
    >
      <button type="button" className="backButton" onClick={back} disabled={busy}>
        <ChevronLeft /> All devices and agents
      </button>
      <h3>{entry ? entry.name : 'New agent'}</h3>
      {!entry && (
        <label>
          Agent name
          <input
            required
            placeholder="Planning assistant"
            autoFocus
            value={name}
            onChange={(e) => rename(e.target.value)}
          />
        </label>
      )}
      <label>
        Permissions
        <select
          value={preset}
          onChange={(e) => {
            const next = e.target.value as Preset
            setPreset(next)
            if (next !== 'custom') setSelected(next === 'read' ? read : write)
          }}
        >
          {Object.entries(permissions).map(([id, label]) => (
            <option value={id} key={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <small>
        {preset === 'read'
          ? 'Includes all current and future planning data, including notes and completed work. Use Custom to share selected tasks.'
          : preset === 'write'
            ? 'Includes current and future planning reads and writes. Use Custom to allow deletion, open a screen or read selected tasks.'
            : 'Select whole groups or individual tools. New tools stay off until you select them.'}
      </small>
      {preset === 'custom' && (
        <section className="stack compact">
          <div className="row wrap">
            <strong className="grow">
              {selected.length} of {tools.length} tools
            </strong>
            <button type="button" className="border" onClick={() => setSelected([])}>
              Clear all
            </button>
          </div>
          <label className="filter">
            <Search />
            <input
              type="search"
              aria-label="Find tools"
              value={query}
              placeholder="Find a tool"
              onChange={(e) => search(e.target.value)}
            />
          </label>
          {selected.includes('get_selection') &&
            (!selected.includes('list_tasks') || !selected.includes('get_day_list')) && (
              <small role="status">
                {!selected.includes('list_tasks')
                  ? 'To read selected tasks, also enable list_tasks.'
                  : 'To read tasks selected on Day, also enable get_day_list.'}
              </small>
            )}
          {!groups.length && <p>No matching tools.</p>}
          {bulkGroups.length > 0 && (
            <>
              {term && <small>Group checkboxes affect matching tools only.</small>}
              <div className="grantGroups">
                {bulkGroups.map(({ kind, label, group }) => {
                  const count = group.filter((tool) => selected.includes(tool.name)).length
                  return (
                    <label key={kind}>
                      <input
                        type="checkbox"
                        aria-label={`All ${term ? 'matching ' : ''}${kind} tools`}
                        checked={count === group.length}
                        ref={(input) => {
                          if (input) input.indeterminate = count > 0 && count < group.length
                        }}
                        onChange={(e) => selectTools(group, e.target.checked)}
                      />
                      <span className={kind === 'delete' ? 'danger' : ''}>
                        {label}{' '}
                        <small>
                          {count}/{group.length}
                        </small>
                      </span>
                    </label>
                  )
                })}
              </div>
            </>
          )}
          {groups.map(({ kind, label, group }) => (
            <fieldset className="grants" key={kind}>
              <legend className={kind === 'delete' ? 'danger' : ''}>{label}</legend>
              {group.map((t) => (
                <label key={t.name}>
                  <input
                    type="checkbox"
                    aria-label={t.name}
                    aria-describedby={'grant-' + t.name}
                    checked={selected.includes(t.name)}
                    onChange={(e) => selectTools([t], e.target.checked)}
                  />
                  <span>
                    <code>{t.name}</code>
                    <small id={'grant-' + t.name}>{t.description}</small>
                  </span>
                </label>
              ))}
            </fieldset>
          ))}
        </section>
      )}
      <div className="actions">
        <small className="grow">
          {deletions.length
            ? `${deletions.length} deletion ${deletions.length === 1 ? 'tool' : 'tools'} enabled`
            : 'No deletion permission'}
        </small>
        <button type="submit" className="primary" disabled={busy || !name.trim()}>
          {saveLabel}
        </button>
      </div>
      {confirm && (
        <Dialog title="Allow deletion?" close={() => setConfirm(false)}>
          <div className="stack">
            <p>{name} will be able to delete records with these tools.</p>
            <ul>
              {deletions.map((tool) => (
                <li key={tool.name}>
                  <code>{tool.name}</code>
                </li>
              ))}
            </ul>
            <div className="actions">
              <button type="button" onClick={() => setConfirm(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="primary danger"
                onClick={() => {
                  setConfirm(false)
                  save(name.trim(), preset, selected)
                }}
              >
                Allow deletion
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </form>
  )
}

export function Access({ close }: { close: () => void }) {
  const [activity, openActivity] = useState(false)
  const [directory, setDirectory] = useState<Directory>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [invite, setInvite] = useState<Invite>()
  const [revoke, setRevoke] = useState<Client>()
  const [edit, setEdit] = useState<'create' | Client>()
  const [credential, setCredential] = useState<Result>()
  const [refresh, trigger] = useState(0)
  useEffect(() => {
    let ignore = false
    setError('')
    loadDirectory()
      .then((v) => {
        if (!ignore) setDirectory(v)
      })
      .catch((e) => {
        if (!ignore) setError(message(e))
      })
    return () => {
      ignore = true
    }
  }, [refresh])
  async function act(fn: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await fn()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  function saveAgent(name: string, preset: Preset, tools: string[]) {
    void act(async () => {
      if (edit === 'create') {
        const credential = await admin<Result>('/api/agents', { name, preset, tools })
        if (!credential || !credential.token || typeof credential.token !== 'string')
          throw new Error(
            'Could not read the credential. Refresh and check for the new agent before trying again.',
          )
        setCredential(credential)
      } else {
        await admin('/api/grants', { id: edit!.id, preset, tools })
        setNotice('Permissions updated for ' + name + '.')
      }
      setEdit(undefined)
      trigger((x) => x + 1)
    })
  }
  const isCurrent = (client: Client) => client.id === directory?.current
  function clients(kind: Client['kind']) {
    const group = directory!.clients.filter((c) => c.kind === kind)
    return (
      <>
        {group.length === 0 && <small>No {kind === 'device' ? 'devices' : 'agents'} connected.</small>}
        {group.map((client) => (
          <div className="accessRow row wrap" key={client.id}>
            {kind === 'agent' ? <Bot /> : isCurrent(client) ? <Laptop /> : <Smartphone />}
            <div className="grow">
              <strong>{client.name}</strong>
              {isCurrent(client) && <span className="tag">This device</span>}
              <small>
                {client.preset && (
                  <>
                    {client.tools.length} {client.tools.length === 1 ? 'tool' : 'tools'} ·{' '}
                    {permissions[client.preset]} ·{' '}
                  </>
                )}
                Added {new Date(client.created).toLocaleDateString()}
              </small>
            </div>
            <div className="row">
              {kind === 'agent' && (
                <button
                  aria-label={'Edit permissions for ' + client.name}
                  disabled={busy}
                  onClick={() => {
                    setNotice('')
                    setEdit(client)
                  }}
                >
                  Permissions
                </button>
              )}
              {bundled && isCurrent(client) ? (
                <button
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await request('settings')
                    })
                  }
                >
                  Manage this phone
                </button>
              ) : (
                <button
                  className="danger"
                  disabled={busy}
                  aria-label={'Revoke ' + client.name}
                  onClick={() => setRevoke(client)}
                >
                  Revoke
                </button>
              )}
            </div>
          </div>
        ))}
      </>
    )
  }
  return (
    <Dialog title="Devices and agents" close={close} locked={busy}>
      <div className="access stack">
        {bundled && (
          <small>These changes require a connection to your Planner server and take effect immediately.</small>
        )}
        {error && (
          <p role="alert" className="notice error">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="notice success">
            {notice}
          </p>
        )}
        {!directory ? (
          error ? (
            <button className="border" onClick={() => trigger((x) => x + 1)}>
              Retry
            </button>
          ) : (
            <p className="row">
              <Loader />
              Loading devices…
            </p>
          )
        ) : credential ? (
          <div className="stack">
            <h3 className="row">
              <KeyRound /> Agent credential
            </h3>
            <p>
              Copy this credential now. Planner will only show it once. Use it as a bearer token for this agent.
            </p>
            <CopyValue label="Agent credential" value={credential.token} secret />
            <McpEndpoint />
            <p>
              For HTTP access, send a POST request to <code>/api/ops/&lt;name&gt;</code> on this server with the
              same bearer token.
            </p>
            <div className="actions">
              <button className="primary" onClick={() => setCredential(undefined)}>
                Done
              </button>
            </div>
          </div>
        ) : activity ? (
          <Activity close={() => openActivity(false)} />
        ) : edit ? (
          <AgentEditor
            entry={edit === 'create' ? undefined : edit}
            tools={directory.tools}
            save={saveAgent}
            busy={busy}
            back={() => {
              setEdit(undefined)
              setError('')
            }}
          />
        ) : (
          <>
            <section className="stack compact">
              <div className="row wrap">
                <h3 className="grow">Paired devices</h3>
                <IconButton
                  label="Refresh devices and agents"
                  onClick={() => {
                    setNotice('')
                    setInvite(undefined)
                    trigger((x) => x + 1)
                  }}
                >
                  <RefreshCw />
                </IconButton>
                <button
                  className="border"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      const code = await admin<Invite>('/api/codes', {})
                      if (
                        !code ||
                        typeof code.code !== 'string' ||
                        typeof code.expires !== 'string' ||
                        !Number.isFinite(Date.parse(code.expires))
                      )
                        throw new Error('Could not read the pairing code. Try again.')
                      setInvite(code)
                    })
                  }
                >
                  <Plus /> Pair a device
                </button>
              </div>
              <small>Devices have full access and stay paired until revoked.</small>
              {invite && <PairCode invite={invite} close={() => setInvite(undefined)} />}
              {clients('device')}
            </section>
            <section className="stack compact">
              <div className="row wrap">
                <h3 className="grow">Agents</h3>
                <button
                  className="border"
                  disabled={busy}
                  onClick={() => {
                    setNotice('')
                    setEdit('create')
                  }}
                >
                  <Plus /> Add agent
                </button>
              </div>
              <small>Give each agent its own credential for MCP or HTTP.</small>
              {clients('agent')}
              <McpEndpoint />
            </section>
            <section>
              <button
                className="border"
                disabled={busy}
                onClick={() => {
                  setNotice('')
                  openActivity(true)
                }}
              >
                <History />
                View activity
              </button>
            </section>
          </>
        )}
        {revoke && (
          <Dialog title="Revoke access?" close={() => setRevoke(undefined)}>
            <div className="stack">
              <p>
                {isCurrent(revoke)
                  ? 'This device will be signed out. You will need a new pairing code to reconnect.'
                  : revoke.name + ' will lose access immediately. Other devices and agents can keep working.'}
              </p>
              <div className="actions">
                <button onClick={() => setRevoke(undefined)}>Cancel</button>
                <button
                  className="primary danger"
                  onClick={() =>
                    void act(async () => {
                      setRevoke(undefined)
                      await admin('/api/revoke', { id: revoke.id })
                      // Use the same transition as live revocation. The server message
                      // can arrive before this response and already show pairing.
                      if (isCurrent(revoke)) window.dispatchEvent(new Event('planner:unpaired'))
                      else {
                        setNotice('Access revoked for ' + revoke.name + '.')
                        trigger((x) => x + 1)
                      }
                    })
                  }
                >
                  Revoke access
                </button>
              </div>
            </div>
          </Dialog>
        )}
      </div>
    </Dialog>
  )
}

type ActivityPage = {
  rows: { seq: number; at: string; client: string; action: string }[]
  next: number | null
}

const localTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function Activity({ close }: { close: () => void }) {
  const [log, setLog] = useState<ActivityPage>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [request, load] = useState<{ before?: number }>({})
  useEffect(() => {
    let ignore = false
    const { before } = request
    setLoading(true)
    setError('')
    admin<ActivityPage>(before === undefined ? '/api/activity' : `/api/activity?before=${before}`)
      .then(({ rows, next }) => {
        if (
          !Array.isArray(rows) ||
          !rows.every(
            (row) =>
              row &&
              typeof row.action === 'string' &&
              typeof row.client === 'string' &&
              Number.isSafeInteger(row.seq) &&
              typeof row.at === 'string' &&
              Number.isFinite(Date.parse(row.at)),
          ) ||
          (next !== null && !Number.isSafeInteger(next))
        )
          throw new Error('Could not read activity. Try again.')
        if (!ignore)
          setLog((previous) => ({
            rows: before === undefined ? rows : [...(previous?.rows ?? []), ...rows],
            next,
          }))
      })
      .catch((e) => {
        if (!ignore) setError(message(e))
      })
      .finally(() => {
        if (!ignore) setLoading(false)
      })
    return () => {
      ignore = true
    }
  }, [request])
  return (
    <div className="stack accessHistory">
      <button type="button" className="backButton" onClick={close}>
        <ChevronLeft /> All devices and agents
      </button>
      <div className="row">
        <h3 className="grow">Activity</h3>
        <IconButton label="Refresh activity" disabled={loading} onClick={() => load({})}>
          <RefreshCw />
        </IconButton>
      </div>
      <small>Changes made by devices and agents, newest first. Times are local to this device.</small>
      {log && !log.rows.length && <p>No changes yet.</p>}
      {log && log.rows.length > 0 && (
        <ol aria-label="Activity">
          {log.rows.map((row) => (
            <li key={row.seq}>
              <strong>{row.action}</strong>
              <div className="row wrap">
                <small className="grow">{row.client}</small>
                <time dateTime={row.at}>{localTime.format(new Date(row.at))}</time>
              </div>
            </li>
          ))}
        </ol>
      )}
      {loading ? (
        <p role="status">Loading changes…</p>
      ) : error ? (
        <div className="stack">
          <p className="notice error" role="alert">
            {error}
          </p>
          <button className="border" onClick={() => load({ ...request })}>
            Retry
          </button>
        </div>
      ) : (
        log?.next != null && (
          <button className="border" onClick={() => load({ before: log.next! })}>
            Show older changes
          </button>
        )
      )}
    </div>
  )
}
