import { hasPermission, requireAuth } from "../lib/authz"

type FeedSettings = {
  user_id: string
  token_hash: string | null
  enabled: number
  include_events: number
  include_tasks: number
  include_submissions: number
  include_completed_tasks: number
  task_sync_scope: "all" | "assigned"
  submission_sync_scope: "all" | "assigned"
}

type CalendarRow = {
  id: string
  title: string
  description: string | null
  starts_at: string
  ends_at: string | null
  is_all_day: number
  location: string | null
  updated_at: string
}

type TaskRow = {
  id: string
  title: string
  description: string | null
  scope: "class_representative" | "class"
  status: string
  due_at: string
  updated_at: string
}

type SubmissionRow = {
  id: string
  title: string
  description: string | null
  destination: string
  due_at: string
  status: string
  updated_at: string
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status })

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  )
  return [...new Uint8Array(digest)]
    .map(value => value.toString(16).padStart(2, "0"))
    .join("")
}

function escapeIcs(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;")
}

function foldIcsLine(line: string): string {
  const chunks: string[] = []
  let current = ""
  let byteLength = 0
  for (const character of line) {
    const length = new TextEncoder().encode(character).length
    if (byteLength + length > 73) {
      chunks.push(current)
      current = " " + character
      byteLength = 1 + length
    } else {
      current += character
      byteLength += length
    }
  }
  chunks.push(current)
  return chunks.join("\r\n")
}

function toIcsDate(value: string): string | null {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return null
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z")
}

function toIcsDateOnly(value: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value.replace(/-/g, "")
  }
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return null
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date)
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]))
  if (!values.year || !values.month || !values.day) return null
  return values.year + values.month + values.day
}

function addOneDay(date: string): string {
  const year = Number(date.slice(0, 4))
  const month = Number(date.slice(4, 6)) - 1
  const day = Number(date.slice(6, 8))
  const next = new Date(Date.UTC(year, month, day + 1))
  return next.toISOString().slice(0, 10).replace(/-/g, "")
}

function eventBlock(input: {
  uid: string
  title: string
  description?: string | null
  start: string
  end?: string | null
  allDay?: boolean
  location?: string | null
  url: string
  updatedAt?: string
}): string | null {
  const start = input.allDay ? toIcsDateOnly(input.start) : toIcsDate(input.start)
  if (!start) return null
  const end = input.end
    ? (input.allDay ? toIcsDateOnly(input.end) : toIcsDate(input.end))
    : null
  const stamp = toIcsDate(input.updatedAt || new Date().toISOString()) ||
    toIcsDate(new Date().toISOString())!
  const lines = [
    "BEGIN:VEVENT",
    `UID:${input.uid}@38r-seiryofes.com`,
    `DTSTAMP:${stamp}`,
    `LAST-MODIFIED:${stamp}`,
    `SUMMARY:${escapeIcs(input.title)}`,
    `URL:${input.url}`,
  ]
  if (input.allDay) {
    lines.push(`DTSTART;VALUE=DATE:${start}`)
    lines.push(`DTEND;VALUE=DATE:${addOneDay(end || start)}`)
  } else {
    lines.push(`DTSTART:${start}`)
    if (end) lines.push(`DTEND:${end}`)
  }
  if (input.description) {
    lines.push(`DESCRIPTION:${escapeIcs(input.description)}`)
  }
  if (input.location) {
    lines.push(`LOCATION:${escapeIcs(input.location)}`)
  }
  lines.push("END:VEVENT")
  return lines.map(foldIcsLine).join("\r\n")
}

async function calendarResponse(blocks: Array<string | null>, request: Request): Promise<Response> {
  const body = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//38R Seiryofes//Calendar Feed//JA",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:38R 星陵祭準備",
    ...blocks.filter((block): block is string => Boolean(block)),
    "END:VCALENDAR",
    "",
  ].join("\r\n")
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body))
  const etag = '"' + [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, "0")).join("") + '"'
  const headers = new Headers({
    "Content-Type": "text/calendar; charset=utf-8",
    "Cache-Control": "no-store, no-cache, must-revalidate",
    "Content-Disposition": 'inline; filename="38r-calendar.ics"',
    "X-Content-Type-Options": "nosniff",
    ETag: etag,
  })
  if (request.headers.get("If-None-Match") === etag) {
    return new Response(null, { status: 304, headers })
  }
  return new Response(body, { headers })
}

async function getSettings(env: Env, userId: string): Promise<FeedSettings | null> {
  return env.DB.prepare(
    "SELECT user_id, token_hash, enabled, include_events, include_tasks, " +
    "include_submissions, include_completed_tasks, task_sync_scope, submission_sync_scope " +
    "FROM user_calendar_feeds WHERE user_id = ?",
  ).bind(userId).first<FeedSettings>()
}

async function handleSettings(
  request: Request,
  env: Env,
  pathParts: string[],
): Promise<Response> {
  const auth = await requireAuth(request, env)
  if (auth instanceof Response) return auth

  if (request.method === "GET" && pathParts.length === 0) {
    const settings = await getSettings(env, auth.user.id)
    return json({
      settings: {
        enabled: settings?.enabled === 1,
        include_events: settings?.include_events !== 0,
        include_tasks: settings?.include_tasks !== 0,
        include_submissions: settings?.include_submissions === 1,
        include_completed_tasks: settings?.include_completed_tasks === 1,
        task_sync_scope: settings?.task_sync_scope ?? "assigned",
        submission_sync_scope: settings?.submission_sync_scope ?? "assigned",
        has_token: Boolean(settings?.token_hash),
      },
    })
  }

  if (request.method === "PUT" && pathParts.length === 0) {
    const body = await request.json().catch(() => null) as Record<string, unknown> | null
    const booleanKeys = [
      "enabled",
      "include_events",
      "include_tasks",
      "include_submissions",
      "include_completed_tasks",
    ] as const
    const validScope = (value: unknown) => value === undefined || value === "all" || value === "assigned"
    if (
      !body ||
      booleanKeys.some(key => body[key] !== undefined && typeof body[key] !== "boolean") ||
      !validScope(body.task_sync_scope) ||
      !validScope(body.submission_sync_scope)
    ) {
      return json({ error: "設定値が正しくありません" }, 400)
    }
    const current = await getSettings(env, auth.user.id)
    const value = (key: typeof booleanKeys[number], fallback: boolean) =>
      body[key] === undefined ? fallback : body[key] === true
    const values = {
      enabled: value("enabled", current?.enabled === 1),
      include_events: value("include_events", current?.include_events !== 0),
      include_tasks: value("include_tasks", current?.include_tasks !== 0),
      include_submissions: value("include_submissions", current?.include_submissions === 1),
      include_completed_tasks: value("include_completed_tasks", current?.include_completed_tasks === 1),
      task_sync_scope: (body.task_sync_scope ?? current?.task_sync_scope ?? "assigned") as "all" | "assigned",
      submission_sync_scope: (body.submission_sync_scope ?? current?.submission_sync_scope ?? "assigned") as "all" | "assigned",
    }
    await env.DB.prepare(`
      INSERT INTO user_calendar_feeds (
        user_id, token_hash, enabled, include_events, include_tasks,
        include_submissions, include_completed_tasks, task_sync_scope,
        submission_sync_scope, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET
        enabled = excluded.enabled,
        include_events = excluded.include_events,
        include_tasks = excluded.include_tasks,
        include_submissions = excluded.include_submissions,
        include_completed_tasks = excluded.include_completed_tasks,
        task_sync_scope = excluded.task_sync_scope,
        submission_sync_scope = excluded.submission_sync_scope,
        updated_at = CURRENT_TIMESTAMP
    `).bind(
      auth.user.id,
      current?.token_hash ?? null,
      Number(values.enabled),
      Number(values.include_events),
      Number(values.include_tasks),
      Number(values.include_submissions),
      Number(values.include_completed_tasks),
      values.task_sync_scope,
      values.submission_sync_scope,
    ).run()
    return json({ settings: values })
  }

  if (request.method === "POST" && pathParts.length === 1 && pathParts[0] === "token") {
    const token = randomToken()
    const tokenHash = await hashToken(token)
    const current = await getSettings(env, auth.user.id)
    await env.DB.prepare(`
      INSERT INTO user_calendar_feeds (
        user_id, token_hash, enabled, include_events, include_tasks,
        include_submissions, include_completed_tasks, task_sync_scope,
        submission_sync_scope, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET
        token_hash = excluded.token_hash,
        updated_at = CURRENT_TIMESTAMP
    `).bind(
      auth.user.id,
      tokenHash,
      current?.enabled ?? 0,
      current?.include_events ?? 1,
      current?.include_tasks ?? 1,
      current?.include_submissions ?? 0,
      current?.include_completed_tasks ?? 0,
      current?.task_sync_scope ?? "assigned",
      current?.submission_sync_scope ?? "assigned",
    ).run()
    const origin = new URL(request.url).origin
    const httpsUrl = `${origin}/api/calendar-sync/feed/${token}.ics`
    return json({
      feed_url: httpsUrl,
      webcal_url: httpsUrl.replace(/^https:/, "webcal:"),
      rotated: Boolean(current?.token_hash),
    })
  }

  if (request.method === "DELETE" && pathParts.length === 1 && pathParts[0] === "token") {
    await env.DB.prepare(
      "UPDATE user_calendar_feeds SET token_hash = NULL, enabled = 0, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?",
    ).bind(auth.user.id).run()
    return json({ success: true })
  }

  return json({ error: "Not Found" }, 404)
}

async function handleFeed(request: Request, env: Env, tokenPath: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } })
  }
  const token = tokenPath.replace(/\.ics$/i, "")
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return new Response("Not Found", { status: 404 })
  const tokenHash = await hashToken(token)
  const settings = await env.DB.prepare(
    "SELECT user_id, token_hash, enabled, include_events, include_tasks, include_submissions, " +
    "include_completed_tasks, task_sync_scope, submission_sync_scope " +
    "FROM user_calendar_feeds WHERE token_hash = ? LIMIT 1",
  ).bind(tokenHash).first<FeedSettings>()
  if (!settings) return new Response("Not Found", { status: 404 })
  if (settings.enabled !== 1) return calendarResponse([], request)

  const origin = new URL(request.url).origin
  const blocks: Array<string | null> = []

  if (settings.include_events === 1 && await hasPermission(env, settings.user_id, "schedule.view")) {
    const rows = await env.DB.prepare(`
      SELECT id, title, description, starts_at, ends_at, is_all_day, location, updated_at
      FROM calendar_events
      ORDER BY starts_at ASC
    `).all<CalendarRow>()
    for (const row of rows.results) {
      blocks.push(eventBlock({
        uid: `calendar-${row.id}`,
        title: row.title,
        description: row.description,
        start: row.starts_at,
        end: row.ends_at,
        allDay: row.is_all_day === 1,
        location: row.location,
        updatedAt: row.updated_at,
        url: `${origin.replace(/^https:\/\/api\./, "https://")}/calendar/${row.id}`,
      }))
    }
  }

  if (settings.include_tasks === 1 && await hasPermission(env, settings.user_id, "tasks.view")) {
    const statusClause = settings.include_completed_tasks === 1 ? "" : "AND t.status != 'done'"
    const assignmentClause = settings.task_sync_scope === "all" ? "" : `
        AND (
          EXISTS (SELECT 1 FROM task_assignees ta WHERE ta.task_id = t.id AND ta.user_id = ?)
          OR EXISTS (
            SELECT 1 FROM task_roles tr
            INNER JOIN user_roles ur ON ur.role_id = tr.role_id
            WHERE tr.task_id = t.id AND ur.user_id = ?
          )
        )`
    const taskQuery = env.DB.prepare(`
      SELECT DISTINCT t.id, t.title, t.description, t.scope, t.status, t.due_at, t.updated_at
      FROM tasks t
      WHERE t.due_at IS NOT NULL
        ${statusClause}
        ${assignmentClause}
      ORDER BY t.due_at ASC
    `)
    const taskStatement = settings.task_sync_scope === "all"
      ? taskQuery
      : taskQuery.bind(settings.user_id, settings.user_id)
    const rows = await taskStatement.all<TaskRow>()
    for (const row of rows.results) {
      const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(row.due_at)
      blocks.push(eventBlock({
        uid: `task-${row.id}`,
        title: `[タスク] ${row.title}`,
        description: row.description || `状態: ${row.status}`,
        start: row.due_at,
        allDay: dateOnly,
        updatedAt: row.updated_at,
        url: `${origin.replace(/^https:\/\/api\./, "https://")}/tasks/${row.scope === "class_representative" ? "class-representative" : "class"}/${row.id}`,
      }))
    }
  }

  if (settings.include_submissions === 1 && await hasPermission(env, settings.user_id, "submissions.view")) {
    const roleJoin = settings.submission_sync_scope === "all"
      ? ""
      : "INNER JOIN user_roles ur ON ur.role_id = s.assigned_role_id"
    const roleFilter = settings.submission_sync_scope === "all" ? "" : "AND ur.user_id = ?"
    const submissionQuery = env.DB.prepare(`
      SELECT DISTINCT s.id, s.title, s.description, s.destination, s.due_at, s.status, s.updated_at
      FROM submissions s
      ${roleJoin}
      WHERE s.due_at IS NOT NULL
        ${roleFilter}
        AND s.status NOT IN ('completed', 'cancelled')
      ORDER BY s.due_at ASC
    `)
    const submissionStatement = settings.submission_sync_scope === "all"
      ? submissionQuery
      : submissionQuery.bind(settings.user_id)
    const rows = await submissionStatement.all<SubmissionRow>()
    for (const row of rows.results) {
      const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(row.due_at)
      blocks.push(eventBlock({
        uid: `submission-${row.id}`,
        title: `[提出] ${row.title}`,
        description: [row.description, `提出先: ${row.destination}`, `状態: ${row.status}`].filter(Boolean).join("\n"),
        start: row.due_at,
        allDay: dateOnly,
        updatedAt: row.updated_at,
        url: `${origin.replace(/^https:\/\/api\./, "https://")}/submissions/${row.id}`,
      }))
    }
  }

  const response = await calendarResponse(blocks, request)
  if (request.method === "HEAD") {
    return new Response(null, { status: response.status, headers: response.headers })
  }
  return response
}

export async function handleCalendarSync(
  request: Request,
  env: Env,
  pathParts: string[],
): Promise<Response> {
  if (pathParts[0] === "feed" && pathParts[1]) {
    return handleFeed(request, env, pathParts[1])
  }
  if (pathParts[0] === "settings") {
    return handleSettings(request, env, [])
  }
  return handleSettings(request, env, pathParts)
}
