import { getUsersWithPermission, hasPermission, requireAuth } from "../lib/authz"
import { createNotificationsForUsers } from "../lib/notifications"

const VALID_TASK_STATUSES = ["todo", "in_progress", "review", "done"] as const
type TaskStatus = typeof VALID_TASK_STATUSES[number]
type TaskPriority = "low" | "medium" | "high" | "urgent"
type OperationType = "task.create" | "task.status.update" | "task.assignees.update" | "task.roles.update" | "task.deadline.update" | "task.priority.update" | "task.delete" | "calendar.event.create" | "calendar.event.update" | "calendar.event.delete" | "calendar.attendance.update" | "decision.create" | "decision.update" | "decision.delete" | "survey.create" | "survey.update" | "survey.delete" | "file.archive" | "file.restore" | "file.rename" | "file.move" | "minutes.create" | "minutes.update" | "minutes.delete" | "submission.status.update" | "news.create" | "news.update" | "news.delete" | "script.create" | "script.update" | "script.delete" | "script.block.update" | "script.structure.create" | "script.structure.update" | "script.structure.delete" | "accounting.receipt.create" | "accounting.receipt.update" | "accounting.receipt.delete" | "accounting.reimbursement.update"
type OperationStatus = "pending" | "approved" | "executed" | "rejected" | "expired" | "failed"

interface OperationRow {
  id: string
  user_id: string
  source_message_id: string | null
  operation_type: OperationType
  resource_id: string
  payload_json: string
  expected_state_json: string
  status: OperationStatus
  created_at: string
  expires_at: string
  approved_by: string | null
  approved_at: string | null
  executed_at: string | null
  result_json: string | null
  failure_reason: string | null
}

function parseOperationPayload(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function submissionOperationPermission(action: unknown): string | null {
  if (action === "ready_to_submit" || action === "cancel") return "submissions.edit"
  if (action === "start_review" || action === "request_changes" || action === "complete") return "submissions.review"
  return null
}

function taskTargetUrl(scope: string, taskId: string): string {
  const section = scope === "class_representative" ? "class-representative" : "class"
  return `/tasks/${section}/${taskId}`
}

async function getTaskNotificationRecipientIds(env: Env, taskId: string): Promise<string[]> {
  const result = await env.DB.prepare(
    "SELECT user_id FROM task_assignees WHERE task_id = ? " +
    "UNION SELECT ur.user_id FROM task_roles tr INNER JOIN user_roles ur ON ur.role_id = tr.role_id WHERE tr.task_id = ?",
  ).bind(taskId, taskId).all<{ user_id: string }>()
  return [...new Set(result.results.map(row => row.user_id))]
}

function jsonError(error: string, status: number): Response {
  return Response.json({ error }, { status })
}

const DEFAULT_AI_APPROVAL_SETTINGS: Record<string, boolean> = {
  tasks: false,
  calendar: false,
  scripts: false,
  minutes: false,
  ai_analysis: false,
  news: true,
  accounting: true,
  equipment: true,
  attendance: true,
  surveys: true,
  files: true,
  submissions: true,
  decisions: true,
  tool_rental: true,
  wishlist: true,
  milk_collection: true,
  members: true,
  account_admin: true,
}

async function isImportantOperation(env: Env, operation: OperationRow): Promise<boolean> {
  const categoryPrefixes: Array<[string, string]> = [
    ["task.", "tasks"],
    ["calendar.", "calendar"],
    ["script.", "scripts"],
    ["minutes.", "minutes"],
    ["ai.analysis.", "ai_analysis"],
    ["news.", "news"],
    ["accounting.", "accounting"],
    ["equipment.", "equipment"],
    ["attendance.", "attendance"],
    ["survey.", "surveys"],
    ["file.", "files"],
    ["submission.", "submissions"],
    ["decision.", "decisions"],
    ["tool_rental.", "tool_rental"],
    ["wishlist.", "wishlist"],
    ["milk_collection.", "milk_collection"],
    ["member.", "members"],
    ["account_admin.", "account_admin"],
  ]
  const category = categoryPrefixes.find(([prefix]) => operation.operation_type.startsWith(prefix))?.[1]
  if (!category) return true
  const row = await env.DB.prepare(
    "SELECT value FROM site_settings WHERE key = 'ai_approval_settings'",
  ).first<{ value: string }>()
  if (!row) return DEFAULT_AI_APPROVAL_SETTINGS[category] ?? true
  try {
    const settings = JSON.parse(row.value) as Record<string, unknown>
    return typeof settings[category] === "boolean"
      ? settings[category] as boolean
      : DEFAULT_AI_APPROVAL_SETTINGS[category] ?? true
  } catch {
    return true
  }
}

async function canAccessTask(env: Env, userId: string, taskId: string): Promise<boolean> {
  const result = await env.DB.prepare(`
    SELECT 1
    FROM tasks t
    LEFT JOIN task_assignees ta ON ta.task_id = t.id
    LEFT JOIN task_roles tr ON tr.task_id = t.id
    LEFT JOIN user_roles ur ON ur.role_id = tr.role_id AND ur.user_id = ?
    WHERE t.id = ?
      AND (t.created_by = ? OR ta.user_id = ? OR ur.user_id IS NOT NULL)
    LIMIT 1
  `).bind(userId, taskId, userId, userId).first<{ 1: number }>()
  return Boolean(result)
}

async function addEvent(
  env: Env,
  operationId: string,
  actorId: string | null,
  eventType: "proposed" | "approved" | "executed" | "rejected" | "expired" | "failed",
  details: Record<string, unknown>,
) {
  await env.DB.prepare(
    "INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, ?, ?)",
  ).bind(crypto.randomUUID(), operationId, actorId, eventType, JSON.stringify(details)).run()
}

function isValidDeadline(value: unknown): value is string | null {
  if (value === null) return true
  if (typeof value !== "string" || value.length > 40) return false
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(value)) return false
  if (value.includes("T") && !/(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return false
  if (!Number.isFinite(Date.parse(value))) return false
  const datePart = value.slice(0, 10)
  const timestamp = Date.parse(datePart)
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== datePart) return false
  const year = Number(datePart.slice(0, 4))
  return year >= 2000 && year <= 2100
}

function normalizeDeadline(value: string | null): string | null {
  if (value === null) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return new Date(`${value}T23:59:00+09:00`).toISOString()
  }
  return value
}

function normalizeIds(value: unknown, max = 10): string[] | null {
  if (!Array.isArray(value) || value.length > max ||
      !value.every(item => typeof item === "string" && item.trim().length > 0)) return null
  return [...new Set(value.map(item => (item as string).trim()))].sort()
}

async function createOperation(request: Request, env: Env, userId: string): Promise<Response> {
  let body: {
    type?: unknown
    task_id?: unknown
    event_id?: unknown
    scope?: unknown
    priority?: unknown
    status?: unknown
    due_at?: unknown
    assignee_user_ids?: unknown
    assignee_role_ids?: unknown
    title?: unknown
    description?: unknown
    starts_at?: unknown
    ends_at?: unknown
    is_all_day?: unknown
    location?: unknown
    category_id?: unknown
    detail?: unknown
    author?: unknown
    is_important?: unknown
    minute_id?: unknown
    meeting_at?: unknown
    attendees?: unknown
    absentees?: unknown
    agenda?: unknown
    discussion?: unknown
    decisions?: unknown
    next_meeting_at?: unknown
     submission_id?: unknown
    news_id?: unknown
    script_id?: unknown
    entity_type?: unknown
    entity_id?: unknown
    parent_id?: unknown
    user_id?: unknown
    scene_id?: unknown
    block_id?: unknown
    purchased_at?: unknown
    store_name?: unknown
    items?: unknown
    payment_method?: unknown
    receipt_id?: unknown
    reimbursement_id?: unknown
    action?: unknown
    note?: unknown
    content?: unknown
    rationale?: unknown
    decided_at?: unknown
    decision_maker?: unknown
    meeting_name?: unknown
    decision_id?: unknown
    source_message_id?: unknown
    target_name?: unknown
    folder_id?: unknown
    survey_id?: unknown
    target_title?: unknown
    target_description?: unknown
    target_is_anonymous?: unknown
    target_starts_at?: unknown
    target_deadline_at?: unknown
  }
  try {
    body = await request.json()
  } catch {
    return jsonError("Invalid JSON", 400)
  }

  const operationType = body.type
  if (operationType !== "task.status.update" &&
      operationType !== "task.assignees.update" &&
      operationType !== "task.roles.update" &&
      operationType !== "task.deadline.update" &&
      operationType !== "task.priority.update" &&
      operationType !== "task.delete" &&
      operationType !== "task.create" &&
      operationType !== "calendar.event.create" &&
      operationType !== "calendar.event.update" &&
      operationType !== "calendar.event.delete" &&
      operationType !== "calendar.attendance.update" &&
      operationType !== "decision.create" &&
      operationType !== "decision.update" &&
      operationType !== "decision.delete" &&
      operationType !== "survey.create" &&
      operationType !== "survey.update" &&
      operationType !== "survey.delete" &&
      operationType !== "file.archive" &&
      operationType !== "file.restore" &&
      operationType !== "file.rename" &&
      operationType !== "file.move" &&
      operationType !== "minutes.create" &&
      operationType !== "minutes.update" &&
      operationType !== "minutes.delete" &&
      operationType !== "submission.status.update" &&
      operationType !== "news.create" &&
      operationType !== "news.update" &&
      operationType !== "news.delete" &&
      operationType !== "script.create" &&
      operationType !== "script.update" &&
      operationType !== "script.delete" &&
      operationType !== "script.block.update" &&
      operationType !== "script.structure.create" &&
      operationType !== "script.structure.update" &&
      operationType !== "script.structure.delete" &&
      operationType !== "accounting.receipt.create" &&
      operationType !== "accounting.reimbursement.update" &&
      operationType !== "accounting.receipt.update" &&
      operationType !== "accounting.receipt.delete") {
    return jsonError("Unsupported operation type", 400)
  }

  const requiredPermission = operationType === "calendar.event.create"
    ? "schedule.create"
    : operationType === "calendar.attendance.update" ? "schedule.attendance"
      : operationType === "calendar.event.update" ? "schedule.edit"
      : operationType === "calendar.event.delete" ? "schedule.delete"
      : operationType === "minutes.update" ? "minutes.edit"
      : operationType === "minutes.delete" ? "minutes.delete"
      : operationType === "decision.create" ? "decisions.create"
      : operationType === "decision.update" ? "decisions.edit"
      : operationType === "decision.delete" ? "decisions.delete"
      : operationType === "survey.create" ? "surveys.create"
      : operationType === "survey.update" ? "surveys.edit"
      : operationType === "survey.delete" ? "surveys.delete"
      : operationType === "file.archive" ? "files.archive"
      : operationType === "file.restore" ? "files.restore"
      : operationType === "file.rename" ? "files.move"
      : operationType === "file.move" ? "files.move"
      : operationType === "minutes.create" ? "minutes.create"
      : operationType === "submission.status.update" ? submissionOperationPermission(body.action) ?? "submissions.edit"
      : operationType === "news.update" ? "news.edit"
      : operationType === "news.delete" ? "news.delete"
       : operationType === "accounting.receipt.create" ? "accounting.create"
      : operationType === "accounting.reimbursement.update" ? "accounting.approve"
      : operationType === "accounting.receipt.update" || operationType === "accounting.receipt.delete" ? "accounting.edit"
      : operationType.startsWith("script.") ? "script.edit"
      : operationType === "news.create" ? "news.create"
      : operationType === "task.create" ? "tasks.create"
      : operationType === "task.delete" ? "tasks.delete"
        : operationType === "task.assignees.update" || operationType === "task.roles.update" ? "tasks.assign" : "tasks.edit"
  if (!(await hasPermission(env, userId, requiredPermission))) {
    return jsonError(`Forbidden: ${requiredPermission} permission required`, 403)
  }
  let sourceMessageId: string | null = null
  if (body.source_message_id !== undefined && body.source_message_id !== null) {
    if (typeof body.source_message_id !== "string" || !body.source_message_id.trim()) {
      return jsonError("Invalid source_message_id", 400)
    }
    sourceMessageId = body.source_message_id.trim()
    const sourceMessage = await env.DB.prepare(`
      SELECT m.id
      FROM ai_messages m
      INNER JOIN ai_conversations c ON c.id = m.conversation_id
      WHERE m.id = ? AND c.user_id = ? AND m.role = 'assistant'
      LIMIT 1
    `).bind(sourceMessageId, userId).first<{ id: string }>()
    if (!sourceMessage) return jsonError("Source message not found", 404)

    const existing = await env.DB.prepare(
      "SELECT id, status FROM ai_operations WHERE source_message_id = ? AND user_id = ?",
    ).bind(sourceMessageId, userId).first<{ id: string; status: OperationStatus }>()
    if (existing) {
      if (existing.status === "pending" || existing.status === "approved" || existing.status === "executed") {
        return Response.json({ operation: { id: existing.id, status: existing.status } })
      }
      return jsonError("This message already has a completed operation proposal; ask the assistant again", 409)
    }
  }

  if (operationType === "task.create") {
    if (typeof body.title !== "string" || !body.title.trim() || body.title.trim().length > 200) {
      return jsonError("title must contain 1 to 200 characters", 400)
    }
    if (body.description !== undefined && body.description !== null &&
        (typeof body.description !== "string" || body.description.length > 2000)) {
      return jsonError("description must be at most 2000 characters", 400)
    }
    if (body.scope !== "class" && body.scope !== "class_representative") {
      return jsonError("scope must be class or class_representative", 400)
    }
    const priority = body.priority === undefined ? "medium" : body.priority
    if (priority !== "low" && priority !== "medium" && priority !== "high" && priority !== "urgent") {
      return jsonError("Invalid task priority", 400)
    }
    if (body.due_at !== undefined && !isValidDeadline(body.due_at)) {
      return jsonError("due_at must be a valid ISO date/time or null", 400)
    }
    const payload = {
      title: body.title.trim(),
      description: typeof body.description === "string" && body.description.trim() ? body.description.trim() : null,
      scope: body.scope,
      status: "todo",
      priority,
      due_at: normalizeDeadline(body.due_at === undefined ? null : body.due_at as string | null),
    }
    const taskId = crypto.randomUUID()
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    const expected = { task_must_not_exist: true }
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(id, userId, sourceMessageId, operationType, taskId, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare(
        "INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)",
      ).bind(crypto.randomUUID(), id, userId, JSON.stringify({ ...payload, expires_at: expiresAt })),
    ])
    return Response.json({
      operation: {
        id,
        type: operationType,
        resource_id: taskId,
        task_id: taskId,
        source_message_id: sourceMessageId,
        payload,
        expected_state: expected,
        status: "pending",
        expires_at: expiresAt,
      },
    }, { status: 201 })
  }

  if (operationType === "news.create") {
    if (typeof body.title !== "string" || !body.title.trim() || body.title.trim().length > 100) {
      return jsonError("title must contain 1 to 100 characters", 400)
    }
    if (typeof body.detail !== "string" || !body.detail.trim() || body.detail.trim().length > 10000) {
      return jsonError("detail must contain 1 to 10000 characters", 400)
    }
    if (body.author !== undefined && body.author !== null &&
        (typeof body.author !== "string" || !body.author.trim() || body.author.trim().length > 100)) {
      return jsonError("author must contain 1 to 100 characters", 400)
    }
    if (body.is_important !== undefined && typeof body.is_important !== "boolean") {
      return jsonError("is_important must be a boolean", 400)
    }
    const proposer = await env.DB.prepare(
      "SELECT name, nickname FROM users WHERE id = ?",
    ).bind(userId).first<{ name: string; nickname: string | null }>()
    if (!proposer) return jsonError("Proposer not found", 404)
    const author = typeof body.author === "string" && body.author.trim()
      ? body.author.trim()
      : (proposer.nickname?.trim() || proposer.name.trim())
    if (!author || author.length > 100) return jsonError("A valid author name is required", 400)
    const payload = {
      title: body.title.trim(),
      detail: body.detail.trim(),
      author,
      is_important: body.is_important === true ? 1 : 0,
    }
    const newsId = crypto.randomUUID()
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    const expected = { news_must_not_exist: true }
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(id, userId, sourceMessageId, operationType, newsId, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare(
        "INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)",
      ).bind(crypto.randomUUID(), id, userId, JSON.stringify({ ...payload, expires_at: expiresAt })),
    ])
    return Response.json({
      operation: {
        id,
        type: operationType,
        resource_id: newsId,
        source_message_id: sourceMessageId,
        payload,
        expected_state: expected,
        status: "pending",
        expires_at: expiresAt,
      },
    }, { status: 201 })
  }

  if (operationType === "calendar.event.create") {
    if (typeof body.title !== "string" || !body.title.trim() || body.title.trim().length > 200) {
      return jsonError("title must contain 1 to 200 characters", 400)
    }
    if (typeof body.starts_at !== "string" || !Number.isFinite(Date.parse(body.starts_at)) || body.starts_at.length > 40) {
      return jsonError("starts_at must be a valid date", 400)
    }
    if (body.ends_at !== undefined && body.ends_at !== null &&
        (typeof body.ends_at !== "string" || !Number.isFinite(Date.parse(body.ends_at)) || body.ends_at.length > 40)) {
      return jsonError("ends_at must be a valid date or null", 400)
    }
    if (typeof body.ends_at === "string" && Date.parse(body.ends_at) < Date.parse(body.starts_at)) {
      return jsonError("ends_at must not precede starts_at", 400)
    }
    if (body.is_all_day !== undefined && typeof body.is_all_day !== "boolean") {
      return jsonError("is_all_day must be a boolean", 400)
    }
    if (body.description !== undefined && body.description !== null &&
        (typeof body.description !== "string" || body.description.length > 2000)) {
      return jsonError("description must be at most 2000 characters", 400)
    }
    if (body.location !== undefined && body.location !== null &&
        (typeof body.location !== "string" || body.location.length > 200)) {
      return jsonError("location must be at most 200 characters", 400)
    }
    if (body.category_id !== undefined && body.category_id !== null &&
        (typeof body.category_id !== "string" || body.category_id.length > 100)) {
      return jsonError("category_id must be a string or null", 400)
    }
    const categoryValue = typeof body.category_id === "string" ? body.category_id.trim() : ""
    const categoryId = categoryValue || null
    if (categoryId) {
      const category = await env.DB.prepare(
        "SELECT id FROM calendar_categories WHERE id = ? AND is_active = 1",
      ).bind(categoryId).first<{ id: string }>()
      if (!category) return jsonError("Calendar category not found or inactive", 400)
    }

    const eventId = crypto.randomUUID()
    const payload = {
      title: body.title.trim(),
      description: typeof body.description === "string" && body.description.trim() ? body.description.trim() : null,
      starts_at: body.starts_at,
      ends_at: typeof body.ends_at === "string" && body.ends_at ? body.ends_at : null,
      is_all_day: body.is_all_day === true,
      location: typeof body.location === "string" && body.location.trim() ? body.location.trim() : null,
      category_id: categoryId,
    }
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    const eventDetails = { ...payload, expires_at: expiresAt }
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(id, userId, sourceMessageId, operationType, eventId, JSON.stringify(payload), JSON.stringify({ event_id_must_not_exist: true }), expiresAt),
      env.DB.prepare(
        "INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)",
      ).bind(crypto.randomUUID(), id, userId, JSON.stringify(eventDetails)),
    ])
    return Response.json({
      operation: {
        id,
        type: operationType,
        resource_id: eventId,
        source_message_id: sourceMessageId,
        payload,
        expected_state: { event_id_must_not_exist: true },
        status: "pending",
        expires_at: expiresAt,
      },
    }, { status: 201 })
  }

  if (operationType === "calendar.attendance.update") {
    if (typeof body.event_id !== "string" || !body.event_id.trim()) return jsonError("event_id is required", 400)
    if (body.status !== "attending" && body.status !== "not_attending" && body.status !== "undecided") return jsonError("Invalid attendance status", 400)
    const eventId = body.event_id.trim()
    const event = await env.DB.prepare("SELECT id, title FROM calendar_events WHERE id = ?").bind(eventId).first<{ id: string; title: string }>()
    if (!event) return jsonError("Calendar event not found", 404)
    const previous = await env.DB.prepare("SELECT status FROM calendar_event_attendance WHERE event_id = ? AND user_id = ?")
      .bind(eventId, userId).first<{ status: string }>()
    if (previous?.status === body.status) return jsonError("Attendance already has the requested status", 409)
    const payload = { status: body.status }
    const expected = { status: previous?.status ?? null, event_title: event.title }
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id, userId, sourceMessageId, operationType, eventId, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)")
        .bind(crypto.randomUUID(), id, userId, JSON.stringify({ event_title: event.title, from_status: expected.status, to_status: payload.status, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: eventId, source_message_id: sourceMessageId, payload, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "calendar.event.update") {
    if (typeof body.event_id !== "string" || !body.event_id.trim()) return jsonError("event_id is required", 400)
    const eventId = body.event_id.trim()
    const event = await env.DB.prepare("SELECT id, title, description, starts_at, ends_at, is_all_day, location, updated_at FROM calendar_events WHERE id = ?")
      .bind(eventId).first<{ id: string; title: string; description: string | null; starts_at: string; ends_at: string | null; is_all_day: number; location: string | null; updated_at: string }>()
    if (!event) return jsonError("Calendar event not found", 404)
    const title = body.title === undefined ? event.title : typeof body.title === "string" ? body.title.trim() : ""
    const startsAt = body.starts_at === undefined ? event.starts_at : body.starts_at
    const endsAt = body.ends_at === undefined ? event.ends_at : body.ends_at
    const isAllDay = body.is_all_day === undefined ? event.is_all_day === 1 : body.is_all_day
    const description = body.description === undefined ? event.description : body.description
    const location = body.location === undefined ? event.location : body.location
    if (!title || title.length > 200) return jsonError("title must contain 1 to 200 characters", 400)
    if (typeof startsAt !== "string" || !Number.isFinite(Date.parse(startsAt)) || startsAt.length > 40) return jsonError("starts_at must be a valid date", 400)
    if (!(endsAt === null || (typeof endsAt === "string" && Number.isFinite(Date.parse(endsAt)) && endsAt.length <= 40))) return jsonError("ends_at must be a valid date or null", 400)
    if (typeof endsAt === "string" && Date.parse(endsAt) < Date.parse(startsAt)) return jsonError("ends_at must not precede starts_at", 400)
    if (typeof isAllDay !== "boolean") return jsonError("is_all_day must be a boolean", 400)
    if (!(description === null || (typeof description === "string" && description.length <= 2000))) return jsonError("description must be at most 2000 characters", 400)
    if (!(location === null || (typeof location === "string" && location.length <= 200))) return jsonError("location must be at most 200 characters", 400)
    const payload = { title, description, starts_at: startsAt, ends_at: endsAt, is_all_day: isAllDay, location }
    const expected = { title: event.title, description: event.description, starts_at: event.starts_at, ends_at: event.ends_at, is_all_day: event.is_all_day, location: event.location, updated_at: event.updated_at }
    const currentPayload = { title: event.title, description: event.description, starts_at: event.starts_at, ends_at: event.ends_at, is_all_day: event.is_all_day === 1, location: event.location }
    if (JSON.stringify(payload) === JSON.stringify(currentPayload)) return jsonError("Calendar event already has the requested values", 409)
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id, userId, sourceMessageId, operationType, eventId, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)")
        .bind(crypto.randomUUID(), id, userId, JSON.stringify({ event_title: event.title, before: expected, after: payload, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: eventId, source_message_id: sourceMessageId, payload, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "calendar.event.delete") {
    if (typeof body.event_id !== "string" || !body.event_id.trim()) return jsonError("event_id is required", 400)
    const eventId = body.event_id.trim()
    const event = await env.DB.prepare("SELECT id, title, description, starts_at, ends_at, is_all_day, location, updated_at FROM calendar_events WHERE id = ?")
      .bind(eventId).first<{ id: string; title: string; description: string | null; starts_at: string; ends_at: string | null; is_all_day: number; location: string | null; updated_at: string }>()
    if (!event) return jsonError("Calendar event not found", 404)
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    const expected = { title: event.title, description: event.description, starts_at: event.starts_at, ends_at: event.ends_at, is_all_day: event.is_all_day, location: event.location, updated_at: event.updated_at }
    const eventDetails = { event_title: event.title, action: "delete", expected_state: expected, expires_at: expiresAt }
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id, userId, sourceMessageId, operationType, eventId, JSON.stringify({}), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)")
        .bind(crypto.randomUUID(), id, userId, JSON.stringify(eventDetails)),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: eventId, source_message_id: sourceMessageId, payload: {}, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "accounting.receipt.update") {
    if (typeof body.receipt_id !== "string" || !body.receipt_id.trim() || typeof body.purchased_at !== "string" || !/^\\d{4}-\\d{2}-\\d{2}$/.test(body.purchased_at) || !Number.isFinite(Date.parse(body.purchased_at)) || new Date(Date.parse(body.purchased_at)).toISOString().slice(0, 10) !== body.purchased_at || typeof body.store_name !== "string" || !body.store_name.trim() || body.store_name.trim().length > 200 || !(body.description === null || typeof body.description === "string") || (typeof body.description === "string" && body.description.length > 2000) || !Array.isArray(body.items) || body.items.length < 1 || body.items.length > 50) return jsonError("Invalid receipt update fields", 400)
    const receiptId = body.receipt_id.trim()
    const current = await env.DB.prepare("SELECT id, purchased_at, store_name, total_amount, payment_method, paid_by_user_id, description, updated_at FROM receipts WHERE id = ?").bind(receiptId).first<{ id: string; purchased_at: string; store_name: string; total_amount: number; payment_method: string; paid_by_user_id: string | null; description: string | null; updated_at: string }>()
    if (!current) return jsonError("Receipt not found", 404)
    if (current.payment_method !== "budget" || current.paid_by_user_id !== null) return jsonError("Only budget-paid receipts can be updated by AI", 409)
    const rawItems: Array<{ budget_item_id: string | null; name: string; unit_price: number; quantity: number; discount_rate: number; tax_rate: number; price_type: "tax_included" | "tax_excluded" | "unknown"; amount: number }> = []
    for (const raw of body.items) {
      if (!raw || typeof raw !== "object") return jsonError("Invalid receipt item", 400)
      const item = raw as Record<string, unknown>
      const name = typeof item.name === "string" ? item.name.trim() : ""
      const unitPrice = Number(item.unit_price)
      const quantity = Number(item.quantity)
      const discountRate = item.discount_rate === undefined ? 0 : Number(item.discount_rate)
      const taxRate = item.tax_rate === undefined ? 0 : Number(item.tax_rate)
      const priceType = item.price_type === "tax_included" || item.price_type === "tax_excluded" ? item.price_type : "unknown"
      const budgetItemId = item.budget_item_id === null || item.budget_item_id === undefined || item.budget_item_id === "" ? null : typeof item.budget_item_id === "string" ? item.budget_item_id.trim() : null
      if (!name || name.length > 200 || !Number.isInteger(unitPrice) || unitPrice < 0 || !Number.isInteger(quantity) || quantity < 1 || !Number.isInteger(discountRate) || discountRate < 0 || discountRate > 100 || !Number.isInteger(taxRate) || taxRate < 0 || taxRate > 100 || (item.budget_item_id !== undefined && item.budget_item_id !== null && item.budget_item_id !== "" && !budgetItemId)) return jsonError("Invalid receipt item fields", 400)
      const discounted = unitPrice * quantity * (1 - discountRate / 100)
      rawItems.push({ budget_item_id: budgetItemId, name, unit_price: unitPrice, quantity, discount_rate: discountRate, tax_rate: taxRate, price_type: priceType, amount: Math.round(priceType === "tax_excluded" ? discounted * (1 + taxRate / 100) : discounted) })
    }
    const budget = await env.DB.prepare("SELECT id FROM budgets ORDER BY updated_at DESC, id DESC LIMIT 1").first<{ id: string }>()
    const budgetId = budget?.id ?? null
    for (const item of rawItems) if (item.budget_item_id) {
      if (!budgetId) return jsonError("Current budget is not configured", 409)
      const exists = await env.DB.prepare("SELECT id FROM budget_items WHERE id = ? AND budget_id = ?").bind(item.budget_item_id, budgetId).first<{ id: string }>()
      if (!exists) return jsonError("Budget item is not in the current budget", 400)
    }
    const currentItems = await env.DB.prepare("SELECT id, budget_item_id, name, unit_price, quantity, discount_rate, tax_rate, price_type, amount FROM receipt_items WHERE receipt_id = ? ORDER BY created_at ASC, id ASC").bind(receiptId).all<{ id: string; budget_item_id: string | null; name: string; unit_price: number; quantity: number; discount_rate: number; tax_rate: number; price_type: string; amount: number }>()
    const expected = { purchased_at: current.purchased_at, store_name: current.store_name, total_amount: current.total_amount, payment_method: current.payment_method, paid_by_user_id: current.paid_by_user_id, description: current.description, updated_at: current.updated_at, items: currentItems.results }
    const payload = { purchased_at: body.purchased_at, store_name: body.store_name.trim(), description: typeof body.description === "string" ? body.description.trim() || null : null, items: rawItems, current_budget_id: budgetId }
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, userId, sourceMessageId, operationType, receiptId, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)").bind(crypto.randomUUID(), id, userId, JSON.stringify({ receipt_id: receiptId, store_name: current.store_name, updated_store_name: payload.store_name, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: receiptId, payload, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "accounting.reimbursement.update") {
    if (typeof body.reimbursement_id !== "string" || !body.reimbursement_id.trim() || (body.status !== "paid" && body.status !== "cancelled") || (body.note !== undefined && body.note !== null && (typeof body.note !== "string" || body.note.length > 2000))) return jsonError("Invalid reimbursement fields", 400)
    const reimbursementId = body.reimbursement_id.trim()
    const current = await env.DB.prepare("SELECT rr.id, rr.user_id, rr.status, rr.amount, rr.note, rr.updated_at, r.store_name, r.purchased_at FROM receipt_reimbursements rr INNER JOIN receipts r ON r.id = rr.receipt_id WHERE rr.id = ?").bind(reimbursementId).first<{ id: string; user_id: string; status: string; amount: number; note: string | null; updated_at: string; store_name: string; purchased_at: string }>()
    if (!current) return jsonError("Reimbursement not found", 404)
    if (current.status !== "pending") return jsonError("Only pending reimbursements can be updated", 409)
    const payload = { status: body.status, note: typeof body.note === "string" ? body.note.trim() || null : null }
    const expected = { status: current.status, note: current.note, updated_at: current.updated_at, user_id: current.user_id, amount: current.amount, store_name: current.store_name }
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, userId, sourceMessageId, operationType, reimbursementId, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)").bind(crypto.randomUUID(), id, userId, JSON.stringify({ store_name: current.store_name, purchased_at: current.purchased_at, amount: current.amount, from_status: current.status, to_status: payload.status, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: reimbursementId, payload, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "accounting.receipt.delete") {
    if (typeof body.receipt_id !== "string" || !body.receipt_id.trim()) return jsonError("receipt_id is required", 400)
    const receiptId = body.receipt_id.trim()
    const current = await env.DB.prepare("SELECT id, purchased_at, store_name, total_amount, payment_method, paid_by_user_id, description, updated_at FROM receipts WHERE id = ?").bind(receiptId).first<{ id: string; purchased_at: string; store_name: string; total_amount: number; payment_method: string; paid_by_user_id: string | null; description: string | null; updated_at: string }>()
    if (!current) return jsonError("Receipt not found", 404)
    if (current.payment_method !== "budget" || current.paid_by_user_id !== null) return jsonError("Only budget-paid receipts can be deleted by AI", 409)
    const reimbursement = await env.DB.prepare("SELECT id FROM receipt_reimbursements WHERE receipt_id = ? LIMIT 1").bind(receiptId).first<{ id: string }>()
    if (reimbursement) return jsonError("Receipts linked to reimbursement records cannot be deleted by AI", 409)
    const currentItems = await env.DB.prepare("SELECT id, budget_item_id, name, unit_price, quantity, discount_rate, tax_rate, price_type, amount FROM receipt_items WHERE receipt_id = ? ORDER BY created_at ASC, id ASC").bind(receiptId).all<{ id: string; budget_item_id: string | null; name: string; unit_price: number; quantity: number; discount_rate: number; tax_rate: number; price_type: string; amount: number }>()
    const expected = { purchased_at: current.purchased_at, store_name: current.store_name, total_amount: current.total_amount, payment_method: current.payment_method, paid_by_user_id: current.paid_by_user_id, description: current.description, updated_at: current.updated_at, items: currentItems.results }
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, userId, sourceMessageId, operationType, receiptId, JSON.stringify({}), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)").bind(crypto.randomUUID(), id, userId, JSON.stringify({ receipt_id: receiptId, store_name: current.store_name, purchased_at: current.purchased_at, total_amount: current.total_amount, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: receiptId, payload: {}, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "accounting.receipt.create") {
    const purchasedAt = typeof body.purchased_at === "string" ? body.purchased_at.trim() : ""
    const storeName = typeof body.store_name === "string" ? body.store_name.trim() : ""
    const description = body.description === undefined || body.description === null ? null : typeof body.description === "string" ? body.description.trim() : undefined
    const paymentMethod = body.payment_method === undefined ? "budget" : body.payment_method
    if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(purchasedAt) || !Number.isFinite(Date.parse(purchasedAt)) || new Date(Date.parse(purchasedAt)).toISOString().slice(0, 10) !== purchasedAt || !storeName || storeName.length > 200 || description === undefined || (typeof description === "string" && description.length > 2000) || !Array.isArray(body.items) || body.items.length < 1 || body.items.length > 50 || (paymentMethod !== "budget" && paymentMethod !== "advance")) return jsonError("Invalid receipt fields", 400)
    const items: Array<{ budget_item_id: string | null; name: string; unit_price: number; quantity: number; discount_rate: number; tax_rate: number; price_type: "tax_included" | "tax_excluded" | "unknown"; amount: number }> = []
    for (const raw of body.items) {
      if (!raw || typeof raw !== "object") return jsonError("Invalid receipt item", 400)
      const item = raw as Record<string, unknown>
      const name = typeof item.name === "string" ? item.name.trim() : ""
      const unitPrice = Number(item.unit_price)
      const quantity = Number(item.quantity)
      const discountRate = item.discount_rate === undefined ? 0 : Number(item.discount_rate)
      const taxRate = item.tax_rate === undefined ? 0 : Number(item.tax_rate)
      const priceType = item.price_type === "tax_included" || item.price_type === "tax_excluded" ? item.price_type : "unknown"
      const budgetItemId = item.budget_item_id === null || item.budget_item_id === undefined || item.budget_item_id === "" ? null : typeof item.budget_item_id === "string" ? item.budget_item_id.trim() : null
      if (!name || name.length > 200 || !Number.isInteger(unitPrice) || unitPrice < 0 || !Number.isInteger(quantity) || quantity < 1 || !Number.isInteger(discountRate) || discountRate < 0 || discountRate > 100 || !Number.isInteger(taxRate) || taxRate < 0 || taxRate > 100 || (item.budget_item_id !== undefined && item.budget_item_id !== null && item.budget_item_id !== "" && !budgetItemId)) return jsonError("Invalid receipt item fields", 400)
      const discounted = unitPrice * quantity * (1 - discountRate / 100)
      const amount = Math.round(priceType === "tax_excluded" ? discounted * (1 + taxRate / 100) : discounted)
      items.push({ budget_item_id: budgetItemId, name, unit_price: unitPrice, quantity, discount_rate: discountRate, tax_rate: taxRate, price_type: priceType, amount })
    }
    const budget = await env.DB.prepare("SELECT id FROM budgets ORDER BY updated_at DESC, id DESC LIMIT 1").first<{ id: string }>()
    const budgetId = budget?.id ?? null
    for (const item of items) if (item.budget_item_id) {
      if (!budgetId) return jsonError("Current budget is not configured", 409)
      const exists = await env.DB.prepare("SELECT id FROM budget_items WHERE id = ? AND budget_id = ?").bind(item.budget_item_id, budgetId).first<{ id: string }>()
      if (!exists) return jsonError("Budget item is not in the current budget", 400)
    }
    const receiptId = crypto.randomUUID()
    const reimbursementId = paymentMethod === "advance" ? crypto.randomUUID() : null
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    const payload = { purchased_at: purchasedAt, store_name: storeName, description, payment_method: paymentMethod, paid_by_user_id: paymentMethod === "advance" ? userId : null, reimbursement_id: reimbursementId, items }
    const expected = { current_budget_id: budgetId }
    const totalAmount = items.reduce((sum, item) => sum + item.amount, 0)
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, userId, sourceMessageId, operationType, receiptId, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)").bind(crypto.randomUUID(), id, userId, JSON.stringify({ store_name: storeName, purchased_at: purchasedAt, total_amount: totalAmount, payment_method: paymentMethod, reimbursement_id: reimbursementId, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: receiptId, payload, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "script.block.update") {
    if (typeof body.script_id !== "string" || !body.script_id.trim() || typeof body.scene_id !== "string" || !body.scene_id.trim() || typeof body.block_id !== "string" || !body.block_id.trim() || typeof body.content !== "string" || !body.content.trim() || body.content.length > 20000) return jsonError("Invalid script block fields", 400)
    const current = await env.DB.prepare("SELECT b.id, b.scene_id, b.type, b.character_id, b.content, b.updated_at, s.id AS script_id FROM script_blocks b INNER JOIN script_scenes sc ON sc.id = b.scene_id INNER JOIN script_acts a ON a.id = sc.act_id INNER JOIN scripts s ON s.id = a.script_id WHERE s.id = ? AND sc.id = ? AND b.id = ?").bind(body.script_id.trim(), body.scene_id.trim(), body.block_id.trim()).first<{ id: string; scene_id: string; type: string; character_id: string | null; content: string; updated_at: string; script_id: string }>()
    if (!current) return jsonError("Script block not found", 404)
    if (current.content === body.content.trim()) return jsonError("Script block already has the requested content", 409)
    const payload = { content: body.content.trim() }
    const expected = { script_id: current.script_id, scene_id: current.scene_id, type: current.type, character_id: current.character_id, content: current.content, updated_at: current.updated_at }
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, userId, sourceMessageId, operationType, current.id, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)").bind(crypto.randomUUID(), id, userId, JSON.stringify({ script_id: current.script_id, scene_id: current.scene_id, block_id: current.id, before: current.content, after: payload.content, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: current.id, payload, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "script.create") {
    if (typeof body.title !== "string" || !body.title.trim() || body.title.trim().length > 200 ||
        (body.description !== undefined && body.description !== null && (typeof body.description !== "string" || body.description.length > 2000))) return jsonError("Invalid script fields", 400)
    const scriptId = crypto.randomUUID()
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    const payload = { title: body.title.trim(), description: typeof body.description === "string" && body.description.trim() ? body.description.trim() : null }
    const expected = { script_must_not_exist: true }
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, userId, sourceMessageId, operationType, scriptId, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)").bind(crypto.randomUUID(), id, userId, JSON.stringify({ action: operationType, ...payload, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: scriptId, payload, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "script.structure.create") {
    if (typeof body.script_id !== "string" || !body.script_id.trim() || !["act", "scene", "character", "cast"].includes(String(body.entity_type)) || typeof body.title !== "string" || !body.title.trim() || body.title.trim().length > 200 || (body.description !== undefined && body.description !== null && (typeof body.description !== "string" || body.description.length > 2000))) return jsonError("Invalid script structure fields", 400)
    const scriptId = body.script_id.trim()
    const entityType = body.entity_type as "act" | "scene" | "character" | "cast"
    const parentId = body.parent_id === undefined || body.parent_id === null || body.parent_id === "" ? null : typeof body.parent_id === "string" ? body.parent_id.trim() : undefined
    if (parentId === undefined || ((entityType === "scene" || entityType === "cast") ? !parentId : parentId !== null)) return jsonError("Invalid script structure parent", 400)
    const script = await env.DB.prepare("SELECT id, updated_at FROM scripts WHERE id = ?").bind(scriptId).first<{ id: string; updated_at: string }>()
    if (!script) return jsonError("Script not found", 404)
    let parentUpdatedAt: string | null = null
    let sortOrder = 0
    if (entityType === "scene") {
      const parent = await env.DB.prepare("SELECT id, updated_at FROM script_acts WHERE id = ? AND script_id = ?").bind(parentId, scriptId).first<{ id: string; updated_at: string }>()
      if (!parent) return jsonError("Parent act not found", 404)
      parentUpdatedAt = parent.updated_at
      const order = await env.DB.prepare("SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM script_scenes WHERE act_id = ?").bind(parentId).first<{ next_order: number }>()
      sortOrder = Number(order?.next_order ?? 0)
    } else if (entityType === "cast") {
      const parent = await env.DB.prepare("SELECT id, updated_at FROM script_characters WHERE id = ? AND script_id = ?").bind(parentId, scriptId).first<{ id: string; updated_at: string }>()
      if (!parent) return jsonError("Parent character not found", 404)
      parentUpdatedAt = parent.updated_at
      const userId = typeof body.user_id === "string" ? body.user_id.trim() : ""
      if (!userId) return jsonError("Cast user_id is required", 400)
      const user = await env.DB.prepare("SELECT id, name FROM users WHERE id = ?").bind(userId).first<{ id: string; name: string }>()
      if (!user) return jsonError("Cast user not found", 404)
      if (body.title.trim() !== user.name) return jsonError("Cast user name does not match", 400)
      const existing = await env.DB.prepare("SELECT id FROM script_casts WHERE character_id = ? AND user_id = ?").bind(parentId, userId).first<{ id: string }>()
      if (existing) return jsonError("Cast already assigned", 409)
      const order = await env.DB.prepare("SELECT COALESCE(MAX(cast_order), -1) + 1 AS next_order FROM script_casts WHERE character_id = ?").bind(parentId).first<{ next_order: number }>()
      sortOrder = Number(order?.next_order ?? 0)
    } else if (entityType === "act") {
      const order = await env.DB.prepare("SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM script_acts WHERE script_id = ?").bind(scriptId).first<{ next_order: number }>()
      sortOrder = Number(order?.next_order ?? 0)
    } else {
      const order = await env.DB.prepare("SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM script_characters WHERE script_id = ?").bind(scriptId).first<{ next_order: number }>()
      sortOrder = Number(order?.next_order ?? 0)
    }
    const resourceId = crypto.randomUUID()
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    const payload = { entity_type: entityType, script_id: scriptId, parent_id: parentId, title: body.title.trim(), user_id: entityType === "cast" ? String(body.user_id).trim() : null, description: typeof body.description === "string" && body.description.trim() ? body.description.trim() : null, sort_order: sortOrder }
    const expected = { entity_must_not_exist: true, parent_updated_at: parentUpdatedAt, script_updated_at: script.updated_at }
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, userId, sourceMessageId, operationType, resourceId, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)").bind(crypto.randomUUID(), id, userId, JSON.stringify({ action: operationType, ...payload, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: resourceId, payload, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "script.structure.update" || operationType === "script.structure.delete") {
    if (typeof body.script_id !== "string" || !body.script_id.trim() || !["act", "scene", "character", "cast"].includes(String(body.entity_type)) || typeof body.entity_id !== "string" || !body.entity_id.trim()) return jsonError("Invalid script structure target", 400)
    const scriptId = body.script_id.trim()
    const entityType = body.entity_type as "act" | "scene" | "character" | "cast"
    const entityId = body.entity_id.trim()
    const current = entityType === "act"
      ? await env.DB.prepare("SELECT id, script_id, NULL AS parent_id, title AS name, description, sort_order, updated_at, NULL AS user_id FROM script_acts WHERE id = ? AND script_id = ?").bind(entityId, scriptId).first<{ id: string; script_id: string; parent_id: string | null; name: string; description: string | null; sort_order: number; updated_at: string; user_id: string | null }>()
      : entityType === "scene"
        ? await env.DB.prepare("SELECT sc.id, a.script_id, sc.act_id AS parent_id, sc.title AS name, sc.description, sc.sort_order, sc.updated_at, NULL AS user_id FROM script_scenes sc INNER JOIN script_acts a ON a.id = sc.act_id WHERE sc.id = ? AND a.script_id = ?").bind(entityId, scriptId).first<{ id: string; script_id: string; parent_id: string | null; name: string; description: string | null; sort_order: number; updated_at: string; user_id: string | null }>()
        : entityType === "character"
          ? await env.DB.prepare("SELECT id, script_id, NULL AS parent_id, name, description, sort_order, updated_at, NULL AS user_id FROM script_characters WHERE id = ? AND script_id = ?").bind(entityId, scriptId).first<{ id: string; script_id: string; parent_id: string | null; name: string; description: string | null; sort_order: number; updated_at: string; user_id: string | null }>()
          : await env.DB.prepare("SELECT sc.id, c.script_id, sc.character_id AS parent_id, u.name, NULL AS description, sc.cast_order AS sort_order, sc.created_at AS updated_at, sc.user_id FROM script_casts sc INNER JOIN script_characters c ON c.id = sc.character_id INNER JOIN users u ON u.id = sc.user_id WHERE sc.id = ? AND c.script_id = ?").bind(entityId, scriptId).first<{ id: string; script_id: string; parent_id: string | null; name: string; description: string | null; sort_order: number; updated_at: string; user_id: string | null }>()
    if (!current) return jsonError("Script structure item not found", 404)
    let payload: Record<string, unknown> = {}
    if (operationType === "script.structure.update") {
      if (entityType === "cast") {
        const userId = typeof body.user_id === "string" ? body.user_id.trim() : ""
        if (!userId) return jsonError("Cast user_id is required", 400)
        const user = await env.DB.prepare("SELECT id, name FROM users WHERE id = ?").bind(userId).first<{ id: string; name: string }>()
        if (!user) return jsonError("Cast user not found", 404)
        if (typeof body.title !== "string" || body.title.trim() !== user.name) return jsonError("Cast user name does not match", 400)
        const duplicate = await env.DB.prepare("SELECT id FROM script_casts WHERE character_id = ? AND user_id = ? AND id <> ?").bind(current.parent_id, userId, entityId).first<{ id: string }>()
        if (duplicate) return jsonError("Cast already assigned", 409)
        if (current.user_id === userId) return jsonError("Cast is already assigned to this user", 409)
        payload = { user_id: userId, title: body.title.trim() }
      } else {
        const title = body.title === undefined ? current.name : typeof body.title === "string" ? body.title.trim() : ""
        const description = body.description === undefined ? current.description : body.description === null ? null : typeof body.description === "string" ? body.description.trim() || null : undefined
        if (!title || title.length > 200 || description === undefined || (typeof description === "string" && description.length > 2000) || (title === current.name && description === current.description)) return jsonError("Invalid script structure update", 400)
        payload = { title, description }
      }
    }
    const parentScript = await env.DB.prepare("SELECT updated_at FROM scripts WHERE id = ?").bind(scriptId).first<{ updated_at: string }>()
    if (!parentScript) return jsonError("Script not found", 404)
    const expected = { entity_type: entityType, script_id: current.script_id, parent_id: current.parent_id, name: current.name, user_id: current.user_id, description: current.description, sort_order: current.sort_order, updated_at: current.updated_at, script_updated_at: parentScript.updated_at }
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, userId, sourceMessageId, operationType, entityId, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)").bind(crypto.randomUUID(), id, userId, JSON.stringify({ action: operationType, entity_type: entityType, name: current.name, parent_id: current.parent_id, target: payload, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: entityId, payload, expected_state: { ...expected, entity_type: entityType }, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "script.update" || operationType === "script.delete") {
    if (typeof body.script_id !== "string" || !body.script_id.trim()) return jsonError("script_id is required", 400)
    const scriptId = body.script_id.trim()
    const current = await env.DB.prepare("SELECT id, title, description, updated_at FROM scripts WHERE id = ?").bind(scriptId).first<{ id: string; title: string; description: string | null; updated_at: string }>()
    if (!current) return jsonError("Script not found", 404)
    let payload: Record<string, unknown> = {}
    if (operationType === "script.update") {
      const title = body.title === undefined ? current.title : typeof body.title === "string" ? body.title.trim() : ""
      const description = body.description === undefined ? current.description : body.description === null ? null : typeof body.description === "string" ? body.description.trim() || null : undefined
      if (!title || title.length > 200 || description === undefined || (typeof description === "string" && description.length > 2000)) return jsonError("Invalid script fields", 400)
      payload = { title, description }
      if (title === current.title && description === current.description) return jsonError("Script already has the requested values", 409)
    }
    const expected = { title: current.title, description: current.description, updated_at: current.updated_at }
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, userId, sourceMessageId, operationType, scriptId, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)").bind(crypto.randomUUID(), id, userId, JSON.stringify({ script_title: current.title, action: operationType, before: expected, after: payload, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: scriptId, payload, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "news.update" || operationType === "news.delete") {
    if (typeof body.news_id !== "string" || !body.news_id.trim()) return jsonError("news_id is required", 400)
    const newsId = body.news_id.trim()
    const current = await env.DB.prepare("SELECT id, title, detail, author, is_important, updated_at FROM news WHERE id = ?")
      .bind(newsId).first<{ id: string; title: string; detail: string; author: string; is_important: number; updated_at: string }>()
    if (!current) return jsonError("News not found", 404)
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    let payload: Record<string, unknown> = {}
    const expected = { title: current.title, detail: current.detail, author: current.author, is_important: current.is_important, updated_at: current.updated_at }
    if (operationType === "news.update") {
      const title = body.title === undefined ? current.title : typeof body.title === "string" ? body.title.trim() : ""
      const detail = body.detail === undefined ? current.detail : typeof body.detail === "string" ? body.detail.trim() : ""
      const author = body.author === undefined ? current.author : typeof body.author === "string" ? body.author.trim() : ""
      const isImportant = body.is_important === undefined ? current.is_important : body.is_important === true || body.is_important === 1 || body.is_important === "1" ? 1 : body.is_important === false || body.is_important === 0 || body.is_important === "0" ? 0 : -1
      if (!title || title.length > 100 || !detail || detail.length > 10000 || !author || author.length > 100 || (isImportant !== 0 && isImportant !== 1)) return jsonError("Invalid news fields", 400)
      payload = { title, detail, author, is_important: isImportant }
      if (JSON.stringify(payload) === JSON.stringify({ title: current.title, detail: current.detail, author: current.author, is_important: current.is_important })) return jsonError("News already has the requested values", 409)
    }
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id, userId, sourceMessageId, operationType, newsId, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)")
        .bind(crypto.randomUUID(), id, userId, JSON.stringify({ news_title: current.title, action: operationType, before: expected, after: payload, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: newsId, source_message_id: sourceMessageId, payload, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "submission.status.update") {
    if (typeof body.submission_id !== "string" || !body.submission_id.trim()) return jsonError("submission_id is required", 400)
    const action = body.action
    const permission = submissionOperationPermission(action)
    if (!permission) return jsonError("Unsupported submission action", 400)
    if (!(await hasPermission(env, userId, permission))) return jsonError("Forbidden: " + permission + " permission required", 403)
    const note = typeof body.note === "string" ? body.note.trim() : ""
    if (action === "request_changes" && !note) return jsonError("A note is required when requesting changes", 400)
    if (note.length > 2000) return jsonError("Submission note is too long", 400)
    const submissionId = body.submission_id.trim()
    const submission = await env.DB.prepare("SELECT id, title, status, version, assigned_role_id, created_by FROM submissions WHERE id = ?")
      .bind(submissionId).first<{ id: string; title: string; status: string; version: number; assigned_role_id: string | null; created_by: string }>()
    if (!submission) return jsonError("Submission not found", 404)
    const allowedTransitions: Record<string, string[]> = {
      ready_to_submit: ["preparing"],
      start_review: ["submitted", "resubmitted"],
      request_changes: ["under_review"],
      complete: ["submitted", "resubmitted", "under_review"],
      cancel: ["preparing", "ready_to_submit", "submitted", "under_review", "changes_requested", "resubmitted"],
    }
    if (!allowedTransitions[action as string]?.includes(submission.status)) return jsonError("Submission status no longer allows this action", 409)
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    const payload = { action, note }
    const expected = { status: submission.status, version: submission.version, title: submission.title, assigned_role_id: submission.assigned_role_id, created_by: submission.created_by }
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id, userId, sourceMessageId, operationType, submissionId, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)")
        .bind(crypto.randomUUID(), id, userId, JSON.stringify({ submission_title: submission.title, from_status: submission.status, action, note, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: submissionId, source_message_id: sourceMessageId, payload, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "minutes.update" || operationType === "minutes.delete") {
    if (typeof body.minute_id !== "string" || !body.minute_id.trim()) return jsonError("minute_id is required", 400)
    const minuteId = body.minute_id.trim()
    const current = await env.DB.prepare("SELECT id, title, meeting_at, location, attendees, absentees, agenda, discussion, decisions, next_meeting_at, updated_at FROM minutes WHERE id = ?")
      .bind(minuteId).first<{ id: string; title: string; meeting_at: string; location: string | null; attendees: string; absentees: string; agenda: string; discussion: string; decisions: string; next_meeting_at: string | null; updated_at: string }>()
    if (!current) return jsonError("Minutes not found", 404)
    const expected = { title: current.title, meeting_at: current.meeting_at, location: current.location, attendees: current.attendees, absentees: current.absentees, agenda: current.agenda, discussion: current.discussion, decisions: current.decisions, next_meeting_at: current.next_meeting_at, updated_at: current.updated_at }
    let payload: Record<string, unknown> = {}
    if (operationType === "minutes.update") {
      const title = body.title === undefined ? current.title : typeof body.title === "string" ? body.title.trim() : ""
      const meetingAt = body.meeting_at === undefined ? current.meeting_at : body.meeting_at
      const location = body.location === undefined ? current.location : body.location
      const attendees = body.attendees === undefined ? current.attendees : body.attendees
      const absentees = body.absentees === undefined ? current.absentees : body.absentees
      const agenda = body.agenda === undefined ? current.agenda : body.agenda
      const discussion = body.discussion === undefined ? current.discussion : body.discussion
      const decisions = body.decisions === undefined ? current.decisions : body.decisions
      const nextMeetingAt = body.next_meeting_at === undefined ? current.next_meeting_at : body.next_meeting_at
      if (!title || title.length > 200 || typeof meetingAt !== "string" || !Number.isFinite(Date.parse(meetingAt)) ||
          !(location === null || (typeof location === "string" && location.length <= 200)) ||
          typeof attendees !== "string" || attendees.length > 10000 || typeof absentees !== "string" || absentees.length > 10000 ||
          typeof agenda !== "string" || agenda.length > 20000 || typeof discussion !== "string" || discussion.length > 50000 ||
          typeof decisions !== "string" || decisions.length > 20000 ||
          !(nextMeetingAt === null || (typeof nextMeetingAt === "string" && Number.isFinite(Date.parse(nextMeetingAt))))) return jsonError("Invalid minutes fields", 400)
      payload = { title, meeting_at: meetingAt, location, attendees, absentees, agenda, discussion, decisions, next_meeting_at: nextMeetingAt }
      const currentPayload = { title: current.title, meeting_at: current.meeting_at, location: current.location, attendees: current.attendees, absentees: current.absentees, agenda: current.agenda, discussion: current.discussion, decisions: current.decisions, next_meeting_at: current.next_meeting_at }
      if (JSON.stringify(payload) === JSON.stringify(currentPayload)) return jsonError("Minutes already have the requested values", 409)
    }
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id, userId, sourceMessageId, operationType, minuteId, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)")
        .bind(crypto.randomUUID(), id, userId, JSON.stringify({ minute_title: current.title, action: operationType, before: expected, after: payload, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: minuteId, source_message_id: sourceMessageId, payload, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "decision.create") {
    const title = typeof body.title === "string" ? body.title.trim() : ""
    const content = typeof body.content === "string" ? body.content.trim() : ""
    const decidedAt = body.decided_at
    const rationale = body.rationale === undefined || body.rationale === null ? null : body.rationale
    const decisionMaker = body.decision_maker === undefined || body.decision_maker === null ? null : body.decision_maker
    const meetingName = body.meeting_name === undefined || body.meeting_name === null ? null : body.meeting_name
    if (!title || title.length > 200 || !content || content.length > 20000 || typeof decidedAt !== "string" || !Number.isFinite(Date.parse(decidedAt)) ||
        !(rationale === null || (typeof rationale === "string" && rationale.length <= 20000)) ||
        !(decisionMaker === null || (typeof decisionMaker === "string" && decisionMaker.length <= 100)) ||
        !(meetingName === null || (typeof meetingName === "string" && meetingName.length <= 200))) return jsonError("Invalid decision fields", 400)
    const decisionId = crypto.randomUUID()
    const payload = { title, content, rationale, decided_at: decidedAt, decision_maker: decisionMaker, meeting_name: meetingName }
    const expected = { decision_must_not_exist: true }
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id, userId, sourceMessageId, operationType, decisionId, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)")
        .bind(crypto.randomUUID(), id, userId, JSON.stringify({ ...payload, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: decisionId, source_message_id: sourceMessageId, payload, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "decision.update" || operationType === "decision.delete") {
    if (typeof body.decision_id !== "string" || !body.decision_id.trim()) return jsonError("decision_id is required", 400)
    if (!(await hasPermission(env, userId, "decisions.view"))) return jsonError("decisions.view permission required", 403)
    const decisionId = body.decision_id.trim()
    const current = await env.DB.prepare("SELECT id, title, content, rationale, decided_at, decision_maker, meeting_name, minute_id, survey_id, created_by, created_at, updated_at FROM decisions WHERE id = ?").bind(decisionId).first<{ id: string; title: string; content: string; rationale: string | null; decided_at: string; decision_maker: string | null; meeting_name: string | null; minute_id: string | null; survey_id: string | null; created_by: string; created_at: string; updated_at: string }>()
    if (!current) return jsonError("Decision not found", 404)
    let payload: Record<string, unknown> = {}
    const currentTaskLinks = await env.DB.prepare("SELECT task_id FROM decision_tasks WHERE decision_id = ? ORDER BY task_id").bind(decisionId).all<{ task_id: string }>()
    const currentFileLinks = await env.DB.prepare("SELECT file_id FROM decision_files WHERE decision_id = ? ORDER BY file_id").bind(decisionId).all<{ file_id: string }>()
    const existingTaskIds = currentTaskLinks.results.map(item => item.task_id)
    const existingFileIds = currentFileLinks.results.map(item => item.file_id)
    if (operationType === "decision.update") {
      const title = body.title === undefined ? current.title : typeof body.title === "string" ? body.title.trim() : ""
      const content = body.content === undefined ? current.content : typeof body.content === "string" ? body.content.trim() : ""
      const rationale = body.rationale === undefined ? current.rationale : body.rationale === null ? null : typeof body.rationale === "string" ? body.rationale.trim() || null : undefined
      const decidedAt = body.decided_at === undefined ? current.decided_at : typeof body.decided_at === "string" ? body.decided_at : ""
      const decisionMaker = body.decision_maker === undefined ? current.decision_maker : body.decision_maker === null ? null : typeof body.decision_maker === "string" ? body.decision_maker.trim() || null : undefined
      const meetingName = body.meeting_name === undefined ? current.meeting_name : body.meeting_name === null ? null : typeof body.meeting_name === "string" ? body.meeting_name.trim() || null : undefined
      const minuteId = body.minute_id === undefined ? current.minute_id : body.minute_id === null ? null : typeof body.minute_id === "string" ? body.minute_id : undefined
      const surveyId = body.survey_id === undefined ? current.survey_id : body.survey_id === null ? null : typeof body.survey_id === "string" ? body.survey_id : undefined
      if (!title || title.length > 200 || !content || content.length > 20000 || rationale === undefined || (typeof rationale === "string" && rationale.length > 20000) || !decidedAt || !Number.isFinite(Date.parse(decidedAt)) || decisionMaker === undefined || (typeof decisionMaker === "string" && decisionMaker.length > 100) || meetingName === undefined || (typeof meetingName === "string" && meetingName.length > 200) || minuteId === undefined || surveyId === undefined) return jsonError("Invalid decision update fields", 400)
      const taskIds = body.task_ids === undefined ? null : Array.isArray(body.task_ids) && body.task_ids.every(id => typeof id === "string" && id.trim()) && new Set(body.task_ids).size === body.task_ids.length ? body.task_ids as string[] : undefined
      const fileIds = body.file_ids === undefined ? null : Array.isArray(body.file_ids) && body.file_ids.every(id => typeof id === "string" && id.trim()) && new Set(body.file_ids).size === body.file_ids.length ? body.file_ids as string[] : undefined
      if (taskIds === undefined || fileIds === undefined) return jsonError("Invalid decision association ids", 400)
      if (taskIds !== null && JSON.stringify([...taskIds].sort()) !== JSON.stringify(existingTaskIds) && !(await hasPermission(env, userId, "tasks.view"))) return jsonError("tasks.view permission required", 403)
      if (fileIds !== null && JSON.stringify([...fileIds].sort()) !== JSON.stringify(existingFileIds) && !(await hasPermission(env, userId, "files.view"))) return jsonError("files.view permission required", 403)
      if (minuteId !== current.minute_id && minuteId !== null && !(await hasPermission(env, userId, "minutes.view"))) return jsonError("minutes.view permission required", 403)
      if (surveyId !== current.survey_id && surveyId !== null && !(await hasPermission(env, userId, "surveys.view"))) return jsonError("surveys.view permission required", 403)
      if (taskIds?.length && JSON.stringify([...taskIds].sort()) !== JSON.stringify(existingTaskIds)) {
        const rows = await env.DB.prepare("SELECT id FROM tasks WHERE id IN (" + taskIds.map(() => "?").join(",") + ")").bind(...taskIds).all<{ id: string }>()
        if (rows.results.length !== taskIds.length) return jsonError("One or more tasks are unavailable", 400)
      }
      if (fileIds?.length && JSON.stringify([...fileIds].sort()) !== JSON.stringify(existingFileIds)) {
        const rows = await env.DB.prepare("SELECT id FROM files WHERE id IN (" + fileIds.map(() => "?").join(",") + ") AND archived_at IS NULL AND (access_scope = 'all' OR uploaded_by = ? OR EXISTS (SELECT 1 FROM file_user_access fua WHERE fua.file_id = files.id AND fua.user_id = ?))").bind(...fileIds, userId, userId).all<{ id: string }>()
        if (rows.results.length !== fileIds.length) return jsonError("One or more files are unavailable", 400)
      }
      if (minuteId !== null && minuteId !== current.minute_id) {
        const row = await env.DB.prepare("SELECT id FROM minutes WHERE id = ?").bind(minuteId).first()
        if (!row) return jsonError("Minute is unavailable", 400)
      }
      if (surveyId !== null && surveyId !== current.survey_id) {
        const row = await env.DB.prepare("SELECT id FROM surveys WHERE id = ?").bind(surveyId).first()
        if (!row) return jsonError("Survey is unavailable", 400)
      }
      const currentTaskLinks = await env.DB.prepare("SELECT task_id FROM decision_tasks WHERE decision_id = ? ORDER BY task_id").bind(decisionId).all<{ task_id: string }>()
      const currentFileLinks = await env.DB.prepare("SELECT file_id FROM decision_files WHERE decision_id = ? ORDER BY file_id").bind(decisionId).all<{ file_id: string }>()
      const targetTaskIds = taskIds === null ? existingTaskIds : [...taskIds].sort()
      const targetFileIds = fileIds === null ? existingFileIds : [...fileIds].sort()
      const associationsChanged = JSON.stringify(targetTaskIds) !== JSON.stringify(currentTaskLinks.results.map(item => item.task_id)) || JSON.stringify(targetFileIds) !== JSON.stringify(currentFileLinks.results.map(item => item.file_id)) || minuteId !== current.minute_id || surveyId !== current.survey_id
      if (!associationsChanged && title === current.title && content === current.content && rationale === current.rationale && decidedAt === current.decided_at && decisionMaker === current.decision_maker && meetingName === current.meeting_name) return jsonError("No decision changes supplied", 400)
      payload = { title, content, rationale, decided_at: decidedAt, decision_maker: decisionMaker, meeting_name: meetingName, task_ids: targetTaskIds, file_ids: targetFileIds, minute_id: minuteId, survey_id: surveyId }
    }
    const expected = { ...current, task_ids: existingTaskIds, file_ids: existingFileIds }
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, userId, sourceMessageId, operationType, decisionId, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)").bind(crypto.randomUUID(), id, userId, JSON.stringify({ decision_id: decisionId, title: current.title, target: payload, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: decisionId, payload, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "file.move") {
    if (!(await hasPermission(env, userId, "files.move")) || !(await hasPermission(env, userId, "files.view"))) return jsonError("files.move and files.view permissions required", 403)
    if (typeof body.file_id !== "string" || !body.file_id.trim() || typeof body.folder_id !== "string" || !body.folder_id.trim()) return jsonError("file_id and folder_id are required", 400)
    const file = await env.DB.prepare("SELECT f.id, f.original_name, f.object_key, f.category, f.uploaded_by, f.created_at, f.archived_at, f.size, f.access_scope, f.folder_id, (SELECT COUNT(*) FROM receipt_files rf WHERE rf.file_id = f.id) AS receipt_links, (SELECT COUNT(*) FROM task_files tf WHERE tf.file_id = f.id) AS task_links, (SELECT COUNT(*) FROM decision_files df WHERE df.file_id = f.id) AS decision_links, (SELECT COUNT(*) FROM submission_record_files sf WHERE sf.file_id = f.id) AS submission_links FROM files f WHERE f.id = ? AND (f.access_scope = 'all' OR f.uploaded_by = ? OR EXISTS (SELECT 1 FROM file_user_access fua WHERE fua.file_id = f.id AND fua.user_id = ?))").bind(body.file_id, userId, userId).first<{ id: string; original_name: string; object_key: string; category: string; uploaded_by: string; created_at: string; archived_at: string | null; size: number; access_scope: string; folder_id: string | null; receipt_links: number; task_links: number; decision_links: number; submission_links: number }>()
    if (!file) return jsonError("File not found or not accessible", 404)
    if (file.archived_at || file.receipt_links || file.task_links || file.decision_links || file.submission_links) return jsonError("Only active files without linked records can be moved by AI", 409)
    const folder = await env.DB.prepare("SELECT id, name FROM file_folders WHERE id = ? LIMIT 1").bind(body.folder_id).first<{ id: string; name: string }>()
    if (!folder) return jsonError("Destination folder not found", 404)
    if (file.folder_id === folder.id) return jsonError("File is already in that folder", 409)
    const expected = { original_name: file.original_name, object_key: file.object_key, category: file.category, uploaded_by: file.uploaded_by, created_at: file.created_at, archived_at: file.archived_at, size: file.size, access_scope: file.access_scope, folder_id: file.folder_id, receipt_links: 0, task_links: 0, decision_links: 0, submission_links: 0 }
    const payload = { folder_id: folder.id, folder_name: folder.name }
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, userId, sourceMessageId, operationType, file.id, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)").bind(crypto.randomUUID(), id, userId, JSON.stringify({ file_id: file.id, file_name: file.original_name, folder_id: folder.id, folder_name: folder.name, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: file.id, payload, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "file.rename") {
    if (!(await hasPermission(env, userId, "files.move")) || !(await hasPermission(env, userId, "files.view"))) return jsonError("files.move and files.view permissions required", 403)
    if (typeof body.file_id !== "string" || !body.file_id.trim() || typeof body.target_name !== "string") return jsonError("file_id and target_name are required", 400)
    const targetName = body.target_name.trim()
    if (!targetName || targetName.length > 255 || targetName === "." || targetName === ".." || /[\u0000-\u001f\u007f/\\]/.test(targetName)) return jsonError("Invalid target file name", 400)
    const file = await env.DB.prepare("SELECT f.id, f.original_name, f.object_key, f.category, f.uploaded_by, f.created_at, f.archived_at, f.size, f.access_scope, f.folder_id, f.ai_search_item_id, (SELECT COUNT(*) FROM receipt_files rf WHERE rf.file_id = f.id) AS receipt_links, (SELECT COUNT(*) FROM task_files tf WHERE tf.file_id = f.id) AS task_links, (SELECT COUNT(*) FROM decision_files df WHERE df.file_id = f.id) AS decision_links, (SELECT COUNT(*) FROM submission_record_files sf WHERE sf.file_id = f.id) AS submission_links FROM files f WHERE f.id = ? AND (f.access_scope = 'all' OR f.uploaded_by = ? OR EXISTS (SELECT 1 FROM file_user_access fua WHERE fua.file_id = f.id AND fua.user_id = ?))").bind(body.file_id, userId, userId).first<{ id: string; original_name: string; object_key: string; category: string; uploaded_by: string; created_at: string; archived_at: string | null; size: number; access_scope: string; folder_id: string | null; ai_search_item_id: string | null; receipt_links: number; task_links: number; decision_links: number; submission_links: number }>()
    if (!file) return jsonError("File not found or not accessible", 404)
    if (file.archived_at || file.receipt_links || file.task_links || file.decision_links || file.submission_links) return jsonError("Only active files without linked records can be renamed by AI", 409)
    const currentExtension = file.original_name.match(/\.([a-zA-Z0-9]{1,10})$/)?.[1]?.toLowerCase() ?? ""
    const targetExtension = targetName.match(/\.([a-zA-Z0-9]{1,10})$/)?.[1]?.toLowerCase() ?? ""
    if (currentExtension !== targetExtension) return jsonError("File extension cannot be changed", 400)
    if (targetName === file.original_name) return jsonError("The file already has that name", 409)
    const expected = { original_name: file.original_name, object_key: file.object_key, category: file.category, uploaded_by: file.uploaded_by, created_at: file.created_at, archived_at: file.archived_at, size: file.size, access_scope: file.access_scope, folder_id: file.folder_id, ai_search_item_id: file.ai_search_item_id, receipt_links: 0, task_links: 0, decision_links: 0, submission_links: 0 }
    const payload = { target_name: targetName }
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, userId, sourceMessageId, operationType, file.id, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)").bind(crypto.randomUUID(), id, userId, JSON.stringify({ file_id: file.id, current_name: file.original_name, target_name: targetName, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: file.id, payload, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "file.archive" || operationType === "file.restore") {
    const action = operationType === "file.archive" ? "archive" : "restore"
    const permission = action === "archive" ? "files.archive" : "files.restore"
    if (!(await hasPermission(env, userId, permission)) || !(await hasPermission(env, userId, "files.view"))) return jsonError(permission + " and files.view permissions required", 403)
    if (typeof body.file_id !== "string" || !body.file_id.trim()) return jsonError("file_id is required", 400)
    const file = await env.DB.prepare("SELECT f.id, f.original_name, f.object_key, f.category, f.uploaded_by, f.created_at, f.archived_at, f.size, f.access_scope, (SELECT COUNT(*) FROM receipt_files rf WHERE rf.file_id = f.id) AS receipt_links, (SELECT COUNT(*) FROM task_files tf WHERE tf.file_id = f.id) AS task_links, (SELECT COUNT(*) FROM decision_files df WHERE df.file_id = f.id) AS decision_links, (SELECT COUNT(*) FROM submission_record_files sf WHERE sf.file_id = f.id) AS submission_links FROM files f WHERE f.id = ? AND (f.access_scope = 'all' OR f.uploaded_by = ? OR EXISTS (SELECT 1 FROM file_user_access fua WHERE fua.file_id = f.id AND fua.user_id = ?))").bind(body.file_id, userId, userId).first<{ id: string; original_name: string; object_key: string; category: string; uploaded_by: string; created_at: string; archived_at: string | null; size: number; access_scope: string; receipt_links: number; task_links: number; decision_links: number; submission_links: number }>()
    if (!file) return jsonError("File not found or not accessible", 404)
    if ((action === "archive" && file.archived_at) || (action === "restore" && !file.archived_at)) return jsonError("File state has already changed", 409)
    if (file.receipt_links || file.task_links || file.decision_links || file.submission_links) return jsonError("AI archive and restore are limited to files without linked records", 409)
    const expected = { original_name: file.original_name, object_key: file.object_key, category: file.category, uploaded_by: file.uploaded_by, created_at: file.created_at, archived_at: file.archived_at, size: file.size, access_scope: file.access_scope, receipt_links: file.receipt_links, task_links: file.task_links, decision_links: file.decision_links, submission_links: file.submission_links }
    const payload = { action }
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, userId, sourceMessageId, operationType, file.id, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)").bind(crypto.randomUUID(), id, userId, JSON.stringify({ file_id: file.id, file_name: file.original_name, action, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: file.id, payload, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "survey.update") {
    if (!(await hasPermission(env, userId, "surveys.edit")) || !(await hasPermission(env, userId, "surveys.view"))) return jsonError("surveys.edit and surveys.view permissions required", 403)
    if (typeof body.survey_id !== "string" || !body.survey_id.trim()) return jsonError("survey_id is required", 400)
    const survey = await env.DB.prepare("SELECT id, title, description, response_type, is_anonymous, status, starts_at, deadline_at, updated_at, (SELECT COUNT(*) FROM survey_responses sr WHERE sr.survey_id = surveys.id) AS response_count, (SELECT COUNT(*) FROM survey_participation sp WHERE sp.survey_id = surveys.id) AS participation_count, (SELECT COUNT(*) FROM decisions d WHERE d.survey_id = surveys.id) AS decision_link_count FROM surveys WHERE id = ?").bind(body.survey_id).first<{ id: string; title: string; description: string | null; response_type: string; is_anonymous: number; status: string; starts_at: string | null; deadline_at: string | null; updated_at: string; response_count: number; participation_count: number; decision_link_count: number }>()
    if (!survey) return jsonError("Survey not found", 404)
    if (survey.status === "closed") return jsonError("Closed surveys cannot be updated by AI", 409)
    const targetTitle = typeof body.target_title === "string" ? body.target_title.trim() : ""
    const targetDescription = body.target_description === null ? null : typeof body.target_description === "string" ? body.target_description.trim() || null : undefined
    const targetAnonymous = body.target_is_anonymous
    const targetStartsAt = body.target_starts_at
    const targetDeadlineAt = body.target_deadline_at
    if (!targetTitle || targetTitle.length > 200 || targetDescription === undefined || (targetDescription !== null && targetDescription.length > 2000) || typeof targetAnonymous !== "boolean" || !isValidDeadline(targetStartsAt) || !isValidDeadline(targetDeadlineAt) || (targetStartsAt && targetDeadlineAt && Date.parse(targetStartsAt) > Date.parse(targetDeadlineAt))) return jsonError("Invalid survey update payload", 400)
    if (targetTitle === survey.title && targetDescription === survey.description && Number(targetAnonymous) === survey.is_anonymous && targetStartsAt === survey.starts_at && targetDeadlineAt === survey.deadline_at) return jsonError("No survey changes were supplied", 409)
    const expected = { title: survey.title, description: survey.description, response_type: survey.response_type, is_anonymous: survey.is_anonymous, status: survey.status, starts_at: survey.starts_at, deadline_at: survey.deadline_at, updated_at: survey.updated_at, response_count: survey.response_count, participation_count: survey.participation_count, decision_link_count: survey.decision_link_count }
    const payload = { target_title: targetTitle, target_description: targetDescription, target_is_anonymous: targetAnonymous, target_starts_at: targetStartsAt, target_deadline_at: targetDeadlineAt }
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, userId, sourceMessageId, operationType, survey.id, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)").bind(crypto.randomUUID(), id, userId, JSON.stringify({ survey_id: survey.id, previous_title: survey.title, target_title: targetTitle, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: survey.id, payload, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "survey.delete") {
    if (!(await hasPermission(env, userId, "surveys.delete"))) return jsonError("surveys.delete permission required", 403)
    if (typeof body.survey_id !== "string" || !body.survey_id.trim()) return jsonError("survey_id is required", 400)
    const survey = await env.DB.prepare("SELECT id, title, status, updated_at, (SELECT COUNT(*) FROM survey_responses sr WHERE sr.survey_id = surveys.id) AS response_count, (SELECT COUNT(*) FROM survey_participation sp WHERE sp.survey_id = surveys.id) AS participation_count, (SELECT COUNT(*) FROM decisions d WHERE d.survey_id = surveys.id) AS decision_link_count FROM surveys WHERE id = ?").bind(body.survey_id).first<{ id: string; title: string; status: string; updated_at: string; response_count: number; participation_count: number; decision_link_count: number }>()
    if (!survey) return jsonError("Survey not found", 404)
    if (survey.status !== "draft" || survey.response_count !== 0 || survey.participation_count !== 0 || survey.decision_link_count !== 0) return jsonError("Only unused, unlinked draft surveys can be deleted by AI", 409)
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    const expected = { title: survey.title, status: survey.status, updated_at: survey.updated_at, response_count: survey.response_count, participation_count: survey.participation_count, decision_link_count: survey.decision_link_count }
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, userId, sourceMessageId, operationType, survey.id, "{}", JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)").bind(crypto.randomUUID(), id, userId, JSON.stringify({ survey_id: survey.id, title: survey.title, status: survey.status, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: survey.id, payload: {}, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "survey.create") {
    if (!(await hasPermission(env, userId, "surveys.create"))) return jsonError("surveys.create permission required", 403)
    const title = typeof body.title === "string" ? body.title.trim() : ""
    const description = body.description === null || body.description === undefined ? null : typeof body.description === "string" ? body.description.trim() || null : undefined
    const responseType = body.response_type
    const anonymous = body.is_anonymous
    const startsAt = body.starts_at === null || body.starts_at === undefined ? null : typeof body.starts_at === "string" ? body.starts_at : undefined
    const deadlineAt = body.deadline_at === null || body.deadline_at === undefined ? null : typeof body.deadline_at === "string" ? body.deadline_at : undefined
    const options = body.options
    if (!title || title.length > 200 || description === undefined || (typeof description === "string" && description.length > 2000) || !["single_choice", "multiple_choice", "free_text"].includes(String(responseType)) || typeof anonymous !== "boolean" || startsAt === undefined || deadlineAt === undefined || (startsAt !== null && !Number.isFinite(Date.parse(startsAt))) || (deadlineAt !== null && !Number.isFinite(Date.parse(deadlineAt))) || (startsAt && deadlineAt && Date.parse(startsAt) > Date.parse(deadlineAt)) || !Array.isArray(options) || !options.every(option => typeof option === "string" && option.trim() && option.trim().length <= 200) || new Set(options).size !== options.length || (responseType === "free_text" ? options.length !== 0 : options.length < 2)) return jsonError("Invalid survey creation fields", 400)
    const surveyId = crypto.randomUUID()
    const payload = { title, description, response_type: responseType, is_anonymous: anonymous, starts_at: startsAt, deadline_at: deadlineAt, options }
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, userId, sourceMessageId, operationType, surveyId, JSON.stringify(payload), "{}", expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)").bind(crypto.randomUUID(), id, userId, JSON.stringify({ survey_id: surveyId, title, status: "draft", expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: surveyId, payload, expected_state: {}, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (operationType === "minutes.create") {
    const title = typeof body.title === "string" ? body.title.trim() : ""
    const meetingAt = body.meeting_at
    const location = body.location === undefined || body.location === null ? null : body.location
    const attendees = body.attendees === undefined ? "" : body.attendees
    const absentees = body.absentees === undefined ? "" : body.absentees
    const agenda = body.agenda === undefined ? "" : body.agenda
    const discussion = body.discussion === undefined ? "" : body.discussion
    const decisions = body.decisions === undefined ? "" : body.decisions
    const nextMeetingAt = body.next_meeting_at === undefined || body.next_meeting_at === null ? null : body.next_meeting_at
    if (!title || title.length > 200 || typeof meetingAt !== "string" || !Number.isFinite(Date.parse(meetingAt))) return jsonError("title and a valid meeting_at are required", 400)
    if (!(location === null || (typeof location === "string" && location.length <= 200)) ||
        typeof attendees !== "string" || attendees.length > 10000 || typeof absentees !== "string" || absentees.length > 10000 ||
        typeof agenda !== "string" || agenda.length > 20000 || typeof discussion !== "string" || discussion.length > 50000 ||
        typeof decisions !== "string" || decisions.length > 20000 ||
        !(nextMeetingAt === null || (typeof nextMeetingAt === "string" && Number.isFinite(Date.parse(nextMeetingAt))))) {
      return jsonError("Invalid minutes fields", 400)
    }
    const minuteId = crypto.randomUUID()
    const payload = { title, meeting_at: meetingAt, location, attendees, absentees, agenda, discussion, decisions, next_meeting_at: nextMeetingAt }
    const expected = { minute_must_not_exist: true }
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
    await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id, userId, sourceMessageId, operationType, minuteId, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)")
        .bind(crypto.randomUUID(), id, userId, JSON.stringify({ ...payload, expires_at: expiresAt })),
    ])
    return Response.json({ operation: { id, type: operationType, resource_id: minuteId, source_message_id: sourceMessageId, payload, expected_state: expected, status: "pending", expires_at: expiresAt } }, { status: 201 })
  }

  if (typeof body.task_id !== "string" || !body.task_id.trim()) return jsonError("task_id is required", 400)
  const taskId = body.task_id.trim()
  if (!(await canAccessTask(env, userId, taskId))) return jsonError("Task not found or not accessible", 404)
  const task = await env.DB.prepare(
    "SELECT id, title, status, priority, due_at, updated_at FROM tasks WHERE id = ?",
  ).bind(taskId).first<{ id: string; title: string; status: TaskStatus; priority: TaskPriority; due_at: string | null; updated_at: string }>()
  if (!task) return jsonError("Task not found", 404)

  let payload: Record<string, unknown>
  let expected: Record<string, unknown>
  let eventDetails: Record<string, unknown>

  if (operationType === "task.roles.update") {
    const targetRoleIds = normalizeIds(body.assignee_role_ids)
    if (!targetRoleIds || targetRoleIds.length > 10) return jsonError("assignee_role_ids must contain up to 10 role IDs", 400)
    const currentRoleRows = await env.DB.prepare("SELECT r.id, r.name FROM task_roles tr INNER JOIN roles r ON r.id = tr.role_id WHERE tr.task_id = ? ORDER BY r.name")
      .bind(taskId).all<{ id: string; name: string }>()
    const currentRoleIds = currentRoleRows.results.map(row => row.id).sort()
    const currentRoleNames = currentRoleRows.results.map(row => row.name)
    if (JSON.stringify(currentRoleIds) === JSON.stringify(targetRoleIds)) return jsonError("Task already has the requested roles", 409)
    let targetRoleNames: string[] = []
    if (targetRoleIds.length) {
      const placeholders = targetRoleIds.map(() => "?").join(", ")
      const roles = await env.DB.prepare(`SELECT id, name FROM roles WHERE id IN (${placeholders})`).bind(...targetRoleIds).all<{ id: string; name: string }>()
      if (roles.results.length !== targetRoleIds.length) return jsonError("One or more roles not found", 404)
      targetRoleNames = targetRoleIds.map(id => roles.results.find(role => role.id === id)?.name ?? id)
    }
    payload = { assignee_role_ids: targetRoleIds, assignee_role_names: targetRoleNames }
    expected = { assignee_role_ids: currentRoleIds, assignee_role_names: currentRoleNames }
    eventDetails = { task_title: task.title, from_assignee_role_ids: currentRoleIds, from_assignee_role_names: currentRoleNames, to_assignee_role_ids: targetRoleIds, to_assignee_role_names: targetRoleNames }
  } else if (operationType === "task.delete") {
    payload = {}
    expected = { title: task.title, status: task.status, priority: task.priority, due_at: task.due_at, updated_at: task.updated_at }
    eventDetails = { task_title: task.title, action: "delete", expected_status: task.status, expected_priority: task.priority, expected_due_at: task.due_at, expected_updated_at: task.updated_at }
  } else if (operationType === "task.priority.update") {
    if (body.priority !== "low" && body.priority !== "medium" &&
        body.priority !== "high" && body.priority !== "urgent") {
      return jsonError("Invalid task priority", 400)
    }
    if (task.priority === body.priority) return jsonError("Task already has the requested priority", 409)
    payload = { priority: body.priority }
    expected = { priority: task.priority }
    eventDetails = { task_title: task.title, from_priority: task.priority, to_priority: body.priority }
  } else if (operationType === "task.status.update") {
    if (typeof body.status !== "string" || !VALID_TASK_STATUSES.includes(body.status as TaskStatus)) {
      return jsonError("Invalid task status", 400)
    }
    if (task.status === body.status) return jsonError("Task already has the requested status", 409)
    payload = { status: body.status }
    expected = { status: task.status }
    eventDetails = { task_title: task.title, from_status: task.status, to_status: body.status }
  } else if (operationType === "task.deadline.update") {
    if (!isValidDeadline(body.due_at)) return jsonError("due_at must be a valid ISO date/time or null", 400)
    const targetDeadline = normalizeDeadline(body.due_at)
    if (task.due_at === targetDeadline) return jsonError("Task already has the requested deadline", 409)
    payload = { due_at: targetDeadline }
    expected = { due_at: task.due_at }
    eventDetails = { task_title: task.title, from_due_at: task.due_at, to_due_at: targetDeadline }
  } else {
    const targetUserIds = normalizeIds(body.assignee_user_ids)
    if (!targetUserIds || targetUserIds.length === 0) {
      return jsonError("assignee_user_ids must contain 1 to 10 user IDs", 400)
    }
    const currentAssignments = await env.DB.prepare(
      "SELECT user_id FROM task_assignees WHERE task_id = ? ORDER BY user_id",
    ).bind(taskId).all<{ user_id: string }>()
    const currentUserIds = currentAssignments.results.map(row => row.user_id).sort()
    if (JSON.stringify(currentUserIds) === JSON.stringify(targetUserIds)) {
      return jsonError("Task already has the requested assignees", 409)
    }
    const placeholders = targetUserIds.map(() => "?").join(", ")
    const users = await env.DB.prepare(
      `SELECT id FROM users WHERE id IN (${placeholders})`,
    ).bind(...targetUserIds).all<{ id: string }>()
    if (users.results.length !== targetUserIds.length) return jsonError("One or more assignees not found", 404)
    payload = { assignee_user_ids: targetUserIds }
    expected = { assignee_user_ids: currentUserIds }
    eventDetails = {
      task_title: task.title,
      from_assignee_user_ids: currentUserIds,
      to_assignee_user_ids: targetUserIds,
    }
  }

  const id = crypto.randomUUID()
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(id, userId, sourceMessageId, operationType, taskId, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
    env.DB.prepare(
      "INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)",
    ).bind(crypto.randomUUID(), id, userId, JSON.stringify({ ...eventDetails, expires_at: expiresAt })),
  ])

  return Response.json({
    operation: {
      id,
      type: operationType,
      task_id: taskId,
      source_message_id: sourceMessageId,
      task_title: task.title,
      payload,
      expected_state: expected,
      ...(operationType === "task.status.update" ? {
        from_status: expected.status,
        to_status: payload.status,
      } : {}),
      status: "pending",
      expires_at: expiresAt,
    },
  }, { status: 201 })
}

async function approveOperation(env: Env, userId: string, operation: OperationRow): Promise<Response> {
  const important = await isImportantOperation(env, operation)
  if (important && operation.user_id === userId) {
    return jsonError("This operation requires approval by another operator", 403)
  }
  if (!important && operation.user_id !== userId) return jsonError("Operation not found", 404)
  if (operation.status === "approved" && operation.approved_by !== userId) {
    return jsonError("Only the approving operator can retry this operation", 403)
  }
  const requiredPermission = operation.operation_type === "calendar.event.create"
    ? "schedule.create"
    : operation.operation_type === "calendar.attendance.update"
      ? "schedule.attendance"
      : operation.operation_type === "calendar.event.update"
        ? "schedule.edit"
      : operation.operation_type === "calendar.event.delete"
        ? "schedule.delete"
      : operation.operation_type === "accounting.receipt.create" ? "accounting.create"
      : operation.operation_type === "accounting.reimbursement.update" ? "accounting.approve"
      : operation.operation_type === "accounting.receipt.update" || operation.operation_type === "accounting.receipt.delete" ? "accounting.edit"
      : operation.operation_type.startsWith("script.") ? "script.edit"
      : operation.operation_type === "news.update" ? "news.edit"
        : operation.operation_type === "news.delete" ? "news.delete"
        : operation.operation_type === "submission.status.update"
          ? submissionOperationPermission(parseOperationPayload(operation.payload_json).action) ?? "submissions.edit"
        : operation.operation_type === "minutes.update" ? "minutes.edit"
        : operation.operation_type === "minutes.delete" ? "minutes.delete"
        : operation.operation_type === "decision.create"
              ? "decisions.create"
            : operation.operation_type === "decision.update"
              ? "decisions.edit"
            : operation.operation_type === "decision.delete"
              ? "decisions.delete"
            : operation.operation_type === "survey.create"
              ? "surveys.create"
            : operation.operation_type === "survey.delete"
              ? "surveys.delete"
            : operation.operation_type === "file.archive"
              ? "files.archive"
            : operation.operation_type === "file.restore"
              ? "files.restore"
            : operation.operation_type === "file.rename" || operation.operation_type === "file.move"
              ? "files.move"
            : operation.operation_type === "minutes.create"
              ? "minutes.create"
        : operation.operation_type === "news.create"
          ? "news.create"
        : operation.operation_type === "task.create"
          ? "tasks.create"
          : operation.operation_type === "task.delete"
            ? "tasks.delete"
            : operation.operation_type === "task.assignees.update" || operation.operation_type === "task.roles.update"
              ? "tasks.assign"
              : "tasks.edit"
  if (!(await hasPermission(env, userId, requiredPermission))) {
    return jsonError(`Forbidden: ${requiredPermission} permission required`, 403)
  }
  if (operation.status === "executed") {
    return Response.json({ operation: { id: operation.id, status: "executed" } })
  }
  if (operation.status !== "pending" && operation.status !== "approved") {
    return jsonError("Operation has already been handled", 409)
  }

  const now = new Date().toISOString()
  if (operation.status === "pending" && Date.parse(operation.expires_at) <= Date.now()) {
    await env.DB.prepare(
      "UPDATE ai_operations SET status = 'expired' WHERE id = ? AND status IN ('pending', 'approved')",
    ).bind(operation.id).run()
    await addEvent(env, operation.id, userId, "expired", { reason: "Approval window elapsed" })
    return jsonError("Operation expired; create a new proposal", 410)
  }
  if (operation.operation_type !== "calendar.event.create" &&
      operation.operation_type !== "calendar.event.update" &&
      operation.operation_type !== "calendar.event.delete" &&
      operation.operation_type !== "calendar.attendance.update" &&
      !operation.operation_type.startsWith("script.") &&
      !operation.operation_type.startsWith("minutes.") &&
      operation.operation_type !== "decision.create" &&
      operation.operation_type !== "decision.update" &&
      operation.operation_type !== "decision.delete" &&
      operation.operation_type !== "survey.update" &&
      operation.operation_type !== "survey.delete" &&
      operation.operation_type !== "file.archive" &&
      operation.operation_type !== "file.restore" &&
      operation.operation_type !== "file.rename" &&
      operation.operation_type !== "file.move" &&
      operation.operation_type !== "accounting.receipt.create" &&
      operation.operation_type !== "accounting.reimbursement.update" &&
      operation.operation_type !== "accounting.receipt.update" &&
      operation.operation_type !== "accounting.receipt.delete" &&
      operation.operation_type !== "submission.status.update" &&
      operation.operation_type !== "news.update" &&
      operation.operation_type !== "news.delete" &&
      operation.operation_type !== "task.create" &&
      operation.operation_type !== "news.create" &&
      !(await canAccessTask(env, userId, operation.resource_id))) {
    return jsonError("Task is no longer accessible", 403)
  }

  if (operation.status === "pending") {
    const transition = await env.DB.prepare(
      "UPDATE ai_operations SET status = 'approved', approved_by = ?, approved_at = ? WHERE id = ? AND status = 'pending' AND expires_at > ?",
    ).bind(userId, now, operation.id, now).run()
    if (transition.meta.changes === 1) {
      operation.status = "approved"
      await addEvent(env, operation.id, userId, "approved", { approved_at: now })
    } else {
      const latest = await env.DB.prepare("SELECT * FROM ai_operations WHERE id = ?")
        .bind(operation.id).first<OperationRow>()
      if (latest?.status === "executed") {
        return Response.json({ operation: { id: operation.id, status: "executed" } })
      }
      if (latest?.status !== "approved") return jsonError("Operation was already handled", 409)
      if (latest.approved_by !== userId) {
        return jsonError("Only the approving operator can retry this operation", 403)
      }
      operation = latest
    }
  }

  let payload: Record<string, unknown>
  let expected: Record<string, unknown>
  try {
    payload = JSON.parse(operation.payload_json) as Record<string, unknown>
    expected = JSON.parse(operation.expected_state_json) as Record<string, unknown>
  } catch {
    payload = {}
    expected = {}
  }

  const proposerPermission = operation.operation_type === "accounting.receipt.update"
    ? "accounting.edit"
    : operation.operation_type === "accounting.reimbursement.update"
    ? "accounting.approve"
    : operation.operation_type === "accounting.receipt.create"
    ? "accounting.create"
    : operation.operation_type.startsWith("script.")
    ? "script.edit"
    : operation.operation_type === "minutes.update"
    ? "minutes.edit"
    : operation.operation_type === "minutes.delete"
      ? "minutes.delete"
      : operation.operation_type === "news.update"
    ? "news.edit"
    : operation.operation_type === "news.delete"
      ? "news.delete"
      : operation.operation_type === "submission.status.update"
    ? submissionOperationPermission(payload.action)
    : operation.operation_type === "decision.create"
    ? "decisions.create"
    : operation.operation_type === "decision.update"
    ? "decisions.edit"
    : operation.operation_type === "decision.delete"
    ? "decisions.delete"
    : operation.operation_type === "survey.create"
    ? "surveys.create"
    : operation.operation_type === "survey.update"
    ? "surveys.edit"
    : operation.operation_type === "survey.delete"
    ? "surveys.delete"
    : operation.operation_type === "file.archive"
    ? "files.archive"
    : operation.operation_type === "file.restore"
    ? "files.restore"
    : operation.operation_type === "file.rename" || operation.operation_type === "file.move"
    ? "files.move"
    : operation.operation_type === "minutes.create"
    ? "minutes.create"
    : operation.operation_type === "calendar.attendance.update"
    ? "schedule.attendance"
    : operation.operation_type === "calendar.event.update"
    ? "schedule.edit"
    : operation.operation_type === "calendar.event.delete"
      ? "schedule.delete"
    : operation.operation_type === "task.assignees.update" || operation.operation_type === "task.roles.update"
      ? "tasks.assign"
    : operation.operation_type === "task.delete"
      ? "tasks.delete"
      : operation.operation_type === "task.status.update" || operation.operation_type === "task.deadline.update" || operation.operation_type === "task.priority.update"
        ? "tasks.edit"
        : null
  if (proposerPermission && !(await hasPermission(env, operation.user_id, proposerPermission))) {
    return failOperation(env, userId, operation.id, `Proposer no longer has ${proposerPermission} permission`, 403)
  }
  if (operation.operation_type === "decision.update" || operation.operation_type === "decision.delete") {
    if (!(await hasPermission(env, operation.user_id, "decisions.view"))) return failOperation(env, userId, operation.id, "Proposer no longer has decisions.view permission", 403)
  }
  if (operation.operation_type === "decision.update") {
    const linkPayload = parseOperationPayload(operation.payload_json)
    const linkExpected = parseOperationPayload(operation.expected_state_json)
    const needsTasks = JSON.stringify(linkPayload.task_ids) !== JSON.stringify(linkExpected.task_ids)
    const needsFiles = JSON.stringify(linkPayload.file_ids) !== JSON.stringify(linkExpected.file_ids)
    const needsMinutes = linkPayload.minute_id !== linkExpected.minute_id
    const needsSurveys = linkPayload.survey_id !== linkExpected.survey_id
    for (const [needed, permission] of [[needsTasks, "tasks.view"], [needsFiles, "files.view"], [needsMinutes, "minutes.view"], [needsSurveys, "surveys.view"]] as Array<[boolean, string]>) {
      if (needed && (!(await hasPermission(env, operation.user_id, permission)) || !(await hasPermission(env, userId, permission)))) return failOperation(env, userId, operation.id, "Both proposer and approver must retain " + permission + " permission for association changes", 403)
    }
  }

  let result: Record<string, unknown>
  if (operation.operation_type === "accounting.receipt.update") {
    const purchasedAt = payload.purchased_at
    const storeName = payload.store_name
    const description = payload.description
    const items = payload.items
    if (typeof purchasedAt !== "string" || !/^\\d{4}-\\d{2}-\\d{2}$/.test(purchasedAt) || !Number.isFinite(Date.parse(purchasedAt)) || new Date(Date.parse(purchasedAt)).toISOString().slice(0, 10) !== purchasedAt || typeof storeName !== "string" || !storeName.trim() || storeName.length > 200 || !(description === null || (typeof description === "string" && description.length <= 2000)) || !Array.isArray(items) || items.length < 1 || items.length > 50 || !Array.isArray(expected.items) || typeof expected.updated_at !== "string" || typeof expected.purchased_at !== "string" || typeof expected.store_name !== "string" || typeof expected.total_amount !== "number" || expected.payment_method !== "budget" || expected.paid_by_user_id !== null || !(expected.description === null || typeof expected.description === "string")) return failOperation(env, userId, operation.id, "Stored receipt update payload is invalid")
    const budget = await env.DB.prepare("SELECT id FROM budgets ORDER BY updated_at DESC, id DESC LIMIT 1").first<{ id: string }>()
    if ((budget?.id ?? null) !== payload.current_budget_id) return failOperation(env, userId, operation.id, "Current budget changed after proposal; create a new proposal", 409)
    const current = await env.DB.prepare("SELECT id, purchased_at, store_name, total_amount, payment_method, paid_by_user_id, description, updated_at FROM receipts WHERE id = ?").bind(operation.resource_id).first<{ id: string; purchased_at: string; store_name: string; total_amount: number; payment_method: string; paid_by_user_id: string | null; description: string | null; updated_at: string }>()
    const currentItems = await env.DB.prepare("SELECT id, budget_item_id, name, unit_price, quantity, discount_rate, tax_rate, price_type, amount FROM receipt_items WHERE receipt_id = ? ORDER BY created_at ASC, id ASC").bind(operation.resource_id).all<{ id: string; budget_item_id: string | null; name: string; unit_price: number; quantity: number; discount_rate: number; tax_rate: number; price_type: string; amount: number }>()
    if (!current || current.purchased_at !== expected.purchased_at || current.store_name !== expected.store_name || current.total_amount !== expected.total_amount || current.payment_method !== expected.payment_method || current.paid_by_user_id !== expected.paid_by_user_id || current.description !== expected.description || current.updated_at !== expected.updated_at || JSON.stringify(currentItems.results) !== JSON.stringify(expected.items)) return failOperation(env, userId, operation.id, "Receipt changed after proposal; review the latest purchase record and create a new proposal", 409)
    const parsedItems: Array<{ budget_item_id: string | null; name: string; unit_price: number; quantity: number; discount_rate: number; tax_rate: number; price_type: string; amount: number }> = []
    for (const raw of items) {
      if (!raw || typeof raw !== "object") return failOperation(env, userId, operation.id, "Stored receipt item is invalid")
      const item = raw as Record<string, unknown>
      if (!(item.budget_item_id === null || typeof item.budget_item_id === "string") || typeof item.name !== "string" || !item.name.trim() || item.name.length > 200 || typeof item.unit_price !== "number" || !Number.isInteger(item.unit_price) || item.unit_price < 0 || typeof item.quantity !== "number" || !Number.isInteger(item.quantity) || item.quantity < 1 || typeof item.discount_rate !== "number" || !Number.isInteger(item.discount_rate) || item.discount_rate < 0 || item.discount_rate > 100 || typeof item.tax_rate !== "number" || !Number.isInteger(item.tax_rate) || item.tax_rate < 0 || item.tax_rate > 100 || !["tax_included", "tax_excluded", "unknown"].includes(String(item.price_type)) || typeof item.amount !== "number" || !Number.isInteger(item.amount) || item.amount < 0) return failOperation(env, userId, operation.id, "Stored receipt item fields are invalid")
      if (item.budget_item_id) {
        if (!budget?.id) return failOperation(env, userId, operation.id, "Current budget is not configured", 409)
        const exists = await env.DB.prepare("SELECT id FROM budget_items WHERE id = ? AND budget_id = ?").bind(item.budget_item_id, budget.id).first<{ id: string }>()
        if (!exists) return failOperation(env, userId, operation.id, "Budget item changed after proposal", 409)
      }
      parsedItems.push(item as typeof parsedItems[number])
    }
    const totalAmount = parsedItems.reduce((sum, item) => sum + item.amount, 0)
    const at = new Date().toISOString()
    result = { receipt_id: operation.resource_id, store_name: storeName, purchased_at: purchasedAt, total_amount: totalAmount, updated: true }
    const statements: D1PreparedStatement[] = [
      env.DB.prepare("UPDATE receipts SET purchased_at = ?, store_name = ?, total_amount = ?, description = ?, updated_at = ? WHERE id = ? AND purchased_at = ? AND store_name = ? AND total_amount = ? AND payment_method = 'budget' AND paid_by_user_id IS NULL AND description IS ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(purchasedAt, storeName, totalAmount, description, at, operation.resource_id, expected.purchased_at, expected.store_name, expected.total_amount, expected.description, expected.updated_at, operation.id),
      env.DB.prepare("DELETE FROM receipt_items WHERE receipt_id = ? AND EXISTS (SELECT 1 FROM receipts WHERE id = ? AND updated_at = ?)").bind(operation.resource_id, operation.resource_id, at),
    ]
    for (const item of parsedItems) statements.push(env.DB.prepare("INSERT INTO receipt_items (id, receipt_id, budget_item_id, name, unit_price, quantity, discount_rate, tax_rate, price_type, amount, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM receipts WHERE id = ? AND updated_at = ?)").bind(crypto.randomUUID(), operation.resource_id, item.budget_item_id, item.name, item.unit_price, item.quantity, item.discount_rate, item.tax_rate, item.price_type, item.amount, at, at, operation.resource_id, at))
    statements.push(env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM receipts WHERE id = ? AND updated_at = ?)").bind(at, JSON.stringify(result), operation.id, operation.resource_id, at))
    statements.push(env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')").bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id))
    const commit = await env.DB.batch(statements)
    if (commit[0]?.meta.changes !== 1 || commit[1]?.meta.changes !== currentItems.results.length || commit.slice(2, 2 + parsedItems.length).some(item => item.meta.changes !== 1) || commit[commit.length - 2]?.meta.changes !== 1 || commit[commit.length - 1]?.meta.changes !== 1) return failOperation(env, userId, operation.id, "Receipt could not be updated", 409)
  } else if (operation.operation_type === "accounting.receipt.delete") {
    if (Object.keys(payload).length !== 0 || typeof expected.purchased_at !== "string" || typeof expected.store_name !== "string" || typeof expected.total_amount !== "number" || expected.payment_method !== "budget" || expected.paid_by_user_id !== null || !(expected.description === null || typeof expected.description === "string") || typeof expected.updated_at !== "string" || !Array.isArray(expected.items)) return failOperation(env, userId, operation.id, "Stored receipt deletion state is invalid")
    const current = await env.DB.prepare("SELECT id, purchased_at, store_name, total_amount, payment_method, paid_by_user_id, description, updated_at FROM receipts WHERE id = ?").bind(operation.resource_id).first<{ id: string; purchased_at: string; store_name: string; total_amount: number; payment_method: string; paid_by_user_id: string | null; description: string | null; updated_at: string }>()
    const currentItems = await env.DB.prepare("SELECT id, budget_item_id, name, unit_price, quantity, discount_rate, tax_rate, price_type, amount FROM receipt_items WHERE receipt_id = ? ORDER BY created_at ASC, id ASC").bind(operation.resource_id).all<{ id: string; budget_item_id: string | null; name: string; unit_price: number; quantity: number; discount_rate: number; tax_rate: number; price_type: string; amount: number }>()
    const reimbursement = await env.DB.prepare("SELECT id FROM receipt_reimbursements WHERE receipt_id = ? LIMIT 1").bind(operation.resource_id).first<{ id: string }>()
    if (!current || current.purchased_at !== expected.purchased_at || current.store_name !== expected.store_name || current.total_amount !== expected.total_amount || current.payment_method !== expected.payment_method || current.paid_by_user_id !== expected.paid_by_user_id || current.description !== expected.description || current.updated_at !== expected.updated_at || JSON.stringify(currentItems.results) !== JSON.stringify(expected.items) || reimbursement) return failOperation(env, userId, operation.id, "Receipt changed after proposal or is linked to reimbursement; create a new proposal", 409)
    const at = new Date().toISOString()
    result = { receipt_id: operation.resource_id, store_name: current.store_name, purchased_at: current.purchased_at, total_amount: current.total_amount, deleted: true }
    const commit = await env.DB.batch([
      env.DB.prepare("DELETE FROM receipts WHERE id = ? AND purchased_at = ? AND store_name = ? AND total_amount = ? AND payment_method = 'budget' AND paid_by_user_id IS NULL AND description IS ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(operation.resource_id, expected.purchased_at, expected.store_name, expected.total_amount, expected.description, expected.updated_at, operation.id),
      env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND NOT EXISTS (SELECT 1 FROM receipts WHERE id = ?)").bind(at, JSON.stringify(result), operation.id, operation.resource_id),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')").bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
    ])
    if (commit.some(item => item.meta.changes !== 1)) return failOperation(env, userId, operation.id, "Receipt could not be deleted", 409)
  } else if (operation.operation_type === "accounting.reimbursement.update") {
    const status = payload.status
    const note = payload.note
    if ((status !== "paid" && status !== "cancelled") || !(note === null || (typeof note === "string" && note.length <= 2000)) || typeof expected.status !== "string" || typeof expected.updated_at !== "string" || typeof expected.user_id !== "string" || typeof expected.amount !== "number" || typeof expected.store_name !== "string") return failOperation(env, userId, operation.id, "Stored reimbursement operation is invalid")
    const current = await env.DB.prepare("SELECT rr.id, rr.user_id, rr.status, rr.amount, rr.note, rr.updated_at, r.store_name FROM receipt_reimbursements rr INNER JOIN receipts r ON r.id = rr.receipt_id WHERE rr.id = ?").bind(operation.resource_id).first<{ id: string; user_id: string; status: string; amount: number; note: string | null; updated_at: string; store_name: string }>()
    if (!current || current.status !== expected.status || current.note !== expected.note || current.updated_at !== expected.updated_at || current.user_id !== expected.user_id || current.amount !== expected.amount || current.store_name !== expected.store_name || current.status !== "pending") return failOperation(env, userId, operation.id, "Reimbursement changed after proposal; review the latest status and create a new proposal", 409)
    const at = new Date().toISOString()
    const paidAt = status === "paid" ? at : null
    const paidBy = status === "paid" ? userId : null
    result = { reimbursement_id: operation.resource_id, status, amount: current.amount }
    const commit = await env.DB.batch([
      env.DB.prepare("UPDATE receipt_reimbursements SET status = ?, paid_at = ?, paid_by = ?, note = ?, updated_at = ? WHERE id = ? AND status = 'pending' AND updated_at = ? AND user_id = ? AND amount = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(status, paidAt, paidBy, note, at, operation.resource_id, expected.updated_at, expected.user_id, expected.amount, operation.id),
      env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM receipt_reimbursements WHERE id = ? AND status = ?)").bind(at, JSON.stringify(result), operation.id, operation.resource_id, status),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')").bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
    ])
    if (commit.some(item => item.meta.changes !== 1)) return failOperation(env, userId, operation.id, "Reimbursement could not be updated", 409)
    try {
      await createNotificationsForUsers(env, { recipientUserIds: [current.user_id], eventKey: status === "paid" ? "accounting.reimbursement_paid" : "accounting.reimbursement_cancelled", category: "accounting", title: status === "paid" ? "返金申請が支払済みになりました" : "返金申請が取り消されました", body: "返金申請の状態：" + (status === "paid" ? "支払済み" : "取消"), targetUrl: "/accounting?tab=reimbursements&open=" + encodeURIComponent(operation.resource_id), actorUserId: userId, entityType: "reimbursement", entityId: operation.resource_id, dedupeKey: "accounting.reimbursement_" + status + ":" + operation.resource_id + ":" + operation.id })
    } catch (notificationError) { console.error("Failed to create AI reimbursement notification:", notificationError) }
  } else if (operation.operation_type === "accounting.receipt.create") {
    const purchasedAt = payload.purchased_at
    const storeName = payload.store_name
    const description = payload.description
    const paymentMethod = payload.payment_method
    const paidByUserId = payload.paid_by_user_id
    const reimbursementId = payload.reimbursement_id
    const items = payload.items
    const validPayment = paymentMethod === "budget"
      ? paidByUserId === null && reimbursementId === null
      : paymentMethod === "advance" && paidByUserId === operation.user_id && typeof reimbursementId === "string" && reimbursementId.length > 0
    if (typeof purchasedAt !== "string" || !/^\\d{4}-\\d{2}-\\d{2}$/.test(purchasedAt) || !Number.isFinite(Date.parse(purchasedAt)) || new Date(Date.parse(purchasedAt)).toISOString().slice(0, 10) !== purchasedAt || typeof storeName !== "string" || !storeName.trim() || storeName.length > 200 || !(description === null || (typeof description === "string" && description.length <= 2000)) || !validPayment || !Array.isArray(items) || items.length < 1 || items.length > 50 || !("current_budget_id" in expected)) return failOperation(env, userId, operation.id, "Stored receipt creation payload is invalid")
    const currentBudget = await env.DB.prepare("SELECT id FROM budgets ORDER BY updated_at DESC, id DESC LIMIT 1").first<{ id: string }>()
    if ((currentBudget?.id ?? null) !== expected.current_budget_id) return failOperation(env, userId, operation.id, "Current budget changed after proposal; create a new proposal", 409)
    const parsedItems: Array<{ budget_item_id: string | null; name: string; unit_price: number; quantity: number; discount_rate: number; tax_rate: number; price_type: string; amount: number }> = []
    for (const raw of items) {
      if (!raw || typeof raw !== "object") return failOperation(env, userId, operation.id, "Stored receipt item is invalid")
      const item = raw as Record<string, unknown>
      if (!(item.budget_item_id === null || typeof item.budget_item_id === "string") || typeof item.name !== "string" || !item.name.trim() || item.name.length > 200 || typeof item.unit_price !== "number" || !Number.isInteger(item.unit_price) || item.unit_price < 0 || typeof item.quantity !== "number" || !Number.isInteger(item.quantity) || item.quantity < 1 || typeof item.discount_rate !== "number" || !Number.isInteger(item.discount_rate) || item.discount_rate < 0 || item.discount_rate > 100 || typeof item.tax_rate !== "number" || !Number.isInteger(item.tax_rate) || item.tax_rate < 0 || item.tax_rate > 100 || !["tax_included", "tax_excluded", "unknown"].includes(String(item.price_type)) || typeof item.amount !== "number" || !Number.isInteger(item.amount) || item.amount < 0) return failOperation(env, userId, operation.id, "Stored receipt item fields are invalid")
      if (item.budget_item_id) {
        if (!currentBudget?.id) return failOperation(env, userId, operation.id, "Current budget is not configured", 409)
        const exists = await env.DB.prepare("SELECT id FROM budget_items WHERE id = ? AND budget_id = ?").bind(item.budget_item_id, currentBudget.id).first<{ id: string }>()
        if (!exists) return failOperation(env, userId, operation.id, "Budget item changed after proposal", 409)
      }
      parsedItems.push(item as typeof parsedItems[number])
    }
    const totalAmount = parsedItems.reduce((sum, item) => sum + item.amount, 0)
    const at = new Date().toISOString()
    result = { receipt_id: operation.resource_id, store_name: storeName, purchased_at: purchasedAt, total_amount: totalAmount, payment_method: paymentMethod, reimbursement_id: reimbursementId }
    const statements: D1PreparedStatement[] = [env.DB.prepare("INSERT INTO receipts (id, purchased_at, store_name, total_amount, payment_method, paid_by_user_id, description, created_by, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved') AND NOT EXISTS (SELECT 1 FROM receipts WHERE id = ?)").bind(operation.resource_id, purchasedAt, storeName, totalAmount, paymentMethod, paidByUserId, description, operation.user_id, at, at, operation.id, operation.resource_id)]
    for (const item of parsedItems) statements.push(env.DB.prepare("INSERT INTO receipt_items (id, receipt_id, budget_item_id, name, unit_price, quantity, discount_rate, tax_rate, price_type, amount, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(crypto.randomUUID(), operation.resource_id, item.budget_item_id, item.name, item.unit_price, item.quantity, item.discount_rate, item.tax_rate, item.price_type, item.amount, at, at, operation.id))
    if (paymentMethod === "advance" && typeof reimbursementId === "string") statements.push(env.DB.prepare("INSERT INTO receipt_reimbursements (id, receipt_id, user_id, amount, status, created_at, updated_at) SELECT ?, ?, ?, ?, 'pending', ?, ? WHERE EXISTS (SELECT 1 FROM receipts WHERE id = ? AND payment_method = 'advance' AND paid_by_user_id = ?) AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(reimbursementId, operation.resource_id, operation.user_id, totalAmount, at, at, operation.resource_id, operation.user_id, operation.id))
    statements.push(env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM receipts WHERE id = ?) AND (? IS NULL OR EXISTS (SELECT 1 FROM receipt_reimbursements WHERE id = ? AND receipt_id = ?))").bind(at, JSON.stringify(result), operation.id, operation.resource_id, reimbursementId, reimbursementId, operation.resource_id))
    statements.push(env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')").bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id))
    const commit = await env.DB.batch(statements)
    if (commit.some((item, index) => index < statements.length - 2 && item.meta.changes !== 1) || commit[statements.length - 2]?.meta.changes !== 1 || commit[statements.length - 1]?.meta.changes !== 1) return failOperation(env, userId, operation.id, "Receipt could not be created", 409)
    if (paymentMethod === "advance" && typeof reimbursementId === "string") {
      try {
        const recipientUserIds = await getUsersWithPermission(env, "accounting.approve")
        await createNotificationsForUsers(env, { recipientUserIds, eventKey: "accounting.reimbursement_requested", category: "accounting", title: "新しい返金申請があります", body: "返金申請：" + totalAmount.toLocaleString("ja-JP") + "円", targetUrl: "/accounting?tab=reimbursements&open=" + encodeURIComponent(reimbursementId), requiredPermission: "accounting.approve", actorUserId: operation.user_id, entityType: "reimbursement", entityId: reimbursementId, dedupeKey: "accounting.reimbursement_requested:" + reimbursementId })
      } catch (notificationError) { console.error("Failed to create AI reimbursement request notifications:", notificationError) }
    }
  } else if (operation.operation_type === "script.structure.create" || operation.operation_type === "script.structure.update" || operation.operation_type === "script.structure.delete") {
    const entityType = operation.operation_type === "script.structure.create" ? payload.entity_type : expected.entity_type
    if (entityType !== "act" && entityType !== "scene" && entityType !== "character" && entityType !== "cast") return failOperation(env, userId, operation.id, "Stored script structure type is invalid")
    const table = entityType === "act" ? "script_acts" : entityType === "scene" ? "script_scenes" : entityType === "character" ? "script_characters" : "script_casts"
    const entityTimestampColumn = entityType === "cast" ? "created_at" : "updated_at"
    if (operation.operation_type === "script.structure.create") {
      const scriptId = payload.script_id
      const parentId = payload.parent_id
      const title = payload.title
      const description = payload.description
      const sortOrder = payload.sort_order
      if (expected.entity_must_not_exist !== true || typeof scriptId !== "string" || !(parentId === null || typeof parentId === "string") || ((entityType === "scene" || entityType === "cast") ? typeof parentId !== "string" || !parentId : parentId !== null) || typeof title !== "string" || !title.trim() || title.length > 200 || (entityType === "cast" && (typeof payload.user_id !== "string" || description !== null)) || !(description === null || (typeof description === "string" && description.length <= 2000)) || typeof sortOrder !== "number" || !Number.isInteger(sortOrder) || sortOrder < 0 || payload.entity_type !== entityType) return failOperation(env, userId, operation.id, "Stored script structure creation payload is invalid")
      const script = await env.DB.prepare("SELECT id, updated_at FROM scripts WHERE id = ?").bind(scriptId).first<{ id: string; updated_at: string }>()
      if (!script || script.updated_at !== expected.script_updated_at) return failOperation(env, userId, operation.id, "Script changed after proposal; review the latest script and create a new proposal", 409)
      if (entityType === "scene") {
        const parent = await env.DB.prepare("SELECT id, updated_at FROM script_acts WHERE id = ? AND script_id = ?").bind(parentId, scriptId).first<{ id: string; updated_at: string }>()
        if (!parent || parent.updated_at !== expected.parent_updated_at) return failOperation(env, userId, operation.id, "Parent act changed after proposal; create a new proposal", 409)
      } else if (entityType === "cast") {
        const parent = await env.DB.prepare("SELECT id, updated_at FROM script_characters WHERE id = ? AND script_id = ?").bind(parentId, scriptId).first<{ id: string; updated_at: string }>()
        const user = await env.DB.prepare("SELECT id, name FROM users WHERE id = ?").bind(payload.user_id).first<{ id: string; name: string }>()
        const duplicate = await env.DB.prepare("SELECT id FROM script_casts WHERE character_id = ? AND user_id = ?").bind(parentId, payload.user_id).first<{ id: string }>()
        if (!parent || parent.updated_at !== expected.parent_updated_at || !user || user.name !== title || duplicate) return failOperation(env, userId, operation.id, "Parent character or cast user changed after proposal; create a new proposal", 409)
      }
      const exists = await env.DB.prepare("SELECT id FROM " + table + " WHERE id = ?").bind(operation.resource_id).first<{ id: string }>()
      if (exists) return failOperation(env, userId, operation.id, "Script structure item already exists", 409)
      const at = new Date().toISOString()
      result = { script_id: scriptId, entity_type: entityType, entity_id: operation.resource_id, title, parent_id: parentId, created: true }
      const insert = entityType === "act"
        ? env.DB.prepare("INSERT INTO script_acts (id, script_id, title, description, sort_order, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM scripts WHERE id = ?) AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(operation.resource_id, scriptId, title, description, sortOrder, at, at, scriptId, operation.id)
        : entityType === "scene"
          ? env.DB.prepare("INSERT INTO script_scenes (id, act_id, title, description, sort_order, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM script_acts WHERE id = ? AND script_id = ?) AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(operation.resource_id, parentId, title, description, sortOrder, at, at, parentId, scriptId, operation.id)
          : entityType === "character"
          ? env.DB.prepare("INSERT INTO script_characters (id, script_id, name, description, sort_order, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM scripts WHERE id = ?) AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(operation.resource_id, scriptId, title, description, sortOrder, at, at, scriptId, operation.id)
          : env.DB.prepare("INSERT INTO script_casts (id, character_id, user_id, cast_order, created_at) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM script_characters WHERE id = ? AND script_id = ?) AND EXISTS (SELECT 1 FROM users WHERE id = ?) AND NOT EXISTS (SELECT 1 FROM script_casts WHERE character_id = ? AND user_id = ?) AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(operation.resource_id, parentId, payload.user_id, sortOrder, at, parentId, scriptId, payload.user_id, parentId, payload.user_id, operation.id)
      const commit = await env.DB.batch([
        insert,
        env.DB.prepare("UPDATE scripts SET updated_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM " + table + " WHERE id = ? AND " + entityTimestampColumn + " = ?)").bind(at, scriptId, operation.resource_id, at),
        env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM " + table + " WHERE id = ?)").bind(at, JSON.stringify(result), operation.id, operation.resource_id),
        env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')").bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
      ])
      if (commit.some(item => item.meta.changes !== 1)) return failOperation(env, userId, operation.id, "Script structure item could not be created", 409)
    } else {
      const scriptId = expected.script_id
      const parentId = expected.parent_id
      const expectedName = expected.name
      const expectedDescription = expected.description
      const expectedSortOrder = expected.sort_order
      const expectedUpdatedAt = expected.updated_at
      if (typeof scriptId !== "string" || !(parentId === null || typeof parentId === "string") || typeof expectedName !== "string" || !(expectedDescription === null || typeof expectedDescription === "string") || typeof expectedSortOrder !== "number" || typeof expectedUpdatedAt !== "string" || typeof expected.script_updated_at !== "string") return failOperation(env, userId, operation.id, "Stored script structure state is invalid")
      const currentScript = await env.DB.prepare("SELECT updated_at FROM scripts WHERE id = ?").bind(scriptId).first<{ updated_at: string }>()
      if (!currentScript || currentScript.updated_at !== expected.script_updated_at) return failOperation(env, userId, operation.id, "Script changed after proposal; review the latest script and create a new proposal", 409)
      const current = entityType === "act"
        ? await env.DB.prepare("SELECT id, script_id, NULL AS parent_id, title AS name, description, sort_order, updated_at, NULL AS user_id FROM script_acts WHERE id = ? AND script_id = ?").bind(operation.resource_id, scriptId).first<{ id: string; script_id: string; parent_id: string | null; name: string; description: string | null; sort_order: number; updated_at: string; user_id: string | null }>()
        : entityType === "scene"
          ? await env.DB.prepare("SELECT sc.id, a.script_id, sc.act_id AS parent_id, sc.title AS name, sc.description, sc.sort_order, sc.updated_at, NULL AS user_id FROM script_scenes sc INNER JOIN script_acts a ON a.id = sc.act_id WHERE sc.id = ? AND a.script_id = ?").bind(operation.resource_id, scriptId).first<{ id: string; script_id: string; parent_id: string | null; name: string; description: string | null; sort_order: number; updated_at: string; user_id: string | null }>()
          : entityType === "character"
            ? await env.DB.prepare("SELECT id, script_id, NULL AS parent_id, name, description, sort_order, updated_at, NULL AS user_id FROM script_characters WHERE id = ? AND script_id = ?").bind(operation.resource_id, scriptId).first<{ id: string; script_id: string; parent_id: string | null; name: string; description: string | null; sort_order: number; updated_at: string; user_id: string | null }>()
            : await env.DB.prepare("SELECT sc.id, c.script_id, sc.character_id AS parent_id, u.name, NULL AS description, sc.cast_order AS sort_order, sc.created_at AS updated_at, sc.user_id FROM script_casts sc INNER JOIN script_characters c ON c.id = sc.character_id INNER JOIN users u ON u.id = sc.user_id WHERE sc.id = ? AND c.script_id = ?").bind(operation.resource_id, scriptId).first<{ id: string; script_id: string; parent_id: string | null; name: string; description: string | null; sort_order: number; updated_at: string; user_id: string | null }>()
      if (!current || current.parent_id !== parentId || current.name !== expectedName || current.user_id !== expected.user_id || current.description !== expectedDescription || current.sort_order !== expectedSortOrder || current.updated_at !== expectedUpdatedAt) return failOperation(env, userId, operation.id, "Script structure item changed after proposal; review the latest script and create a new proposal", 409)
      const at = new Date().toISOString()
      if (operation.operation_type === "script.structure.delete") {
        if (Object.keys(payload).length !== 0) return failOperation(env, userId, operation.id, "Stored script structure deletion payload is invalid")
        result = { script_id: scriptId, entity_type: entityType, entity_id: operation.resource_id, title: current.name, deleted: true }
        const deletion = entityType === "act"
          ? env.DB.prepare("DELETE FROM script_acts WHERE id = ? AND script_id = ? AND title = ? AND description IS ? AND sort_order = ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(operation.resource_id, scriptId, expectedName, expectedDescription, expectedSortOrder, expectedUpdatedAt, operation.id)
          : entityType === "scene"
            ? env.DB.prepare("DELETE FROM script_scenes WHERE id = ? AND act_id = ? AND title = ? AND description IS ? AND sort_order = ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(operation.resource_id, parentId, expectedName, expectedDescription, expectedSortOrder, expectedUpdatedAt, operation.id)
            : entityType === "character"
              ? env.DB.prepare("DELETE FROM script_characters WHERE id = ? AND script_id = ? AND name = ? AND description IS ? AND sort_order = ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(operation.resource_id, scriptId, expectedName, expectedDescription, expectedSortOrder, expectedUpdatedAt, operation.id)
              : env.DB.prepare("DELETE FROM script_casts WHERE id = ? AND character_id = ? AND user_id = ? AND cast_order = ? AND created_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(operation.resource_id, parentId, expected.user_id, expectedSortOrder, expectedUpdatedAt, operation.id)
        const cleanupStatements: D1PreparedStatement[] = entityType === "character" ? [
          env.DB.prepare("DELETE FROM script_casts WHERE character_id = ?").bind(operation.resource_id),
          env.DB.prepare("DELETE FROM script_scene_characters WHERE character_id = ?").bind(operation.resource_id),
          env.DB.prepare("UPDATE script_blocks SET character_id = NULL, updated_at = ? WHERE character_id = ?").bind(at, operation.resource_id),
        ] : []
        const commit = await env.DB.batch([
          ...cleanupStatements,
          deletion,
          env.DB.prepare("UPDATE scripts SET updated_at = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM " + table + " WHERE id = ?)").bind(at, scriptId, operation.resource_id),
          env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND NOT EXISTS (SELECT 1 FROM " + table + " WHERE id = ?)").bind(at, JSON.stringify(result), operation.id, operation.resource_id),
          env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')").bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
        ])
        const finalIndex = cleanupStatements.length
        if (commit[finalIndex]?.meta.changes !== 1 || commit[finalIndex + 1]?.meta.changes !== 1 || commit[finalIndex + 2]?.meta.changes !== 1 || commit[finalIndex + 3]?.meta.changes !== 1) return failOperation(env, userId, operation.id, "Script structure item could not be deleted", 409)
      } else {
        if (entityType === "cast") {
          const targetUserId = payload.user_id
          const targetUser = typeof targetUserId === "string" ? await env.DB.prepare("SELECT id, name FROM users WHERE id = ?").bind(targetUserId).first<{ id: string; name: string }>() : null
          const duplicate = typeof targetUserId === "string" ? await env.DB.prepare("SELECT id FROM script_casts WHERE character_id = ? AND user_id = ? AND id <> ?").bind(parentId, targetUserId, operation.resource_id).first<{ id: string }>() : null
          if (typeof targetUserId !== "string" || !targetUser || duplicate || targetUserId === expected.user_id || expectedDescription !== null || payload.title !== targetUser.name) return failOperation(env, userId, operation.id, "Stored cast update payload is invalid or duplicated")
          result = { script_id: scriptId, entity_type: entityType, entity_id: operation.resource_id, previous_user_id: expected.user_id, user_id: targetUserId, title: targetUser.name, updated: true }
        } else {
          const title = payload.title
          const description = payload.description
          if (typeof title !== "string" || !title.trim() || title.length > 200 || !(description === null || (typeof description === "string" && description.length <= 2000)) || (title === expectedName && description === expectedDescription)) return failOperation(env, userId, operation.id, "Stored script structure update payload is invalid")
          result = { script_id: scriptId, entity_type: entityType, entity_id: operation.resource_id, previous_title: expectedName, title, updated: true }
        }
        const title = payload.title
        const description = payload.description
        const update = entityType === "act"
          ? env.DB.prepare("UPDATE script_acts SET title = ?, description = ?, updated_at = ? WHERE id = ? AND script_id = ? AND title = ? AND description IS ? AND sort_order = ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(title, description, at, operation.resource_id, scriptId, expectedName, expectedDescription, expectedSortOrder, expectedUpdatedAt, operation.id)
          : entityType === "scene"
            ? env.DB.prepare("UPDATE script_scenes SET title = ?, description = ?, updated_at = ? WHERE id = ? AND act_id = ? AND title = ? AND description IS ? AND sort_order = ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(title, description, at, operation.resource_id, parentId, expectedName, expectedDescription, expectedSortOrder, expectedUpdatedAt, operation.id)
            : entityType === "character"
              ? env.DB.prepare("UPDATE script_characters SET name = ?, description = ?, updated_at = ? WHERE id = ? AND script_id = ? AND name = ? AND description IS ? AND sort_order = ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(title, description, at, operation.resource_id, scriptId, expectedName, expectedDescription, expectedSortOrder, expectedUpdatedAt, operation.id)
              : env.DB.prepare("UPDATE script_casts SET user_id = ? WHERE id = ? AND character_id = ? AND user_id = ? AND cast_order = ? AND created_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(payload.user_id, operation.resource_id, parentId, expected.user_id, expectedSortOrder, expectedUpdatedAt, operation.id)
        const commit = await env.DB.batch([
          update,
          env.DB.prepare("UPDATE scripts SET updated_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM " + table + " WHERE id = ? AND " + entityTimestampColumn + " = ?)").bind(at, scriptId, operation.resource_id, entityType === "cast" ? expectedUpdatedAt : at),
          env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM " + table + " WHERE id = ? AND " + entityTimestampColumn + " = ?)").bind(at, JSON.stringify(result), operation.id, operation.resource_id, entityType === "cast" ? expectedUpdatedAt : at),
          env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')").bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
        ])
        if (commit.some(item => item.meta.changes !== 1)) return failOperation(env, userId, operation.id, "Script structure item could not be updated", 409)
      }
    }
  } else if (operation.operation_type === "script.block.update") {
    const expectedScriptId = expected.script_id
    const expectedSceneId = expected.scene_id
    const expectedType = expected.type
    const expectedCharacterId = expected.character_id
    const expectedContent = expected.content
    const expectedUpdatedAt = expected.updated_at
    const targetContent = payload.content
    if (typeof expectedScriptId !== "string" || typeof expectedSceneId !== "string" || typeof expectedType !== "string" || !(expectedCharacterId === null || typeof expectedCharacterId === "string") || typeof expectedContent !== "string" || typeof expectedUpdatedAt !== "string" || typeof targetContent !== "string" || !targetContent.trim() || targetContent.length > 20000) return failOperation(env, userId, operation.id, "Stored script block operation is invalid")
    const current = await env.DB.prepare("SELECT b.id, b.scene_id, b.type, b.character_id, b.content, b.updated_at, s.id AS script_id FROM script_blocks b INNER JOIN script_scenes sc ON sc.id = b.scene_id INNER JOIN script_acts a ON a.id = sc.act_id INNER JOIN scripts s ON s.id = a.script_id WHERE b.id = ?").bind(operation.resource_id).first<{ id: string; scene_id: string; type: string; character_id: string | null; content: string; updated_at: string; script_id: string }>()
    if (!current || current.script_id !== expectedScriptId || current.scene_id !== expectedSceneId || current.type !== expectedType || current.character_id !== expectedCharacterId || current.content !== expectedContent || current.updated_at !== expectedUpdatedAt) return failOperation(env, userId, operation.id, "Script block changed after proposal; review the latest script and create a new proposal", 409)
    const at = new Date().toISOString()
    result = { script_id: current.script_id, scene_id: current.scene_id, block_id: current.id, updated: true }
    const commit = await env.DB.batch([
      env.DB.prepare("UPDATE script_blocks SET content = ?, updated_at = ? WHERE id = ? AND scene_id = ? AND type = ? AND character_id IS ? AND content = ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(targetContent, at, current.id, expectedSceneId, expectedType, expectedCharacterId, expectedContent, expectedUpdatedAt, operation.id),
      env.DB.prepare("UPDATE scripts SET updated_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM script_blocks WHERE id = ? AND updated_at = ?)").bind(at, expectedScriptId, current.id, at),
      env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM script_blocks WHERE id = ? AND content = ? AND updated_at = ?)").bind(at, JSON.stringify(result), operation.id, current.id, targetContent, at),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')").bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
    ])
    if (commit.some(item => item.meta.changes !== 1)) return failOperation(env, userId, operation.id, "Script block could not be updated", 409)
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  } else if (operation.operation_type.startsWith("script.")) {
    const expectedTitle = expected.title
    const expectedDescription = expected.description
    const expectedUpdatedAt = expected.updated_at
    const current = await env.DB.prepare("SELECT id, title, description, updated_at FROM scripts WHERE id = ?").bind(operation.resource_id).first<{ id: string; title: string; description: string | null; updated_at: string }>()
    if (operation.operation_type === "script.create") {
      const title = payload.title
      const description = payload.description
      if (expected.script_must_not_exist !== true || typeof title !== "string" || !title.trim() || title.length > 200 || !(description === null || (typeof description === "string" && description.length <= 2000)) || current) return failOperation(env, userId, operation.id, "Stored script creation payload is invalid or the script already exists", 409)
      result = { script_id: operation.resource_id, title, created: true }
      const at = new Date().toISOString()
      const commit = await env.DB.batch([
        env.DB.prepare("INSERT INTO scripts (id, title, description, created_by, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved') AND NOT EXISTS (SELECT 1 FROM scripts WHERE id = ?)").bind(operation.resource_id, title, description, operation.user_id, at, at, operation.id, operation.resource_id),
        env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM scripts WHERE id = ?)").bind(at, JSON.stringify(result), operation.id, operation.resource_id),
        env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')").bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
      ])
      if (commit.some(item => item.meta.changes !== 1)) return failOperation(env, userId, operation.id, "Script could not be created", 409)
    } else {
      if (typeof expectedTitle !== "string" || !(expectedDescription === null || typeof expectedDescription === "string") || typeof expectedUpdatedAt !== "string") return failOperation(env, userId, operation.id, "Stored script state is invalid")
      if (!current || current.title !== expectedTitle || current.description !== expectedDescription || current.updated_at !== expectedUpdatedAt) return failOperation(env, userId, operation.id, "Script changed after proposal; review the latest script and create a new proposal", 409)
      const at = new Date().toISOString()
      if (operation.operation_type === "script.delete") {
        if (Object.keys(payload).length !== 0) return failOperation(env, userId, operation.id, "Stored script deletion payload is invalid")
        result = { script_id: operation.resource_id, title: current.title, deleted: true }
        const commit = await env.DB.batch([
          env.DB.prepare("DELETE FROM scripts WHERE id = ? AND title = ? AND description IS ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(operation.resource_id, expectedTitle, expectedDescription, expectedUpdatedAt, operation.id),
          env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND NOT EXISTS (SELECT 1 FROM scripts WHERE id = ?)").bind(at, JSON.stringify(result), operation.id, operation.resource_id),
          env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')").bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
        ])
        if (commit.some(item => item.meta.changes !== 1)) return failOperation(env, userId, operation.id, "Script could not be deleted", 409)
      } else {
        const title = payload.title
        const description = payload.description
        if (typeof title !== "string" || !title.trim() || title.length > 200 || !(description === null || (typeof description === "string" && description.length <= 2000))) return failOperation(env, userId, operation.id, "Stored script update payload is invalid")
        result = { script_id: operation.resource_id, title, updated: true }
        const commit = await env.DB.batch([
          env.DB.prepare("UPDATE scripts SET title = ?, description = ?, updated_at = ? WHERE id = ? AND title = ? AND description IS ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(title, description, at, operation.resource_id, expectedTitle, expectedDescription, expectedUpdatedAt, operation.id),
          env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM scripts WHERE id = ? AND updated_at = ?)").bind(at, JSON.stringify(result), operation.id, operation.resource_id, at),
          env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')").bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
        ])
        if (commit.some(item => item.meta.changes !== 1)) return failOperation(env, userId, operation.id, "Script could not be updated", 409)
      }
    }
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  }
  if (operation.operation_type === "news.update" || operation.operation_type === "news.delete") {
    const expectedTitle = expected.title
    const expectedDetail = expected.detail
    const expectedAuthor = expected.author
    const expectedImportant = expected.is_important
    const expectedUpdatedAt = expected.updated_at
    if (typeof expectedTitle !== "string" || typeof expectedDetail !== "string" || typeof expectedAuthor !== "string" ||
        typeof expectedImportant !== "number" || typeof expectedUpdatedAt !== "string") {
      return failOperation(env, userId, operation.id, "Stored news state is invalid")
    }
    const current = await env.DB.prepare("SELECT id, title, detail, author, is_important, updated_at FROM news WHERE id = ?")
      .bind(operation.resource_id).first<{ id: string; title: string; detail: string; author: string; is_important: number; updated_at: string }>()
    if (!current || current.title !== expectedTitle || current.detail !== expectedDetail || current.author !== expectedAuthor || current.is_important !== expectedImportant || current.updated_at !== expectedUpdatedAt) {
      return failOperation(env, userId, operation.id, "News changed after proposal; review the latest news and create a new proposal", 409)
    }
    const finalizedAt = new Date().toISOString()
    if (operation.operation_type === "news.delete") {
      if (Object.keys(payload).length !== 0) return failOperation(env, userId, operation.id, "Stored news deletion payload is invalid")
      result = { news_id: operation.resource_id, title: current.title, deleted: true }
      const commit = await env.DB.batch([
        env.DB.prepare("DELETE FROM news WHERE id = ? AND title = ? AND detail = ? AND author = ? AND is_important = ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')")
          .bind(operation.resource_id, expectedTitle, expectedDetail, expectedAuthor, expectedImportant, expectedUpdatedAt, operation.id),
        env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND NOT EXISTS (SELECT 1 FROM news WHERE id = ?)")
          .bind(finalizedAt, JSON.stringify(result), operation.id, operation.resource_id),
        env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')")
          .bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
      ])
      if (commit.some(statement => statement.meta.changes !== 1)) return failOperation(env, userId, operation.id, "News could not be deleted; refresh and create a new proposal", 409)
    } else {
      const title = payload.title
      const detail = payload.detail
      const author = payload.author
      const isImportant = payload.is_important
      if (typeof title !== "string" || !title.trim() || title.length > 100 || typeof detail !== "string" || !detail.trim() || detail.length > 10000 || typeof author !== "string" || !author.trim() || author.length > 100 || (isImportant !== 0 && isImportant !== 1)) {
        return failOperation(env, userId, operation.id, "Stored news update payload is invalid")
      }
      result = { news_id: operation.resource_id, title, updated: true }
      const commit = await env.DB.batch([
        env.DB.prepare("UPDATE news SET title = ?, detail = ?, author = ?, is_important = ?, updated_at = ? WHERE id = ? AND title = ? AND detail = ? AND author = ? AND is_important = ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')")
          .bind(title, detail, author, isImportant, finalizedAt, operation.resource_id, expectedTitle, expectedDetail, expectedAuthor, expectedImportant, expectedUpdatedAt, operation.id),
        env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM news WHERE id = ? AND updated_at = ?)")
          .bind(finalizedAt, JSON.stringify(result), operation.id, operation.resource_id, finalizedAt),
        env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')")
          .bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
      ])
      if (commit.some(statement => statement.meta.changes !== 1)) return failOperation(env, userId, operation.id, "News could not be updated; refresh and create a new proposal", 409)
    }
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  }

  if (operation.operation_type === "submission.status.update") {
    const action = payload.action
    const note = payload.note
    const permission = submissionOperationPermission(action)
    if (!permission || typeof note !== "string" || note.length > 2000 || (action === "request_changes" && !note.trim())) {
      return failOperation(env, userId, operation.id, "Stored submission operation payload is invalid")
    }
    const expectedStatus = expected.status
    const expectedVersion = expected.version
    if (typeof expectedStatus !== "string" || typeof expectedVersion !== "number" || typeof expected.title !== "string") {
      return failOperation(env, userId, operation.id, "Stored submission state is invalid")
    }
    const current = await env.DB.prepare("SELECT id, title, status, version, assigned_role_id, created_by FROM submissions WHERE id = ?")
      .bind(operation.resource_id).first<{ id: string; title: string; status: string; version: number; assigned_role_id: string | null; created_by: string }>()
    if (!current || current.status !== expectedStatus || current.version !== expectedVersion || current.title !== expected.title || current.assigned_role_id !== expected.assigned_role_id || current.created_by !== expected.created_by) {
      return failOperation(env, userId, operation.id, "Submission changed after proposal; review the latest status and create a new proposal", 409)
    }
    const nextStatusByAction: Record<string, string> = { ready_to_submit: "ready_to_submit", start_review: "under_review", request_changes: "changes_requested", complete: "completed", cancel: "cancelled" }
    const nextStatus = nextStatusByAction[action]
    const finalizedAt = new Date().toISOString()
    result = { submission_id: operation.resource_id, title: current.title, action, from_status: current.status, to_status: nextStatus }
    const submissionCommit = await env.DB.batch([
      env.DB.prepare("UPDATE submissions SET status = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ? AND status = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')")
        .bind(nextStatus, finalizedAt, operation.resource_id, expectedVersion, expectedStatus, operation.id),
      env.DB.prepare("INSERT INTO submission_history (id, submission_id, actor_id, action, from_status, to_status, details) SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM submissions WHERE id = ? AND version = ? AND status = ?)")
        .bind(crypto.randomUUID(), operation.resource_id, userId, action, expectedStatus, nextStatus, note ? JSON.stringify({ note }) : null, operation.resource_id, expectedVersion + 1, nextStatus),
      env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM submissions WHERE id = ? AND version = ? AND status = ?)")
        .bind(finalizedAt, JSON.stringify(result), operation.id, operation.resource_id, expectedVersion + 1, nextStatus),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')")
        .bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
    ])
    if (submissionCommit.some(statement => statement.meta.changes !== 1)) {
      return failOperation(env, userId, operation.id, "Submission status could not be updated; refresh and create a new proposal", 409)
    }
    try {
      const roleMembers = current.assigned_role_id
        ? (await env.DB.prepare("SELECT user_id FROM user_roles WHERE role_id = ?").bind(current.assigned_role_id).all<{ user_id: string }>()).results.map(row => row.user_id)
        : []
      const latestSubmitter = await env.DB.prepare("SELECT submitted_by FROM submission_records WHERE submission_id = ? ORDER BY attempt_number DESC LIMIT 1")
        .bind(operation.resource_id).first<{ submitted_by: string }>()
      const recipientUserIds = action === "ready_to_submit"
        ? roleMembers
        : action === "start_review" || action === "request_changes"
          ? (latestSubmitter ? [latestSubmitter.submitted_by] : [])
          : [...new Set([...roleMembers, current.created_by])]
      const eventKeyByAction: Record<string, string> = { ready_to_submit: "submissions.ready_to_submit", start_review: "submissions.review_started", request_changes: "submissions.changes_requested", complete: "submissions.completed", cancel: "submissions.cancelled" }
      const titleByAction: Record<string, string> = { ready_to_submit: "提出物が提出可能になりました", start_review: "提出物の確認が開始されました", request_changes: "提出物に修正依頼がありました", complete: "提出物が完了しました", cancel: "提出物が取り消されました" }
      await createNotificationsForUsers(env, { recipientUserIds, eventKey: eventKeyByAction[action], category: "submissions", title: titleByAction[action], body: current.title, targetUrl: "/submissions/" + operation.resource_id, requiredPermission: "submissions.view", actorUserId: userId, entityType: "submission", entityId: operation.resource_id, dedupeKey: "submissions." + action + ":" + operation.id })
    } catch (notificationError) {
      console.error("Failed to create AI submission notifications:", notificationError)
    }
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  }

  if (operation.operation_type === "minutes.update" || operation.operation_type === "minutes.delete") {
    const expectedFields = ["title", "meeting_at", "location", "attendees", "absentees", "agenda", "discussion", "decisions", "next_meeting_at", "updated_at"]
    if (expectedFields.some(field => !(field in expected))) return failOperation(env, userId, operation.id, "Stored minutes state is invalid")
    const current = await env.DB.prepare("SELECT id, title, meeting_at, location, attendees, absentees, agenda, discussion, decisions, next_meeting_at, updated_at FROM minutes WHERE id = ?")
      .bind(operation.resource_id).first<{ id: string; title: string; meeting_at: string; location: string | null; attendees: string; absentees: string; agenda: string; discussion: string; decisions: string; next_meeting_at: string | null; updated_at: string }>()
    if (!current || current.title !== expected.title || current.meeting_at !== expected.meeting_at || current.location !== expected.location || current.attendees !== expected.attendees || current.absentees !== expected.absentees || current.agenda !== expected.agenda || current.discussion !== expected.discussion || current.decisions !== expected.decisions || current.next_meeting_at !== expected.next_meeting_at || current.updated_at !== expected.updated_at) {
      return failOperation(env, userId, operation.id, "Minutes changed after proposal; review the latest minutes and create a new proposal", 409)
    }
    const finalizedAt = new Date().toISOString()
    if (operation.operation_type === "minutes.delete") {
      if (Object.keys(payload).length !== 0) return failOperation(env, userId, operation.id, "Stored minutes deletion payload is invalid")
      result = { minute_id: operation.resource_id, title: current.title, deleted: true }
      const commit = await env.DB.batch([
        env.DB.prepare("DELETE FROM minutes WHERE id = ? AND title = ? AND meeting_at = ? AND location IS ? AND attendees = ? AND absentees = ? AND agenda = ? AND discussion = ? AND decisions = ? AND next_meeting_at IS ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')")
          .bind(operation.resource_id, expected.title, expected.meeting_at, expected.location, expected.attendees, expected.absentees, expected.agenda, expected.discussion, expected.decisions, expected.next_meeting_at, expected.updated_at, operation.id),
        env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND NOT EXISTS (SELECT 1 FROM minutes WHERE id = ?)")
          .bind(finalizedAt, JSON.stringify(result), operation.id, operation.resource_id),
        env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')")
          .bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
      ])
      if (commit.some(statement => statement.meta.changes !== 1)) return failOperation(env, userId, operation.id, "Minutes could not be deleted; refresh and create a new proposal", 409)
    } else {
      const title = payload.title
      const meetingAt = payload.meeting_at
      const location = payload.location
      const attendees = payload.attendees
      const absentees = payload.absentees
      const agenda = payload.agenda
      const discussion = payload.discussion
      const decisions = payload.decisions
      const nextMeetingAt = payload.next_meeting_at
      if (typeof title !== "string" || !title.trim() || title.length > 200 || typeof meetingAt !== "string" || !Number.isFinite(Date.parse(meetingAt)) ||
          !(location === null || (typeof location === "string" && location.length <= 200)) ||
          typeof attendees !== "string" || attendees.length > 10000 || typeof absentees !== "string" || absentees.length > 10000 ||
          typeof agenda !== "string" || agenda.length > 20000 || typeof discussion !== "string" || discussion.length > 50000 ||
          typeof decisions !== "string" || decisions.length > 20000 ||
          !(nextMeetingAt === null || (typeof nextMeetingAt === "string" && Number.isFinite(Date.parse(nextMeetingAt))))) return failOperation(env, userId, operation.id, "Stored minutes update payload is invalid")
      result = { minute_id: operation.resource_id, title, updated: true }
      const commit = await env.DB.batch([
        env.DB.prepare("UPDATE minutes SET title = ?, meeting_at = ?, location = ?, attendees = ?, absentees = ?, agenda = ?, discussion = ?, decisions = ?, next_meeting_at = ?, updated_at = ? WHERE id = ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')")
          .bind(title, meetingAt, location, attendees, absentees, agenda, discussion, decisions, nextMeetingAt, finalizedAt, operation.resource_id, expected.updated_at, operation.id),
        env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM minutes WHERE id = ? AND updated_at = ?)")
          .bind(finalizedAt, JSON.stringify(result), operation.id, operation.resource_id, finalizedAt),
        env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')")
          .bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
      ])
      if (commit.some(statement => statement.meta.changes !== 1)) return failOperation(env, userId, operation.id, "Minutes could not be updated; refresh and create a new proposal", 409)
    }
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  }

  if (operation.operation_type === "decision.create") {
    const title = payload.title
    const content = payload.content
    const rationale = payload.rationale
    const decidedAt = payload.decided_at
    const decisionMaker = payload.decision_maker
    const meetingName = payload.meeting_name
    if (expected.decision_must_not_exist !== true || typeof title !== "string" || !title.trim() || title.length > 200 || typeof content !== "string" || !content.trim() || content.length > 20000 || typeof decidedAt !== "string" || !Number.isFinite(Date.parse(decidedAt)) ||
        !(rationale === null || (typeof rationale === "string" && rationale.length <= 20000)) ||
        !(decisionMaker === null || (typeof decisionMaker === "string" && decisionMaker.length <= 100)) ||
        !(meetingName === null || (typeof meetingName === "string" && meetingName.length <= 200))) return failOperation(env, userId, operation.id, "Stored decision creation payload is invalid")
    if (!(await hasPermission(env, operation.user_id, "decisions.create"))) return failOperation(env, userId, operation.id, "Proposer no longer has decisions.create permission", 403)
    const existingDecision = await env.DB.prepare("SELECT id FROM decisions WHERE id = ?").bind(operation.resource_id).first<{ id: string }>()
    if (existingDecision) return failOperation(env, userId, operation.id, "Decision ID already exists; create a new proposal", 409)
    const at = new Date().toISOString()
    const decision = { id: operation.resource_id, title, content, rationale, decided_at: decidedAt, decision_maker: decisionMaker, meeting_name: meetingName, minute_id: null, survey_id: null, created_by: operation.user_id, created_at: at, updated_at: at }
    result = { decision_id: operation.resource_id, title, created: true }
    const inserted = await env.DB.batch([
      env.DB.prepare("INSERT INTO decisions (id, title, content, rationale, decided_at, decision_maker, meeting_name, minute_id, survey_id, created_by, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved') AND NOT EXISTS (SELECT 1 FROM decisions WHERE id = ?)")
        .bind(operation.resource_id, title, content, rationale, decidedAt, decisionMaker, meetingName, operation.user_id, at, at, operation.id, operation.resource_id),
      env.DB.prepare("INSERT INTO decision_history (id, decision_id, original_decision_id, actor_id, action, before_data, after_data) SELECT ?, ?, ?, ?, 'created', NULL, ? WHERE EXISTS (SELECT 1 FROM decisions WHERE id = ?) AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')")
        .bind(crypto.randomUUID(), operation.resource_id, operation.resource_id, userId, JSON.stringify(decision), operation.resource_id, operation.id),
      env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM decisions WHERE id = ?)")
        .bind(at, JSON.stringify(result), operation.id, operation.resource_id),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')")
        .bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
    ])
    if (inserted.some((item, index) => item.meta.changes !== 1)) return failOperation(env, userId, operation.id, "Decision could not be created", 409)
    try {
      const users = await env.DB.prepare("SELECT id FROM users").all<{ id: string }>()
      const eligible = await Promise.all(users.results.map(async user => ({ id: user.id, allowed: await hasPermission(env, user.id, "decisions.view") })))
      await createNotificationsForUsers(env, { recipientUserIds: eligible.filter(user => user.allowed).map(user => user.id), eventKey: "decisions.created", category: "decisions", title: "新しい意思決定が登録されました", body: title, targetUrl: "/decisions?open=" + encodeURIComponent(operation.resource_id), requiredPermission: "decisions.view", actorUserId: operation.user_id, entityType: "decision", entityId: operation.resource_id, dedupeKey: "decisions.created:" + operation.resource_id })
    } catch (notificationError) { console.error("Failed to create AI decision notifications:", notificationError) }
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  }

  if (operation.operation_type === "decision.update" || operation.operation_type === "decision.delete") {
    const expectedId = expected.id
    const expectedTitle = expected.title
    const expectedContent = expected.content
    const expectedRationale = expected.rationale
    const expectedDecidedAt = expected.decided_at
    const expectedDecisionMaker = expected.decision_maker
    const expectedMeetingName = expected.meeting_name
    const expectedMinuteId = expected.minute_id
    const expectedSurveyId = expected.survey_id
    const expectedCreatedBy = expected.created_by
    const expectedCreatedAt = expected.created_at
    const expectedUpdatedAt = expected.updated_at
    if (expectedId !== operation.resource_id || typeof expectedTitle !== "string" || typeof expectedContent !== "string" || !(expectedRationale === null || typeof expectedRationale === "string") || typeof expectedDecidedAt !== "string" || !(expectedDecisionMaker === null || typeof expectedDecisionMaker === "string") || !(expectedMeetingName === null || typeof expectedMeetingName === "string") || !(expectedMinuteId === null || typeof expectedMinuteId === "string") || !(expectedSurveyId === null || typeof expectedSurveyId === "string") || typeof expectedCreatedBy !== "string" || typeof expectedCreatedAt !== "string" || typeof expectedUpdatedAt !== "string") return failOperation(env, userId, operation.id, "Stored decision state is invalid")
    const current = await env.DB.prepare("SELECT id, title, content, rationale, decided_at, decision_maker, meeting_name, minute_id, survey_id, created_by, created_at, updated_at FROM decisions WHERE id = ?").bind(operation.resource_id).first<{ id: string; title: string; content: string; rationale: string | null; decided_at: string; decision_maker: string | null; meeting_name: string | null; minute_id: string | null; survey_id: string | null; created_by: string; created_at: string; updated_at: string }>()
    const currentTaskLinks = await env.DB.prepare("SELECT task_id FROM decision_tasks WHERE decision_id = ? ORDER BY task_id").bind(operation.resource_id).all<{ task_id: string }>()
    const currentFileLinks = await env.DB.prepare("SELECT file_id FROM decision_files WHERE decision_id = ? ORDER BY file_id").bind(operation.resource_id).all<{ file_id: string }>()
    const expectedTaskIds = expected.task_ids
    const expectedFileIds = expected.file_ids
    if (!Array.isArray(expectedTaskIds) || !expectedTaskIds.every(id => typeof id === "string") || !Array.isArray(expectedFileIds) || !expectedFileIds.every(id => typeof id === "string") || !current || JSON.stringify(currentTaskLinks.results.map(item => item.task_id)) !== JSON.stringify(expectedTaskIds) || JSON.stringify(currentFileLinks.results.map(item => item.file_id)) !== JSON.stringify(expectedFileIds) || current.title !== expectedTitle || current.content !== expectedContent || current.rationale !== expectedRationale || current.decided_at !== expectedDecidedAt || current.decision_maker !== expectedDecisionMaker || current.meeting_name !== expectedMeetingName || current.minute_id !== expectedMinuteId || current.survey_id !== expectedSurveyId || current.created_by !== expectedCreatedBy || current.created_at !== expectedCreatedAt || current.updated_at !== expectedUpdatedAt) return failOperation(env, userId, operation.id, "Decision changed after proposal; review the latest decision and create a new proposal", 409)
    const at = new Date().toISOString()
    if (operation.operation_type === "decision.update") {
      const title = payload.title
      const content = payload.content
      const rationale = payload.rationale
      const decidedAt = payload.decided_at
      const decisionMaker = payload.decision_maker
      const meetingName = payload.meeting_name
      const minuteId = payload.minute_id
      const surveyId = payload.survey_id
      const targetTaskIds = payload.task_ids
      const targetFileIds = payload.file_ids
      if (typeof title !== "string" || !title.trim() || title.length > 200 || typeof content !== "string" || !content.trim() || content.length > 20000 || !(rationale === null || (typeof rationale === "string" && rationale.length <= 20000)) || typeof decidedAt !== "string" || !Number.isFinite(Date.parse(decidedAt)) || !(decisionMaker === null || (typeof decisionMaker === "string" && decisionMaker.length <= 100)) || !(meetingName === null || (typeof meetingName === "string" && meetingName.length <= 200)) || !(minuteId === null || typeof minuteId === "string") || !(surveyId === null || typeof surveyId === "string") || !Array.isArray(targetTaskIds) || !targetTaskIds.every(id => typeof id === "string") || new Set(targetTaskIds).size !== targetTaskIds.length || !Array.isArray(targetFileIds) || !targetFileIds.every(id => typeof id === "string") || new Set(targetFileIds).size !== targetFileIds.length) return failOperation(env, userId, operation.id, "Stored decision update payload is invalid")
      if (minuteId !== expectedMinuteId && minuteId !== null && !(await hasPermission(env, operation.user_id, "minutes.view"))) return failOperation(env, userId, operation.id, "Proposer no longer has minutes.view permission", 403)
      if (minuteId !== null) { const exists = await env.DB.prepare("SELECT id FROM minutes WHERE id = ?").bind(minuteId).first(); if (!exists) return failOperation(env, userId, operation.id, "Linked minute is no longer available", 409) }
      if (surveyId !== null) { const exists = await env.DB.prepare("SELECT id FROM surveys WHERE id = ?").bind(surveyId).first(); if (!exists) return failOperation(env, userId, operation.id, "Linked survey is no longer available", 409) }
      if (targetTaskIds.length) { const rows = await env.DB.prepare("SELECT id FROM tasks WHERE id IN (" + targetTaskIds.map(() => "?").join(",") + ")").bind(...targetTaskIds).all<{ id: string }>(); if (rows.results.length !== targetTaskIds.length) return failOperation(env, userId, operation.id, "One or more linked tasks are no longer available", 409) }
      const newlyLinkedFileIds = targetFileIds.filter(fileId => !expectedFileIds.includes(fileId)); if (newlyLinkedFileIds.length) { const rows = await env.DB.prepare("SELECT id FROM files WHERE id IN (" + newlyLinkedFileIds.map(() => "?").join(",") + ") AND archived_at IS NULL AND (access_scope = 'all' OR uploaded_by = ? OR EXISTS (SELECT 1 FROM file_user_access fua WHERE fua.file_id = files.id AND fua.user_id = ?))").bind(...newlyLinkedFileIds, operation.user_id, operation.user_id).all<{ id: string }>(); if (rows.results.length !== newlyLinkedFileIds.length) return failOperation(env, userId, operation.id, "One or more linked files are no longer available", 409) }
      if (surveyId !== expectedSurveyId && surveyId !== null && !(await hasPermission(env, operation.user_id, "surveys.view"))) return failOperation(env, userId, operation.id, "Proposer no longer has surveys.view permission", 403)
      if (JSON.stringify(targetTaskIds) !== JSON.stringify(expectedTaskIds) && !(await hasPermission(env, operation.user_id, "tasks.view"))) return failOperation(env, userId, operation.id, "Proposer no longer has tasks.view permission", 403)
      if (JSON.stringify(targetFileIds) !== JSON.stringify(expectedFileIds) && !(await hasPermission(env, operation.user_id, "files.view"))) return failOperation(env, userId, operation.id, "Proposer no longer has files.view permission", 403)
      const updated = { ...current, title, content, rationale, decided_at: decidedAt, decision_maker: decisionMaker, meeting_name: meetingName, minute_id: minuteId, survey_id: surveyId, task_ids: targetTaskIds, file_ids: targetFileIds, updated_at: at }
      const beforeWithLinks = { ...current, task_ids: expectedTaskIds, file_ids: expectedFileIds }
      result = { decision_id: operation.resource_id, title, updated: true, task_ids: targetTaskIds, file_ids: targetFileIds, minute_id: minuteId, survey_id: surveyId }
      const statements: D1PreparedStatement[] = [
        env.DB.prepare("UPDATE decisions SET title = ?, content = ?, rationale = ?, decided_at = ?, decision_maker = ?, meeting_name = ?, minute_id = ?, survey_id = ?, updated_at = ? WHERE id = ? AND title = ? AND content = ? AND rationale IS ? AND decided_at = ? AND decision_maker IS ? AND meeting_name IS ? AND minute_id IS ? AND survey_id IS ? AND created_by = ? AND created_at = ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(title, content, rationale, decidedAt, decisionMaker, meetingName, minuteId, surveyId, at, operation.resource_id, expectedTitle, expectedContent, expectedRationale, expectedDecidedAt, expectedDecisionMaker, expectedMeetingName, expectedMinuteId, expectedSurveyId, expectedCreatedBy, expectedCreatedAt, expectedUpdatedAt, operation.id),
        env.DB.prepare("DELETE FROM decision_tasks WHERE decision_id = ? AND EXISTS (SELECT 1 FROM decisions WHERE id = ? AND updated_at = ?)").bind(operation.resource_id, operation.resource_id, at),
        ...targetTaskIds.map(taskId => env.DB.prepare("INSERT INTO decision_tasks (decision_id, task_id) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM decisions WHERE id = ? AND updated_at = ?)").bind(operation.resource_id, taskId, operation.resource_id, at)),
        env.DB.prepare("DELETE FROM decision_files WHERE decision_id = ? AND EXISTS (SELECT 1 FROM decisions WHERE id = ? AND updated_at = ?)").bind(operation.resource_id, operation.resource_id, at),
        ...targetFileIds.map(fileId => env.DB.prepare("INSERT INTO decision_files (decision_id, file_id) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM decisions WHERE id = ? AND updated_at = ?)").bind(operation.resource_id, fileId, operation.resource_id, at)),
        env.DB.prepare("INSERT INTO decision_history (id, decision_id, original_decision_id, actor_id, action, before_data, after_data) SELECT ?, ?, ?, ?, 'updated', ?, ? WHERE EXISTS (SELECT 1 FROM decisions WHERE id = ? AND updated_at = ?) AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(crypto.randomUUID(), operation.resource_id, operation.resource_id, userId, JSON.stringify(beforeWithLinks), JSON.stringify(updated), operation.resource_id, at, operation.id),
        env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM decisions WHERE id = ? AND updated_at = ?)").bind(at, JSON.stringify(result), operation.id, operation.resource_id, at),
        env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')").bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
      ]
      const commit = await env.DB.batch(statements)
      const taskDeleteIndex = 1
      const taskInsertStart = 2
      const fileDeleteIndex = taskInsertStart + targetTaskIds.length
      const fileInsertStart = fileDeleteIndex + 1
      const historyIndex = fileInsertStart + targetFileIds.length
      if (commit[0]?.meta.changes !== 1 || commit[taskDeleteIndex]?.meta.changes !== expectedTaskIds.length || commit.slice(taskInsertStart, fileDeleteIndex).some(item => item.meta.changes !== 1) || commit[fileDeleteIndex]?.meta.changes !== expectedFileIds.length || commit.slice(fileInsertStart, historyIndex).some(item => item.meta.changes !== 1) || commit[historyIndex]?.meta.changes !== 1 || commit[historyIndex + 1]?.meta.changes !== 1 || commit[historyIndex + 2]?.meta.changes !== 1) return failOperation(env, userId, operation.id, "Decision could not be updated", 409)
    } else {
      result = { decision_id: operation.resource_id, title: current.title, deleted: true }
      const commit = await env.DB.batch([
        env.DB.prepare("INSERT INTO decision_history (id, decision_id, original_decision_id, actor_id, action, before_data, after_data) SELECT ?, ?, ?, ?, 'deleted', ?, NULL WHERE EXISTS (SELECT 1 FROM decisions WHERE id = ? AND updated_at = ?) AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(crypto.randomUUID(), operation.resource_id, operation.resource_id, userId, JSON.stringify({ ...current, task_ids: expectedTaskIds, file_ids: expectedFileIds }), operation.resource_id, expectedUpdatedAt, operation.id),
        env.DB.prepare("DELETE FROM decisions WHERE id = ? AND title = ? AND content = ? AND rationale IS ? AND decided_at = ? AND decision_maker IS ? AND meeting_name IS ? AND minute_id IS ? AND survey_id IS ? AND created_by = ? AND created_at = ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(operation.resource_id, expectedTitle, expectedContent, expectedRationale, expectedDecidedAt, expectedDecisionMaker, expectedMeetingName, expectedMinuteId, expectedSurveyId, expectedCreatedBy, expectedCreatedAt, expectedUpdatedAt, operation.id),
        env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND NOT EXISTS (SELECT 1 FROM decisions WHERE id = ?)").bind(at, JSON.stringify(result), operation.id, operation.resource_id),
        env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')").bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
      ])
      if (commit.some(item => item.meta.changes !== 1)) return failOperation(env, userId, operation.id, "Decision could not be deleted", 409)
    }
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  }

  if (operation.operation_type === "file.move") {
    if (typeof payload.folder_id !== "string" || !payload.folder_id || typeof payload.folder_name !== "string" || typeof expected.original_name !== "string" || typeof expected.object_key !== "string" || typeof expected.created_at !== "string" || typeof expected.uploaded_by !== "string" || typeof expected.access_scope !== "string" || !(expected.folder_id === null || typeof expected.folder_id === "string") || expected.archived_at !== null || expected.receipt_links !== 0 || expected.task_links !== 0 || expected.decision_links !== 0 || expected.submission_links !== 0) return failOperation(env, userId, operation.id, "Stored file move state is invalid")
    if (!(await hasPermission(env, operation.user_id, "files.view")) || !(await hasPermission(env, operation.user_id, "files.move")) || !(await hasPermission(env, userId, "files.view"))) return failOperation(env, userId, operation.id, "Proposer or approver no longer has required file permissions", 403)
    const current = await env.DB.prepare("SELECT f.id, f.original_name, f.object_key, f.category, f.uploaded_by, f.created_at, f.archived_at, f.size, f.access_scope, f.folder_id, (SELECT COUNT(*) FROM receipt_files rf WHERE rf.file_id = f.id) AS receipt_links, (SELECT COUNT(*) FROM task_files tf WHERE tf.file_id = f.id) AS task_links, (SELECT COUNT(*) FROM decision_files df WHERE df.file_id = f.id) AS decision_links, (SELECT COUNT(*) FROM submission_record_files sf WHERE sf.file_id = f.id) AS submission_links FROM files f WHERE f.id = ? AND (f.access_scope = 'all' OR f.uploaded_by = ? OR EXISTS (SELECT 1 FROM file_user_access fua WHERE fua.file_id = f.id AND fua.user_id = ?)) AND (f.access_scope = 'all' OR f.uploaded_by = ? OR EXISTS (SELECT 1 FROM file_user_access fua2 WHERE fua2.file_id = f.id AND fua2.user_id = ?))").bind(operation.resource_id, operation.user_id, operation.user_id, userId, userId).first<{ id: string; original_name: string; object_key: string; category: string; uploaded_by: string; created_at: string; archived_at: string | null; size: number; access_scope: string; folder_id: string | null; receipt_links: number; task_links: number; decision_links: number; submission_links: number }>()
    const folder = await env.DB.prepare("SELECT id, name FROM file_folders WHERE id = ? LIMIT 1").bind(payload.folder_id).first<{ id: string; name: string }>()
    if (!current || !folder || folder.name !== payload.folder_name || current.original_name !== expected.original_name || current.object_key !== expected.object_key || current.category !== expected.category || current.uploaded_by !== expected.uploaded_by || current.created_at !== expected.created_at || current.archived_at !== null || current.size !== expected.size || current.access_scope !== expected.access_scope || current.folder_id !== expected.folder_id || current.receipt_links !== 0 || current.task_links !== 0 || current.decision_links !== 0 || current.submission_links !== 0 || current.folder_id === folder.id) return failOperation(env, userId, operation.id, "File or destination folder changed; review and create a new proposal", 409)
    const at = new Date().toISOString()
    result = { file_id: current.id, file_name: current.original_name, folder_id: folder.id, folder_name: folder.name, moved: true }
    const commit = await env.DB.batch([
      env.DB.prepare("UPDATE files SET folder_id = ? WHERE id = ? AND folder_id IS ? AND original_name = ? AND object_key = ? AND archived_at IS NULL AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(folder.id, current.id, current.folder_id, current.original_name, current.object_key, operation.id),
      env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM files WHERE id = ? AND folder_id = ?)").bind(at, JSON.stringify(result), operation.id, current.id, folder.id),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')").bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
    ])
    if (commit.some(item => item.meta.changes !== 1)) return failOperation(env, userId, operation.id, "File move failed; refresh and create a new proposal", 409)
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  }

  if (operation.operation_type === "file.rename") {
    const targetName = typeof payload.target_name === "string" ? payload.target_name.trim() : ""
    if (!targetName || targetName.length > 255 || targetName === "." || targetName === ".." || /[\u0000-\u001f\u007f/\\]/.test(targetName) || typeof expected.original_name !== "string" || typeof expected.object_key !== "string" || typeof expected.created_at !== "string" || typeof expected.uploaded_by !== "string" || typeof expected.access_scope !== "string" || !(expected.folder_id === null || typeof expected.folder_id === "string") || expected.archived_at !== null || expected.receipt_links !== 0 || expected.task_links !== 0 || expected.decision_links !== 0 || expected.submission_links !== 0) return failOperation(env, userId, operation.id, "Stored file rename state is invalid")
    const currentExtension = expected.original_name.match(/\.([a-zA-Z0-9]{1,10})$/)?.[1]?.toLowerCase() ?? ""
    const targetExtension = targetName.match(/\.([a-zA-Z0-9]{1,10})$/)?.[1]?.toLowerCase() ?? ""
    if (currentExtension !== targetExtension) return failOperation(env, userId, operation.id, "File extension cannot be changed")
    if (!(await hasPermission(env, operation.user_id, "files.view")) || !(await hasPermission(env, operation.user_id, "files.move")) || !(await hasPermission(env, userId, "files.view"))) return failOperation(env, userId, operation.id, "Proposer or approver no longer has required file permissions", 403)
    const current = await env.DB.prepare("SELECT f.id, f.original_name, f.object_key, f.category, f.uploaded_by, f.created_at, f.archived_at, f.size, f.access_scope, f.folder_id, f.ai_search_item_id, (SELECT COUNT(*) FROM receipt_files rf WHERE rf.file_id = f.id) AS receipt_links, (SELECT COUNT(*) FROM task_files tf WHERE tf.file_id = f.id) AS task_links, (SELECT COUNT(*) FROM decision_files df WHERE df.file_id = f.id) AS decision_links, (SELECT COUNT(*) FROM submission_record_files sf WHERE sf.file_id = f.id) AS submission_links FROM files f WHERE f.id = ? AND (f.access_scope = 'all' OR f.uploaded_by = ? OR EXISTS (SELECT 1 FROM file_user_access fua WHERE fua.file_id = f.id AND fua.user_id = ?)) AND (f.access_scope = 'all' OR f.uploaded_by = ? OR EXISTS (SELECT 1 FROM file_user_access fua2 WHERE fua2.file_id = f.id AND fua2.user_id = ?))").bind(operation.resource_id, operation.user_id, operation.user_id, userId, userId).first<{ id: string; original_name: string; object_key: string; category: string; uploaded_by: string; created_at: string; archived_at: string | null; size: number; access_scope: string; folder_id: string | null; ai_search_item_id: string | null; receipt_links: number; task_links: number; decision_links: number; submission_links: number }>()
    if (!current || current.original_name !== expected.original_name || current.object_key !== expected.object_key || current.category !== expected.category || current.uploaded_by !== expected.uploaded_by || current.created_at !== expected.created_at || current.archived_at !== null || current.size !== expected.size || current.access_scope !== expected.access_scope || current.folder_id !== expected.folder_id || current.ai_search_item_id !== expected.ai_search_item_id || current.receipt_links !== 0 || current.task_links !== 0 || current.decision_links !== 0 || current.submission_links !== 0) return failOperation(env, userId, operation.id, "File changed or gained linked records; review it and create a new proposal", 409)
    const at = new Date().toISOString()
    result = { file_id: current.id, previous_name: current.original_name, file_name: targetName, renamed: true }
    const commit = await env.DB.batch([
      env.DB.prepare("UPDATE files SET original_name = ?, ai_status = CASE WHEN ai_search_item_id IS NOT NULL THEN 'pending' ELSE ai_status END, ai_error = NULL WHERE id = ? AND original_name = ? AND object_key = ? AND created_at = ? AND archived_at IS NULL AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(targetName, current.id, current.original_name, current.object_key, current.created_at, operation.id),
      env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM files WHERE id = ? AND original_name = ?)").bind(at, JSON.stringify(result), operation.id, current.id, targetName),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')").bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
    ])
    if (commit.some(item => item.meta.changes !== 1)) return failOperation(env, userId, operation.id, "File rename failed; refresh and create a new proposal", 409)
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  }

  if (operation.operation_type === "file.archive" || operation.operation_type === "file.restore") {
    const action = operation.operation_type === "file.archive" ? "archive" : "restore"
    const permission = action === "archive" ? "files.archive" : "files.restore"
    if (payload.action !== action || Object.keys(expected).length === 0 || typeof expected.original_name !== "string" || typeof expected.object_key !== "string" || typeof expected.uploaded_by !== "string" || typeof expected.created_at !== "string" || typeof expected.size !== "number" || typeof expected.access_scope !== "string" || !(expected.archived_at === null || typeof expected.archived_at === "string") || expected.receipt_links !== 0 || expected.task_links !== 0 || expected.decision_links !== 0 || expected.submission_links !== 0) return failOperation(env, userId, operation.id, "Stored file operation state is invalid")
    if (!(await hasPermission(env, operation.user_id, "files.view")) || !(await hasPermission(env, operation.user_id, permission)) || !(await hasPermission(env, userId, "files.view"))) return failOperation(env, userId, operation.id, "Proposer or approver no longer has required file permissions", 403)
    const current = await env.DB.prepare("SELECT f.id, f.original_name, f.object_key, f.category, f.uploaded_by, f.created_at, f.archived_at, f.size, f.access_scope, (SELECT COUNT(*) FROM receipt_files rf WHERE rf.file_id = f.id) AS receipt_links, (SELECT COUNT(*) FROM task_files tf WHERE tf.file_id = f.id) AS task_links, (SELECT COUNT(*) FROM decision_files df WHERE df.file_id = f.id) AS decision_links, (SELECT COUNT(*) FROM submission_record_files sf WHERE sf.file_id = f.id) AS submission_links FROM files f WHERE f.id = ? AND (f.access_scope = 'all' OR f.uploaded_by = ? OR EXISTS (SELECT 1 FROM file_user_access fua WHERE fua.file_id = f.id AND fua.user_id = ?)) AND (f.access_scope = 'all' OR f.uploaded_by = ? OR EXISTS (SELECT 1 FROM file_user_access fua2 WHERE fua2.file_id = f.id AND fua2.user_id = ?))").bind(operation.resource_id, operation.user_id, operation.user_id, userId, userId).first<{ id: string; original_name: string; object_key: string; category: string; uploaded_by: string; created_at: string; archived_at: string | null; size: number; access_scope: string; receipt_links: number; task_links: number; decision_links: number; submission_links: number }>()
    if (!current || current.original_name !== expected.original_name || current.object_key !== expected.object_key || current.category !== expected.category || current.uploaded_by !== expected.uploaded_by || current.created_at !== expected.created_at || current.size !== expected.size || current.access_scope !== expected.access_scope || current.archived_at !== expected.archived_at || current.receipt_links !== 0 || current.task_links !== 0 || current.decision_links !== 0 || current.submission_links !== 0 || (action === "archive" && current.archived_at) || (action === "restore" && !current.archived_at)) return failOperation(env, userId, operation.id, "File changed or gained linked records; review it and create a new proposal", 409)
    const at = new Date().toISOString()
    result = { file_id: current.id, file_name: current.original_name, action }
    const commit = await env.DB.batch([
      action === "archive"
        ? env.DB.prepare("UPDATE files SET archived_at = ?, archived_by = ? WHERE id = ? AND archived_at IS NULL AND original_name = ? AND object_key = ? AND created_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(at, userId, current.id, current.original_name, current.object_key, current.created_at, operation.id)
        : env.DB.prepare("UPDATE files SET archived_at = NULL, archived_by = NULL WHERE id = ? AND archived_at IS ? AND original_name = ? AND object_key = ? AND created_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(current.id, current.archived_at, current.original_name, current.object_key, current.created_at, operation.id),
      env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM files WHERE id = ? AND " + (action === "archive" ? "archived_at = ?" : "archived_at IS NULL") + ")").bind(...(action === "archive" ? [at, JSON.stringify(result), operation.id, current.id, at] : [at, JSON.stringify(result), operation.id, current.id])),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')").bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
    ])
    if (commit.some(item => item.meta.changes !== 1)) return failOperation(env, userId, operation.id, "File archive or restore failed; refresh and create a new proposal", 409)
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  }

  if (operation.operation_type === "survey.update") {
    const targetTitle = payload.target_title
    const targetDescription = payload.target_description
    const targetAnonymous = payload.target_is_anonymous
    const targetStartsAt = payload.target_starts_at
    const targetDeadlineAt = payload.target_deadline_at
    if (typeof expected.title !== "string" || !(expected.description === null || typeof expected.description === "string") || typeof expected.response_type !== "string" || typeof expected.is_anonymous !== "number" || typeof expected.status !== "string" || expected.status === "closed" || !(expected.starts_at === null || typeof expected.starts_at === "string") || !(expected.deadline_at === null || typeof expected.deadline_at === "string") || typeof expected.updated_at !== "string" || typeof expected.response_count !== "number" || typeof expected.participation_count !== "number" || typeof expected.decision_link_count !== "number" || typeof targetTitle !== "string" || !targetTitle.trim() || targetTitle.length > 200 || !(targetDescription === null || (typeof targetDescription === "string" && targetDescription.length <= 2000)) || typeof targetAnonymous !== "boolean" || !isValidDeadline(targetStartsAt) || !isValidDeadline(targetDeadlineAt) || (targetStartsAt && targetDeadlineAt && Date.parse(targetStartsAt) > Date.parse(targetDeadlineAt))) return failOperation(env, userId, operation.id, "Stored survey update state is invalid")
    if (!(await hasPermission(env, operation.user_id, "surveys.view")) || !(await hasPermission(env, operation.user_id, "surveys.edit")) || !(await hasPermission(env, userId, "surveys.view"))) return failOperation(env, userId, operation.id, "Proposer or approver no longer has required survey permissions", 403)
    const current = await env.DB.prepare("SELECT id, title, description, response_type, is_anonymous, status, starts_at, deadline_at, updated_at, (SELECT COUNT(*) FROM survey_responses sr WHERE sr.survey_id = surveys.id) AS response_count, (SELECT COUNT(*) FROM survey_participation sp WHERE sp.survey_id = surveys.id) AS participation_count, (SELECT COUNT(*) FROM decisions d WHERE d.survey_id = surveys.id) AS decision_link_count FROM surveys WHERE id = ?").bind(operation.resource_id).first<{ id: string; title: string; description: string | null; response_type: string; is_anonymous: number; status: string; starts_at: string | null; deadline_at: string | null; updated_at: string; response_count: number; participation_count: number; decision_link_count: number }>()
    if (!current || current.title !== expected.title || current.description !== expected.description || current.response_type !== expected.response_type || current.is_anonymous !== expected.is_anonymous || current.status !== expected.status || current.starts_at !== expected.starts_at || current.deadline_at !== expected.deadline_at || current.updated_at !== expected.updated_at || current.response_count !== expected.response_count || current.participation_count !== expected.participation_count || current.decision_link_count !== expected.decision_link_count || current.status === "closed") return failOperation(env, userId, operation.id, "Survey changed or received responses; review the latest survey and create a new proposal", 409)
    const at = new Date().toISOString()
    result = { survey_id: current.id, previous_title: current.title, title: targetTitle, updated: true }
    const commit = await env.DB.batch([
      env.DB.prepare("UPDATE surveys SET title = ?, description = ?, is_anonymous = ?, starts_at = ?, deadline_at = ?, updated_at = ? WHERE id = ? AND updated_at = ? AND title = ? AND description IS ? AND response_type = ? AND is_anonymous = ? AND status = ? AND starts_at IS ? AND deadline_at IS ? AND (SELECT COUNT(*) FROM survey_responses sr WHERE sr.survey_id = surveys.id) = ? AND (SELECT COUNT(*) FROM survey_participation sp WHERE sp.survey_id = surveys.id) = ? AND (SELECT COUNT(*) FROM decisions d WHERE d.survey_id = surveys.id) = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(targetTitle, targetDescription, targetAnonymous ? 1 : 0, targetStartsAt, targetDeadlineAt, at, current.id, current.updated_at, current.title, current.description, current.response_type, current.is_anonymous, current.status, current.starts_at, current.deadline_at, current.response_count, current.participation_count, current.decision_link_count, operation.id),
      env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM surveys WHERE id = ? AND updated_at = ?)").bind(at, JSON.stringify(result), operation.id, current.id, at),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')").bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
    ])
    if (commit.some(item => item.meta.changes !== 1)) return failOperation(env, userId, operation.id, "Survey update failed; refresh and create a new proposal", 409)
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  }

  if (operation.operation_type === "survey.delete") {
    if (Object.keys(payload).length !== 0 || typeof expected.title !== "string" || expected.status !== "draft" || typeof expected.updated_at !== "string" || expected.response_count !== 0 || expected.participation_count !== 0 || expected.decision_link_count !== 0) return failOperation(env, userId, operation.id, "Stored survey deletion state is invalid")
    const current = await env.DB.prepare("SELECT id, title, status, updated_at, (SELECT COUNT(*) FROM survey_responses sr WHERE sr.survey_id = surveys.id) AS response_count, (SELECT COUNT(*) FROM survey_participation sp WHERE sp.survey_id = surveys.id) AS participation_count, (SELECT COUNT(*) FROM decisions d WHERE d.survey_id = surveys.id) AS decision_link_count FROM surveys WHERE id = ?").bind(operation.resource_id).first<{ id: string; title: string; status: string; updated_at: string; response_count: number; participation_count: number; decision_link_count: number }>()
    if (!current || current.title !== expected.title || current.status !== "draft" || current.updated_at !== expected.updated_at || current.response_count !== 0 || current.participation_count !== 0 || current.decision_link_count !== 0) return failOperation(env, userId, operation.id, "Survey changed or has responses; review the latest survey and create a new proposal", 409)
    const at = new Date().toISOString()
    result = { survey_id: current.id, title: current.title, deleted: true }
    const commit = await env.DB.batch([
      env.DB.prepare("DELETE FROM surveys WHERE id = ? AND title = ? AND status = 'draft' AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM survey_responses WHERE survey_id = surveys.id) AND NOT EXISTS (SELECT 1 FROM survey_participation WHERE survey_id = surveys.id) AND NOT EXISTS (SELECT 1 FROM decisions WHERE survey_id = surveys.id) AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(current.id, current.title, current.updated_at, operation.id),
      env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND NOT EXISTS (SELECT 1 FROM surveys WHERE id = ?)").bind(at, JSON.stringify(result), operation.id, current.id),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')").bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
    ])
    if (commit.some(item => item.meta.changes !== 1)) return failOperation(env, userId, operation.id, "Survey could not be deleted; refresh and create a new proposal", 409)
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  }

  if (operation.operation_type === "survey.create") {
    const title = payload.title
    const description = payload.description
    const responseType = payload.response_type
    const anonymous = payload.is_anonymous
    const startsAt = payload.starts_at
    const deadlineAt = payload.deadline_at
    const options = payload.options
    if (Object.keys(expected).length !== 0 || typeof title !== "string" || !title.trim() || title.length > 200 || !(description === null || (typeof description === "string" && description.length <= 2000)) || !["single_choice", "multiple_choice", "free_text"].includes(String(responseType)) || typeof anonymous !== "boolean" || !(startsAt === null || (typeof startsAt === "string" && Number.isFinite(Date.parse(startsAt)))) || !(deadlineAt === null || (typeof deadlineAt === "string" && Number.isFinite(Date.parse(deadlineAt)))) || (typeof startsAt === "string" && typeof deadlineAt === "string" && Date.parse(startsAt) > Date.parse(deadlineAt)) || !Array.isArray(options) || !options.every(option => typeof option === "string" && option.trim() && option.length <= 200) || new Set(options).size !== options.length || (responseType === "free_text" ? options.length !== 0 : options.length < 2)) return failOperation(env, userId, operation.id, "Stored survey creation payload is invalid")
    const at = new Date().toISOString()
    result = { survey_id: operation.resource_id, title, status: "draft", response_type: responseType, options_count: options.length }
    const statements: D1PreparedStatement[] = [
      env.DB.prepare("INSERT INTO surveys (id, title, description, response_type, is_anonymous, status, starts_at, deadline_at, created_by, created_at, updated_at) SELECT ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(operation.resource_id, title, description, responseType, anonymous ? 1 : 0, startsAt, deadlineAt, operation.user_id, at, at, operation.id),
    ]
    for (let index = 0; index < options.length; index++) statements.push(env.DB.prepare("INSERT INTO survey_options (id, survey_id, label, sort_order) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM surveys WHERE id = ?) AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(crypto.randomUUID(), operation.resource_id, options[index], index, operation.resource_id, operation.id))
    statements.push(env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM surveys WHERE id = ?)").bind(at, JSON.stringify(result), operation.id, operation.resource_id))
    statements.push(env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')").bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id))
    const commit = await env.DB.batch(statements)
    if (commit[0]?.meta.changes !== 1 || commit.slice(1, 1 + options.length).some(item => item.meta.changes !== 1) || commit[commit.length - 2]?.meta.changes !== 1 || commit[commit.length - 1]?.meta.changes !== 1) return failOperation(env, userId, operation.id, "Survey could not be created", 409)
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  }

  if (operation.operation_type === "minutes.create") {
    const title = payload.title
    const meetingAt = payload.meeting_at
    const location = payload.location
    const attendees = payload.attendees
    const absentees = payload.absentees
    const agenda = payload.agenda
    const discussion = payload.discussion
    const decisions = payload.decisions
    const nextMeetingAt = payload.next_meeting_at
    if (typeof title !== "string" || !title.trim() || title.length > 200 ||
        typeof meetingAt !== "string" || !Number.isFinite(Date.parse(meetingAt)) ||
        !(location === null || (typeof location === "string" && location.length <= 200)) ||
        typeof attendees !== "string" || attendees.length > 10000 || typeof absentees !== "string" || absentees.length > 10000 ||
        typeof agenda !== "string" || agenda.length > 20000 || typeof discussion !== "string" || discussion.length > 50000 ||
        typeof decisions !== "string" || decisions.length > 20000 ||
        !(nextMeetingAt === null || (typeof nextMeetingAt === "string" && Number.isFinite(Date.parse(nextMeetingAt)))) ||
        expected.minute_must_not_exist !== true) {
      return failOperation(env, userId, operation.id, "Stored minutes creation payload is invalid")
    }
    if (!(await hasPermission(env, operation.user_id, "minutes.create"))) {
      return failOperation(env, userId, operation.id, "Proposer no longer has minutes.create permission", 403)
    }
    const existingMinute = await env.DB.prepare("SELECT id FROM minutes WHERE id = ?").bind(operation.resource_id).first<{ id: string }>()
    if (existingMinute) return failOperation(env, userId, operation.id, "Minute ID already exists; create a new proposal", 409)
    const finalizedAt = new Date().toISOString()
    result = { minute_id: operation.resource_id, title, meeting_at: meetingAt }
    const minuteCommit = await env.DB.batch([
      env.DB.prepare("INSERT INTO minutes (id, title, meeting_at, location, attendees, absentees, agenda, discussion, decisions, next_meeting_at, created_by, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved') AND NOT EXISTS (SELECT 1 FROM minutes WHERE id = ?)")
        .bind(operation.resource_id, title, meetingAt, location, attendees, absentees, agenda, discussion, decisions, nextMeetingAt, operation.user_id, finalizedAt, finalizedAt, operation.id, operation.resource_id),
      env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM minutes WHERE id = ? AND created_by = ?)")
        .bind(finalizedAt, JSON.stringify(result), operation.id, operation.resource_id, operation.user_id),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')")
        .bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
    ])
    if (minuteCommit[0]?.meta.changes !== 1 || minuteCommit[1]?.meta.changes !== 1 || minuteCommit[2]?.meta.changes !== 1) {
      return failOperation(env, userId, operation.id, "Minutes could not be created; refresh and create a new proposal", 409)
    }
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  }

  if (operation.operation_type === "news.create") {
    const title = payload.title
    const detail = payload.detail
    const author = payload.author
    const isImportant = payload.is_important
    if (typeof title !== "string" || !title.trim() || title.length > 100 ||
        typeof detail !== "string" || !detail.trim() || detail.length > 10000 ||
        typeof author !== "string" || !author.trim() || author.length > 100 ||
        (isImportant !== 0 && isImportant !== 1) ||
        expected.news_must_not_exist !== true) {
      return failOperation(env, userId, operation.id, "Stored news creation payload is invalid")
    }
    const existingNews = await env.DB.prepare("SELECT id FROM news WHERE id = ?")
      .bind(operation.resource_id).first<{ id: string }>()
    if (existingNews) {
      return failOperation(env, userId, operation.id, "News ID already exists; create a new proposal", 409)
    }
    if (!(await hasPermission(env, operation.user_id, "news.create"))) {
      return failOperation(env, userId, operation.id, "Proposer no longer has news.create permission", 403)
    }
    const finalizedAt = new Date().toISOString()
    result = { news_id: operation.resource_id, title, author, is_important: isImportant }
    const newsCommit = await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO news (id, title, detail, author, is_important, created_by, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved') AND NOT EXISTS (SELECT 1 FROM news WHERE id = ?)",
      ).bind(operation.resource_id, title, detail, author, isImportant, operation.user_id, finalizedAt, finalizedAt, operation.id, operation.resource_id),
      env.DB.prepare(
        "UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM news WHERE id = ? AND created_by = ?)",
      ).bind(finalizedAt, JSON.stringify(result), operation.id, operation.resource_id, operation.user_id),
      env.DB.prepare(
        "INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')",
      ).bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
    ])
    if (newsCommit[0]?.meta.changes !== 1 || newsCommit[1]?.meta.changes !== 1 ||
        newsCommit[2]?.meta.changes !== 1) {
      return failOperation(env, userId, operation.id, "News could not be created; refresh and create a new proposal", 409)
    }
    try {
      const recipientUserIds = await getUsersWithPermission(env, "news.view")
      await createNotificationsForUsers(env, {
        recipientUserIds,
        eventKey: "news.created",
        category: "news",
        title,
        body: detail,
        targetUrl: "/news/" + operation.resource_id,
        requiredPermission: "news.view",
        actorUserId: operation.user_id,
        entityType: "news",
        entityId: operation.resource_id,
        dedupeKey: "news.created:" + operation.resource_id,
      })
    } catch (notificationError) {
      console.error("Failed to create AI news notifications:", notificationError)
    }
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  } else if (operation.operation_type === "task.create") {
    const title = payload.title
    const description = payload.description
    const scope = payload.scope
    const status = payload.status
    const priority = payload.priority
    const dueAt = payload.due_at
    if (typeof title !== "string" || !title.trim() || title.length > 200 ||
        !(description === null || (typeof description === "string" && description.length <= 2000)) ||
        (scope !== "class" && scope !== "class_representative") ||
        status !== "todo" ||
        (priority !== "low" && priority !== "medium" && priority !== "high" && priority !== "urgent") ||
        !isValidDeadline(dueAt) || expected.task_must_not_exist !== true) {
      return failOperation(env, userId, operation.id, "Stored task creation payload is invalid")
    }
    const existingTask = await env.DB.prepare("SELECT id FROM tasks WHERE id = ?")
      .bind(operation.resource_id).first<{ id: string }>()
    if (existingTask) {
      return failOperation(env, userId, operation.id, "Task ID already exists; create a new proposal", 409)
    }
    if (!(await hasPermission(env, operation.user_id, "tasks.create"))) {
      return failOperation(env, userId, operation.id, "Proposer no longer has tasks.create permission", 403)
    }
    const finalizedAt = new Date().toISOString()
    result = { task_id: operation.resource_id, title, scope, status, priority, due_at: dueAt }
    const taskCommit = await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO tasks (id, title, description, scope, status, priority, due_at, created_by, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved') AND NOT EXISTS (SELECT 1 FROM tasks WHERE id = ?)",
      ).bind(operation.resource_id, title, description, scope, status, priority, dueAt, operation.user_id, finalizedAt, finalizedAt, operation.id, operation.resource_id),
      env.DB.prepare(
        "UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM tasks WHERE id = ? AND created_by = ?)",
      ).bind(finalizedAt, JSON.stringify(result), operation.id, operation.resource_id, operation.user_id),
      env.DB.prepare(
        "INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')",
      ).bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
    ])
    if (taskCommit[0]?.meta.changes !== 1 || taskCommit[1]?.meta.changes !== 1 || taskCommit[2]?.meta.changes !== 1) {
      return failOperation(env, userId, operation.id, "Task could not be created; refresh and create a new proposal", 409)
    }
    try {
      const recipientUserIds = await getUsersWithPermission(env, "tasks.view")
      await createNotificationsForUsers(env, {
        recipientUserIds,
        eventKey: "task.created",
        category: "tasks",
        title: "新しいタスクが作成されました",
        body: title,
        targetUrl: taskTargetUrl(scope, operation.resource_id),
        requiredPermission: "tasks.view",
        actorUserId: userId,
        entityType: "task",
        entityId: operation.resource_id,
        dedupeKey: "task.created:" + operation.resource_id,
      })
    } catch (notificationError) {
      console.error("Failed to create AI task notifications:", notificationError)
    }
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  } else if (operation.operation_type === "calendar.event.create") {
    if (!(await hasPermission(env, operation.user_id, "schedule.create"))) {
      return failOperation(env, userId, operation.id, "Proposer no longer has schedule.create permission", 403)
    }
    const title = payload.title
    const startsAt = payload.starts_at
    const endsAt = payload.ends_at
    const description = payload.description
    const location = payload.location
    const isAllDay = payload.is_all_day
    const categoryId = payload.category_id
    if (typeof title !== "string" || !title.trim() || title.length > 200 ||
        typeof startsAt !== "string" || !Number.isFinite(Date.parse(startsAt)) ||
        !(endsAt === null || (typeof endsAt === "string" && Number.isFinite(Date.parse(endsAt)))) ||
        (typeof endsAt === "string" && Date.parse(endsAt) < Date.parse(startsAt)) ||
        !(description === null || (typeof description === "string" && description.length <= 2000)) ||
        !(location === null || (typeof location === "string" && location.length <= 200)) ||
        typeof isAllDay !== "boolean" ||
        !(categoryId === null || typeof categoryId === "string") ||
        expected.event_id_must_not_exist !== true) {
      return failOperation(env, userId, operation.id, "Stored calendar event payload is invalid")
    }
    let categoryColor: string | null = null
    if (typeof categoryId === "string") {
      const category = await env.DB.prepare(
        "SELECT color FROM calendar_categories WHERE id = ? AND is_active = 1",
      ).bind(categoryId).first<{ color: string }>()
      if (!category) return failOperation(env, userId, operation.id, "Calendar category is no longer available", 409)
      categoryColor = category.color
    }
    result = { event_id: operation.resource_id, title, starts_at: startsAt, ends_at: endsAt }
    const finalizedAt = new Date().toISOString()
    const calendarCommit = await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO calendar_events (
          id, title, description, starts_at, ends_at, is_all_day, location,
          color, category_id, created_by, created_at, updated_at
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved'
        )
        AND NOT EXISTS (SELECT 1 FROM calendar_events WHERE id = ?)
      `).bind(
        operation.resource_id, title, description, startsAt, endsAt,
        isAllDay ? 1 : 0, location, categoryColor, categoryId, userId,
        finalizedAt, finalizedAt, operation.id, operation.resource_id,
      ),
      env.DB.prepare(
        "UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM calendar_events WHERE id = ?)",
      ).bind(finalizedAt, JSON.stringify(result), operation.id, operation.resource_id),
      env.DB.prepare(
        "INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')",
      ).bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
    ])
    if (calendarCommit[0]?.meta.changes !== 1 || calendarCommit[1]?.meta.changes !== 1 ||
        calendarCommit[2]?.meta.changes !== 1) {
      return failOperation(env, userId, operation.id, "Calendar event could not be created; refresh and create a new proposal", 409)
    }
    try {
      const recipientUserIds = await getUsersWithPermission(env, "schedule.view")
      await createNotificationsForUsers(env, {
        recipientUserIds,
        eventKey: "calendar.created",
        category: "calendar",
        title: "予定が作成されました",
        body: title,
        targetUrl: "/calendar/" + operation.resource_id,
        requiredPermission: "schedule.view",
        actorUserId: userId,
        entityType: "calendar_event",
        entityId: operation.resource_id,
        dedupeKey: "calendar.created:" + operation.resource_id,
      })
    } catch (notificationError) {
      console.error("Failed to create AI calendar notifications:", notificationError)
    }
  } else if (operation.operation_type === "calendar.attendance.update") {
    const targetStatus = payload.status
    const expectedStatus = expected.status
    const validStatuses = ["attending", "not_attending", "undecided"]
    if (typeof targetStatus !== "string" || !validStatuses.includes(targetStatus) ||
        !(expectedStatus === null || (typeof expectedStatus === "string" && validStatuses.includes(expectedStatus)))) {
      return failOperation(env, userId, operation.id, "Stored attendance operation payload is invalid")
    }
    const current = await env.DB.prepare("SELECT status FROM calendar_event_attendance WHERE event_id = ? AND user_id = ?")
      .bind(operation.resource_id, operation.user_id).first<{ status: string }>()
    if ((current?.status ?? null) !== expectedStatus && current?.status !== targetStatus) {
      return failOperation(env, userId, operation.id, "Attendance changed after proposal; review the latest response and create a new proposal", 409)
    }
    const finalizedAt = new Date().toISOString()
    result = { event_id: operation.resource_id, user_id: operation.user_id, from_status: expectedStatus, to_status: targetStatus }
    const attendanceCommit = await env.DB.batch([
      env.DB.prepare("INSERT INTO calendar_event_attendance (event_id, user_id, status, created_at, updated_at) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved') ON CONFLICT(event_id, user_id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at")
        .bind(operation.resource_id, operation.user_id, targetStatus, finalizedAt, finalizedAt, operation.id),
      env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM calendar_event_attendance WHERE event_id = ? AND user_id = ? AND status = ?)")
        .bind(finalizedAt, JSON.stringify(result), operation.id, operation.resource_id, operation.user_id, targetStatus),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')")
        .bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
    ])
    if (attendanceCommit[0]?.meta.changes !== 1 || attendanceCommit[1]?.meta.changes !== 1 || attendanceCommit[2]?.meta.changes !== 1) {
      return failOperation(env, userId, operation.id, "Attendance could not be updated; refresh and create a new proposal", 409)
    }
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  } else if (operation.operation_type === "calendar.event.update") {
    const validExpected = typeof expected.title === "string" && typeof expected.starts_at === "string" && typeof expected.updated_at === "string"
    const validPayload = typeof payload.title === "string" && typeof payload.starts_at === "string" &&
      typeof payload.is_all_day === "boolean" &&
      (payload.ends_at === null || typeof payload.ends_at === "string") &&
      (payload.description === null || typeof payload.description === "string") &&
      (payload.location === null || typeof payload.location === "string")
    if (!validExpected || !validPayload || !Number.isFinite(Date.parse(payload.starts_at as string)) ||
        (typeof payload.ends_at === "string" && (!Number.isFinite(Date.parse(payload.ends_at)) || Date.parse(payload.ends_at) < Date.parse(payload.starts_at as string)))) {
      return failOperation(env, userId, operation.id, "Stored calendar update payload is invalid")
    }
    const currentEvent = await env.DB.prepare("SELECT title, description, starts_at, ends_at, is_all_day, location, updated_at FROM calendar_events WHERE id = ?")
      .bind(operation.resource_id).first<{ title: string; description: string | null; starts_at: string; ends_at: string | null; is_all_day: number; location: string | null; updated_at: string }>()
    if (!currentEvent || currentEvent.title !== expected.title || currentEvent.description !== expected.description || currentEvent.starts_at !== expected.starts_at || currentEvent.ends_at !== expected.ends_at || currentEvent.is_all_day !== expected.is_all_day || currentEvent.location !== expected.location || currentEvent.updated_at !== expected.updated_at) {
      return failOperation(env, userId, operation.id, "Calendar event changed after proposal; review the latest event and create a new proposal", 409)
    }
    const finalizedAt = new Date().toISOString()
    result = { event_id: operation.resource_id, title: payload.title, starts_at: payload.starts_at, ends_at: payload.ends_at, updated: true }
    const updateCommit = await env.DB.batch([
      env.DB.prepare("UPDATE calendar_events SET title = ?, description = ?, starts_at = ?, ends_at = ?, is_all_day = ?, location = ?, updated_at = ? WHERE id = ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')")
        .bind(payload.title, payload.description, payload.starts_at, payload.ends_at, payload.is_all_day ? 1 : 0, payload.location, finalizedAt, operation.resource_id, expected.updated_at, operation.id),
      env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM calendar_events WHERE id = ? AND updated_at = ?)")
        .bind(finalizedAt, JSON.stringify(result), operation.id, operation.resource_id, finalizedAt),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')")
        .bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
    ])
    if (updateCommit[0]?.meta.changes !== 1 || updateCommit[1]?.meta.changes !== 1 || updateCommit[2]?.meta.changes !== 1) {
      return failOperation(env, userId, operation.id, "Calendar event could not be updated; refresh and create a new proposal", 409)
    }
    try {
      const recipientUserIds = await getUsersWithPermission(env, "schedule.view")
      await createNotificationsForUsers(env, { recipientUserIds, eventKey: "calendar.updated", category: "calendar", title: "予定が更新されました", body: String(payload.title), targetUrl: "/calendar/" + operation.resource_id, requiredPermission: "schedule.view", actorUserId: userId, entityType: "calendar_event", entityId: operation.resource_id, dedupeKey: "calendar.updated:" + operation.resource_id + ":" + finalizedAt })
    } catch (notificationError) {
      console.error("Failed to create AI calendar update notifications:", notificationError)
    }
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  } else if (operation.operation_type === "calendar.event.delete") {
    const expectedTitle = expected.title
    const expectedDescription = expected.description
    const expectedStartsAt = expected.starts_at
    const expectedEndsAt = expected.ends_at
    const expectedIsAllDay = expected.is_all_day
    const expectedLocation = expected.location
    const expectedUpdatedAt = expected.updated_at
    if (typeof expectedTitle !== "string" || !(expectedDescription === null || typeof expectedDescription === "string") ||
        typeof expectedStartsAt !== "string" || !(expectedEndsAt === null || typeof expectedEndsAt === "string") ||
        typeof expectedIsAllDay !== "number" || !(expectedLocation === null || typeof expectedLocation === "string") ||
        typeof expectedUpdatedAt !== "string" || Object.keys(payload).length !== 0) {
      return failOperation(env, userId, operation.id, "Stored calendar deletion payload is invalid")
    }
    const currentEvent = await env.DB.prepare("SELECT id, title, description, starts_at, ends_at, is_all_day, location, updated_at FROM calendar_events WHERE id = ?")
      .bind(operation.resource_id).first<{ id: string; title: string; description: string | null; starts_at: string; ends_at: string | null; is_all_day: number; location: string | null; updated_at: string }>()
    if (!currentEvent || currentEvent.title !== expectedTitle || currentEvent.description !== expectedDescription ||
        currentEvent.starts_at !== expectedStartsAt || currentEvent.ends_at !== expectedEndsAt ||
        currentEvent.is_all_day !== expectedIsAllDay || currentEvent.location !== expectedLocation ||
        currentEvent.updated_at !== expectedUpdatedAt) {
      return failOperation(env, userId, operation.id, "Calendar event changed after proposal; review the latest event and create a new proposal", 409)
    }
    result = { event_id: operation.resource_id, title: currentEvent.title, deleted: true }
    const finalizedAt = new Date().toISOString()
    const eventDeleteCommit = await env.DB.batch([
      env.DB.prepare("DELETE FROM calendar_events WHERE id = ? AND title = ? AND description IS ? AND starts_at = ? AND ends_at IS ? AND is_all_day = ? AND location IS ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')")
        .bind(operation.resource_id, expectedTitle, expectedDescription, expectedStartsAt, expectedEndsAt, expectedIsAllDay, expectedLocation, expectedUpdatedAt, operation.id),
      env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND NOT EXISTS (SELECT 1 FROM calendar_events WHERE id = ?)")
        .bind(finalizedAt, JSON.stringify(result), operation.id, operation.resource_id),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')")
        .bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
    ])
    if (eventDeleteCommit[0]?.meta.changes !== 1 || eventDeleteCommit[1]?.meta.changes !== 1 || eventDeleteCommit[2]?.meta.changes !== 1) {
      return failOperation(env, userId, operation.id, "Calendar event could not be deleted; refresh and create a new proposal", 409)
    }
    try {
      const recipientUserIds = await getUsersWithPermission(env, "schedule.view")
      await createNotificationsForUsers(env, { recipientUserIds, eventKey: "calendar.deleted", category: "calendar", title: "予定が削除されました", body: currentEvent.title, targetUrl: "/calendar", requiredPermission: "schedule.view", actorUserId: userId, entityType: "calendar_event", entityId: operation.resource_id, dedupeKey: "calendar.deleted:" + operation.resource_id })
    } catch (notificationError) {
      console.error("Failed to create AI calendar deletion notifications:", notificationError)
    }
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  } else if (operation.operation_type === "task.delete") {
    const expectedTitle = expected.title
    const expectedStatus = expected.status
    const expectedPriority = expected.priority
    const expectedDueAt = expected.due_at
    const expectedUpdatedAt = expected.updated_at
    if (typeof expectedTitle !== "string" || typeof expectedStatus !== "string" || typeof expectedPriority !== "string" ||
        !(expectedDueAt === null || typeof expectedDueAt === "string") || typeof expectedUpdatedAt !== "string" || Object.keys(payload).length !== 0) {
      return failOperation(env, userId, operation.id, "Stored task deletion payload is invalid")
    }
    const currentTask = await env.DB.prepare(
      "SELECT id, title, status, priority, due_at, updated_at FROM tasks WHERE id = ?",
    ).bind(operation.resource_id).first<{ id: string; title: string; status: string; priority: string; due_at: string | null; updated_at: string }>()
    if (!currentTask || currentTask.title !== expectedTitle || currentTask.status !== expectedStatus || currentTask.priority !== expectedPriority || currentTask.due_at !== expectedDueAt || currentTask.updated_at !== expectedUpdatedAt) {
      return failOperation(env, userId, operation.id, "Task changed after proposal; review the latest task state and create a new proposal", 409)
    }
    result = { task_id: operation.resource_id, title: currentTask.title, deleted: true }
    const finalizedAt = new Date().toISOString()
    const deletionCommit = await env.DB.batch([
      env.DB.prepare(
        "DELETE FROM tasks WHERE id = ? AND title = ? AND status = ? AND priority = ? AND due_at IS ? AND updated_at = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')",
      ).bind(operation.resource_id, expectedTitle, expectedStatus, expectedPriority, expectedDueAt, expectedUpdatedAt, operation.id),
      env.DB.prepare(
        "UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND NOT EXISTS (SELECT 1 FROM tasks WHERE id = ?)",
      ).bind(finalizedAt, JSON.stringify(result), operation.id, operation.resource_id),
      env.DB.prepare(
        "INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')",
      ).bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
    ])
    if (deletionCommit[0]?.meta.changes !== 1 || deletionCommit[1]?.meta.changes !== 1 || deletionCommit[2]?.meta.changes !== 1) {
      return failOperation(env, userId, operation.id, "Task could not be deleted; refresh and create a new proposal", 409)
    }
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  } else if (operation.operation_type === "task.status.update") {
    const targetStatus = payload.status
    const expectedStatus = expected.status
    if (typeof targetStatus !== "string" || !VALID_TASK_STATUSES.includes(targetStatus as TaskStatus) ||
        typeof expectedStatus !== "string" || !VALID_TASK_STATUSES.includes(expectedStatus as TaskStatus)) {
      return failOperation(env, userId, operation.id, "Stored operation payload is invalid")
    }
    const currentTask = await env.DB.prepare("SELECT status FROM tasks WHERE id = ?")
      .bind(operation.resource_id).first<{ status: string }>()
    if (currentTask?.status !== targetStatus) {
      if (currentTask?.status !== expectedStatus) {
        return failOperation(env, userId, operation.id, "Task changed after proposal; review the latest task state and create a new proposal", 409)
      }
      const update = await env.DB.prepare(
        "UPDATE tasks SET status = ?, updated_at = ? WHERE id = ? AND status = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')",
      ).bind(targetStatus, now, operation.resource_id, expectedStatus, operation.id).run()
      if (update.meta.changes !== 1) {
        const latestTask = await env.DB.prepare("SELECT status FROM tasks WHERE id = ?")
          .bind(operation.resource_id).first<{ status: string }>()
        if (latestTask?.status !== targetStatus) {
          return failOperation(env, userId, operation.id, "Task changed after proposal; review the latest task state and create a new proposal", 409)
        }
      }
    }
    result = { task_id: operation.resource_id, from_status: expectedStatus, to_status: targetStatus }
  } else if (operation.operation_type === "task.priority.update") {
    if (!(await hasPermission(env, operation.user_id, "tasks.edit"))) {
      return failOperation(env, userId, operation.id, "Proposer no longer has tasks.edit permission", 403)
    }
    const targetPriority = payload.priority
    const expectedPriority = expected.priority
    const validPriorities: TaskPriority[] = ["low", "medium", "high", "urgent"]
    if (typeof targetPriority !== "string" || !validPriorities.includes(targetPriority as TaskPriority) ||
        typeof expectedPriority !== "string" || !validPriorities.includes(expectedPriority as TaskPriority) ||
        targetPriority === expectedPriority) {
      return failOperation(env, userId, operation.id, "Stored operation priority is invalid")
    }
    const currentTask = await env.DB.prepare("SELECT priority FROM tasks WHERE id = ?")
      .bind(operation.resource_id).first<{ priority: string }>()
    if (currentTask?.priority !== targetPriority) {
      if (currentTask?.priority !== expectedPriority) {
        return failOperation(env, userId, operation.id, "Task priority changed after proposal; create a new proposal", 409)
      }
      const update = await env.DB.prepare(
        "UPDATE tasks SET priority = ?, updated_at = ? WHERE id = ? AND priority = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')",
      ).bind(targetPriority, now, operation.resource_id, expectedPriority, operation.id).run()
      if (update.meta.changes !== 1) {
        const latestTask = await env.DB.prepare("SELECT priority FROM tasks WHERE id = ?")
          .bind(operation.resource_id).first<{ priority: string }>()
        if (latestTask?.priority !== targetPriority) {
          return failOperation(env, userId, operation.id, "Task priority changed after proposal; create a new proposal", 409)
        }
      }
    }
    result = { task_id: operation.resource_id, from_priority: expectedPriority, to_priority: targetPriority }
  } else if (operation.operation_type === "task.deadline.update") {
    const targetDeadline = payload.due_at
    const expectedDeadline = expected.due_at
    if (!isValidDeadline(targetDeadline) ||
        !(typeof expectedDeadline === "string" || expectedDeadline === null)) {
      return failOperation(env, userId, operation.id, "Stored operation deadline is invalid")
    }
    const currentTask = await env.DB.prepare("SELECT due_at FROM tasks WHERE id = ?")
      .bind(operation.resource_id).first<{ due_at: string | null }>()
    if (currentTask?.due_at !== targetDeadline) {
      if (currentTask?.due_at !== expectedDeadline) {
        return failOperation(env, userId, operation.id, "Task deadline changed after proposal; create a new proposal", 409)
      }
      const update = await env.DB.prepare(
        "UPDATE tasks SET due_at = ?, updated_at = ? WHERE id = ? AND due_at IS ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')",
      ).bind(targetDeadline, now, operation.resource_id, expectedDeadline, operation.id).run()
      if (update.meta.changes !== 1) {
        const latestTask = await env.DB.prepare("SELECT due_at FROM tasks WHERE id = ?")
          .bind(operation.resource_id).first<{ due_at: string | null }>()
        if (latestTask?.due_at !== targetDeadline) {
          return failOperation(env, userId, operation.id, "Task deadline changed after proposal; create a new proposal", 409)
        }
      }
    }
    result = { task_id: operation.resource_id, from_due_at: expectedDeadline, to_due_at: targetDeadline }
  } else if (operation.operation_type === "task.roles.update") {
    const normalizeRoleIds = (value: unknown): string[] | null => {
      if (!Array.isArray(value) || value.length > 10 || !value.every(item => typeof item === "string" && item.length > 0)) return null
      return [...new Set(value as string[])].sort()
    }
    const targetRoleIds = normalizeRoleIds(payload.assignee_role_ids)
    const expectedRoleIds = normalizeRoleIds(expected.assignee_role_ids)
    if (!targetRoleIds || !expectedRoleIds) return failOperation(env, userId, operation.id, "Stored role assignment payload is invalid")
    const currentRows = await env.DB.prepare("SELECT role_id FROM task_roles WHERE task_id = ? ORDER BY role_id")
      .bind(operation.resource_id).all<{ role_id: string }>()
    const currentRoleIds = currentRows.results.map(row => row.role_id).sort()
    if (JSON.stringify(currentRoleIds) !== JSON.stringify(expectedRoleIds) && JSON.stringify(currentRoleIds) !== JSON.stringify(targetRoleIds)) {
      return failOperation(env, userId, operation.id, "Task role assignments changed after proposal; review the latest task and create a new proposal", 409)
    }
    const finalizedAt = new Date().toISOString()
    result = { task_id: operation.resource_id, from_assignee_role_ids: expectedRoleIds, to_assignee_role_ids: targetRoleIds }
    if (JSON.stringify(currentRoleIds) !== JSON.stringify(targetRoleIds)) {
      const statements = [env.DB.prepare("DELETE FROM task_roles WHERE task_id = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')").bind(operation.resource_id, operation.id)]
      for (const roleId of targetRoleIds) {
        statements.push(env.DB.prepare("INSERT INTO task_roles (task_id, role_id) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved') AND EXISTS (SELECT 1 FROM tasks WHERE id = ?)").bind(operation.resource_id, roleId, operation.id, operation.resource_id))
      }
      const roleCommit = await env.DB.batch(statements)
      if (roleCommit[0]?.meta.changes !== currentRoleIds.length || roleCommit.slice(1).some(statement => statement.meta.changes !== 1)) {
        return failOperation(env, userId, operation.id, "Task roles could not be updated; refresh and create a new proposal", 409)
      }
    }
    const verifiedRoleRows = await env.DB.prepare("SELECT role_id FROM task_roles WHERE task_id = ? ORDER BY role_id")
      .bind(operation.resource_id).all<{ role_id: string }>()
    const verifiedRoleIds = verifiedRoleRows.results.map(row => row.role_id).sort()
    if (JSON.stringify(verifiedRoleIds) !== JSON.stringify(targetRoleIds)) {
      return failOperation(env, userId, operation.id, "Task roles changed during execution; refresh and review the task", 409)
    }
    const completion = await env.DB.batch([
      env.DB.prepare("UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved' AND (SELECT COUNT(*) FROM task_roles WHERE task_id = ?) = ?")
        .bind(finalizedAt, JSON.stringify(result), operation.id, operation.resource_id, targetRoleIds.length),
      env.DB.prepare("INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) SELECT ?, ?, ?, 'executed', ? WHERE EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'executed')")
        .bind(crypto.randomUUID(), operation.id, userId, JSON.stringify(result), operation.id),
    ])
    if (completion[0]?.meta.changes !== 1 || completion[1]?.meta.changes !== 1) return failOperation(env, userId, operation.id, "Task role assignment could not be completed", 409)
    return Response.json({ operation: { id: operation.id, status: "executed", result } })
  } else if (operation.operation_type === "task.assignees.update") {
    const targetUserIds = normalizeIds(payload.assignee_user_ids)
    const expectedUserIds = normalizeIds(expected.assignee_user_ids)
    if (!targetUserIds || targetUserIds.length === 0 || !expectedUserIds) {
      return failOperation(env, userId, operation.id, "Stored assignee operation is invalid")
    }
    const current = await env.DB.prepare(
      "SELECT user_id FROM task_assignees WHERE task_id = ? ORDER BY user_id",
    ).bind(operation.resource_id).all<{ user_id: string }>()
    const currentUserIds = current.results.map(row => row.user_id).sort()
    const alreadyApplied = JSON.stringify(currentUserIds) === JSON.stringify(targetUserIds)
    if (!alreadyApplied && JSON.stringify(currentUserIds) !== JSON.stringify(expectedUserIds)) {
      return failOperation(env, userId, operation.id, "Task assignees changed after proposal; create a new proposal", 409)
    }
    if (!alreadyApplied) {
    const placeholders = targetUserIds.map(() => "?").join(", ")
    const users = await env.DB.prepare(
      `SELECT id FROM users WHERE id IN (${placeholders})`,
    ).bind(...targetUserIds).all<{ id: string }>()
    if (users.results.length !== targetUserIds.length) {
      return failOperation(env, userId, operation.id, "One or more assignees are no longer available", 409)
    }
    const previousRecipients = await getTaskNotificationRecipientIds(env, operation.resource_id)
    const guardToken = `${now}#${operation.id}`
    const expectedAssignmentCondition = expectedUserIds.length > 0
      ? `NOT EXISTS (
          SELECT 1 FROM task_assignees ta
          WHERE ta.task_id = tasks.id AND ta.user_id NOT IN (${expectedUserIds.map(() => "?").join(", ")})
        ) AND (
          SELECT COUNT(*) FROM task_assignees ta WHERE ta.task_id = tasks.id
        ) = ?`
      : "NOT EXISTS (SELECT 1 FROM task_assignees ta WHERE ta.task_id = tasks.id)"
    const guardBindings = expectedUserIds.length > 0
      ? [guardToken, operation.resource_id, ...expectedUserIds, expectedUserIds.length]
      : [guardToken, operation.resource_id]
    const statements: D1PreparedStatement[] = [
      env.DB.prepare(
        `UPDATE tasks SET updated_at = ? WHERE id = ? AND ${expectedAssignmentCondition}`,
      ).bind(...guardBindings),
      env.DB.prepare(
        "DELETE FROM task_assignees WHERE task_id = ? AND EXISTS (SELECT 1 FROM tasks WHERE id = ? AND updated_at = ?)",
      ).bind(operation.resource_id, operation.resource_id, guardToken),
      ...targetUserIds.map(targetUserId =>
        env.DB.prepare(
          "INSERT INTO task_assignees (task_id, user_id) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM tasks WHERE id = ? AND updated_at = ?)",
        ).bind(operation.resource_id, targetUserId, operation.resource_id, guardToken),
      ),
      env.DB.prepare(
        "UPDATE tasks SET updated_at = ? WHERE id = ? AND updated_at = ?",
      ).bind(now, operation.resource_id, guardToken),
    ]
    const assignmentResults = await env.DB.batch(statements)
    if (assignmentResults[0]?.meta.changes !== 1) {
      const latestAssignments = await env.DB.prepare(
        "SELECT user_id FROM task_assignees WHERE task_id = ? ORDER BY user_id",
      ).bind(operation.resource_id).all<{ user_id: string }>()
      const latestUserIds = latestAssignments.results.map(row => row.user_id).sort()
      if (JSON.stringify(latestUserIds) !== JSON.stringify(targetUserIds)) {
        return failOperation(env, userId, operation.id, "Task assignees changed after proposal; create a new proposal", 409)
      }
    }
    if (assignmentResults[0]?.meta.changes === 1) {
      try {
        const currentRecipients = await getTaskNotificationRecipientIds(env, operation.resource_id)
        const previousSet = new Set(previousRecipients)
        const currentSet = new Set(currentRecipients)
        const addedUserIds = currentRecipients.filter(id => !previousSet.has(id))
        const removedUserIds = previousRecipients.filter(id => !currentSet.has(id))
        const task = await env.DB.prepare("SELECT title, scope FROM tasks WHERE id = ?")
          .bind(operation.resource_id).first<{ title: string; scope: string }>()
        const changeId = crypto.randomUUID()
        if (task && addedUserIds.length > 0) {
          await createNotificationsForUsers(env, {
            recipientUserIds: addedUserIds,
            eventKey: "task.assignee_added",
            category: "tasks",
            title: "タスクの担当に追加されました",
            body: task.title,
            targetUrl: taskTargetUrl(task.scope, operation.resource_id),
            actorUserId: userId,
            entityType: "task",
            entityId: operation.resource_id,
            dedupeKey: "task.assignee_added:" + operation.resource_id + ":" + changeId,
          })
        }
        if (task && removedUserIds.length > 0) {
          await createNotificationsForUsers(env, {
            recipientUserIds: removedUserIds,
            eventKey: "task.assignee_removed",
            category: "tasks",
            title: "タスクの担当から外されました",
            body: task.title,
            targetUrl: taskTargetUrl(task.scope, operation.resource_id),
            requiredPermission: "tasks.view",
            actorUserId: userId,
            entityType: "task",
            entityId: operation.resource_id,
            dedupeKey: "task.assignee_removed:" + operation.resource_id + ":" + changeId,
          })
        }
      } catch (notificationError) {
        console.error("Failed to create task assignee notifications:", notificationError)
      }
    }
    }
    result = {
      task_id: operation.resource_id,
      from_assignee_user_ids: expectedUserIds,
      to_assignee_user_ids: targetUserIds,
    }
  } else {
    return failOperation(env, userId, operation.id, "Unsupported operation type")
  }

  if (operation.operation_type !== "calendar.event.create" && operation.operation_type !== "news.create") {
    const finalized = await env.DB.prepare(
      "UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved'",
    ).bind(now, JSON.stringify(result), operation.id).run()
    if (finalized.meta.changes !== 1) {
      return jsonError("Operation state changed during execution; refresh the operation history", 409)
    }
    await addEvent(env, operation.id, userId, "executed", result)
  }
  return Response.json({ operation: { id: operation.id, status: "executed", result } })
}

async function failOperation(
  env: Env,
  userId: string,
  operationId: string,
  reason: string,
  status = 500,
): Promise<Response> {
  const failed = await env.DB.prepare(
    "UPDATE ai_operations SET status = 'failed', failure_reason = ? WHERE id = ? AND status = 'approved'",
  ).bind(reason, operationId).run()
  if (failed.meta.changes === 1) await addEvent(env, operationId, userId, "failed", { reason })
  return jsonError(reason, status)
}

export async function handleAiOperations(
  request: Request,
  env: Env,
  pathParts: string[],
): Promise<Response> {
  const auth = await requireAuth(request, env)
  if (auth instanceof Response) return auth
  const userId = auth.user.id

  if (pathParts.length === 0 && request.method === "POST") {
    return createOperation(request, env, userId)
  }

  if (pathParts.length === 0 && request.method === "GET") {
    const result = await env.DB.prepare(
      "SELECT id, user_id, operation_type, resource_id, source_message_id, payload_json, expected_state_json, status, created_at, expires_at, approved_at, executed_at, failure_reason FROM ai_operations WHERE user_id = ? OR status = 'pending' ORDER BY created_at DESC LIMIT 100",
    ).bind(userId).all<Pick<OperationRow, "id" | "user_id" | "operation_type" | "resource_id" | "source_message_id" | "payload_json" | "expected_state_json" | "status" | "created_at" | "expires_at" | "approved_at" | "executed_at" | "failure_reason">>()
    const visibleOperations = []
    for (const item of result.results) {
      const important = await isImportantOperation(env, item as OperationRow)
      if (item.user_id !== userId) {
        const requiredPermission = item.operation_type === "calendar.event.create"
          ? "schedule.create"
             : item.operation_type === "news.update" ? "news.edit"
            : item.operation_type === "news.delete" ? "news.delete"
            : item.operation_type === "submission.status.update" ? submissionOperationPermission(parseOperationPayload(item.payload_json).action) ?? "submissions.edit"
             : item.operation_type === "minutes.update" ? "minutes.edit"
            : item.operation_type === "minutes.delete" ? "minutes.delete"
            : item.operation_type === "decision.create" ? "decisions.create"
            : item.operation_type === "minutes.create" ? "minutes.create"
            : item.operation_type === "news.create" ? "news.create"
             : item.operation_type === "calendar.attendance.update" ? "schedule.attendance"
            : item.operation_type === "calendar.event.update" ? "schedule.edit"
            : item.operation_type === "calendar.event.delete" ? "schedule.delete"
            : item.operation_type === "task.create" ? "tasks.create"
               : item.operation_type === "task.roles.update" ? "tasks.assign"
              : item.operation_type === "task.delete" ? "tasks.delete"
              : item.operation_type === "task.assignees.update" ? "tasks.assign" : "tasks.edit"
        if (!important || !(await hasPermission(env, userId, requiredPermission))) continue
        if (item.operation_type !== "calendar.event.create" && item.operation_type !== "calendar.event.update" && item.operation_type !== "calendar.event.delete" && item.operation_type !== "calendar.attendance.update" && item.operation_type !== "decision.create" && item.operation_type !== "minutes.create" && item.operation_type !== "minutes.update" && item.operation_type !== "minutes.delete" && item.operation_type !== "submission.status.update" && item.operation_type !== "news.update" && item.operation_type !== "news.delete" && item.operation_type !== "task.create" &&
            item.operation_type !== "news.create" && !(await canAccessTask(env, userId, item.resource_id))) continue
      }
      visibleOperations.push({ ...item, can_approve: item.user_id === userId ? !important : important })
    }
    return Response.json({ operations: visibleOperations.map(item => ({
      id: item.id,
      is_mine: item.user_id === userId,
      can_approve: item.can_approve,
      type: item.operation_type,
      task_id: item.operation_type.startsWith("task.") ? item.resource_id : null,
      resource_id: item.resource_id,
      source_message_id: item.source_message_id,
      payload: JSON.parse(item.payload_json),
      expected_state: JSON.parse(item.expected_state_json),
      status: item.status,
      created_at: item.created_at,
      expires_at: item.expires_at,
      approved_at: item.approved_at,
      executed_at: item.executed_at,
      failure_reason: item.failure_reason,
    })) })
  }

  if (pathParts.length === 2 && pathParts[1] === "approve" && request.method === "POST") {
    const operationId = pathParts[0]
    const operation = await env.DB.prepare(
      "SELECT * FROM ai_operations WHERE id = ?",
    ).bind(operationId).first<OperationRow>()
    if (!operation) return jsonError("Operation not found", 404)
    return approveOperation(env, userId, operation)
  }

  if (pathParts.length === 2 && pathParts[1] === "reject" && request.method === "POST") {
    const operationId = pathParts[0]
    const operation = await env.DB.prepare(
      "SELECT id, status FROM ai_operations WHERE id = ? AND user_id = ?",
    ).bind(operationId, userId).first<{ id: string; status: OperationStatus }>()
    if (!operation) return jsonError("Operation not found", 404)
    if (operation.status !== "pending") return jsonError("Only pending operations can be rejected", 409)
    const now = new Date().toISOString()
    const update = await env.DB.prepare(
      "UPDATE ai_operations SET status = 'rejected' WHERE id = ? AND user_id = ? AND status = 'pending'",
    ).bind(operationId, userId).run()
    if (update.meta.changes !== 1) return jsonError("Operation was already handled", 409)
    await addEvent(env, operationId, userId, "rejected", { rejected_at: now })
    return Response.json({ operation: { id: operationId, status: "rejected" } })
  }

  if (pathParts.length === 2 && pathParts[1] === "events" && request.method === "GET") {
    const operation = await env.DB.prepare(
      "SELECT * FROM ai_operations WHERE id = ?",
    ).bind(pathParts[0]).first<OperationRow>()
    if (!operation) return jsonError("Operation not found", 404)
    if (operation.user_id !== userId) {
      const requiredPermission = operation.operation_type === "calendar.event.create"
        ? "schedule.create"
        : operation.operation_type === "calendar.attendance.update"
          ? "schedule.attendance"
          : operation.operation_type === "calendar.event.update"
            ? "schedule.edit"
          : operation.operation_type === "calendar.event.delete"
            ? "schedule.delete"
           : operation.operation_type === "news.update" ? "news.edit"
            : operation.operation_type === "news.delete" ? "news.delete"
            : operation.operation_type === "submission.status.update"
              ? submissionOperationPermission(parseOperationPayload(operation.payload_json).action) ?? "submissions.edit"
            : operation.operation_type === "decision.create"
              ? "decisions.create"
            : operation.operation_type === "minutes.create"
              ? "minutes.create"
          : operation.operation_type === "news.create"
            ? "news.create"
            : operation.operation_type === "task.create"
              ? "tasks.create"
               : operation.operation_type === "task.roles.update"
                  ? "tasks.assign"
                  : operation.operation_type === "task.delete"
                ? "tasks.delete"
                : operation.operation_type === "task.assignees.update"
                  ? "tasks.assign"
                  : "tasks.edit"
      if (!(await isImportantOperation(env, operation)) ||
          !(await hasPermission(env, userId, requiredPermission)) ||
          (operation.operation_type !== "calendar.event.create" && operation.operation_type !== "calendar.event.update" && operation.operation_type !== "calendar.event.delete" && operation.operation_type !== "calendar.attendance.update" && operation.operation_type !== "decision.create" && operation.operation_type !== "minutes.create" && operation.operation_type !== "minutes.update" && operation.operation_type !== "minutes.delete" && operation.operation_type !== "submission.status.update" && operation.operation_type !== "news.update" && operation.operation_type !== "news.delete" && operation.operation_type !== "task.create" && operation.operation_type !== "news.create" && !(await canAccessTask(env, userId, operation.resource_id)))) {
        return jsonError("Operation not found", 404)
      }
    }
    const events = await env.DB.prepare(`
      SELECT
        e.id,
        e.actor_id,
        u.name AS actor_name,
        u.nickname AS actor_nickname,
        e.event_type,
        e.details_json,
        e.created_at
      FROM ai_operation_events e
      LEFT JOIN users u ON u.id = e.actor_id
      WHERE e.operation_id = ?
      ORDER BY e.created_at ASC, e.rowid ASC
    `).bind(operation.id).all<{
      id: string;
      actor_id: string | null;
      actor_name: string | null;
      actor_nickname: string | null;
      event_type: string;
      details_json: string;
      created_at: string;
    }>()
    return Response.json({ events: events.results.map(event => ({
      id: event.id,
      actor_id: event.actor_id,
      actor_name: event.actor_name,
      actor_nickname: event.actor_nickname,
      event_type: event.event_type,
      details: JSON.parse(event.details_json),
      created_at: event.created_at,
    })) })
  }

  if (pathParts.length === 1 && request.method === "GET") {
    const operation = await env.DB.prepare(
      "SELECT id, operation_type, resource_id, status FROM ai_operations WHERE id = ? AND user_id = ?",
    ).bind(pathParts[0], userId).first<{ id: string; operation_type: string; resource_id: string; status: string }>()
    if (!operation) return jsonError("Operation not found", 404)
    return Response.json({ operation })
  }

  return jsonError("Not Found", 404)
}
