import { hasPermission, requireAuth } from "../lib/authz"

const VALID_TASK_STATUSES = ["todo", "in_progress", "review", "done"] as const
type TaskStatus = typeof VALID_TASK_STATUSES[number]
type OperationStatus = "pending" | "approved" | "executed" | "rejected" | "expired" | "failed"

interface OperationRow {
  id: string
  user_id: string
  source_message_id: string | null
  operation_type: "task.status.update"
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

function jsonError(error: string, status: number): Response {
  return Response.json({ error }, { status })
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

async function createOperation(request: Request, env: Env, userId: string): Promise<Response> {
  if (!(await hasPermission(env, userId, "tasks.edit"))) {
    return jsonError("Forbidden: tasks.edit permission required", 403)
  }

  let body: { type?: unknown; task_id?: unknown; status?: unknown; source_message_id?: unknown }
  try {
    body = await request.json()
  } catch {
    return jsonError("Invalid JSON", 400)
  }

  if (body.type !== "task.status.update") return jsonError("Unsupported operation type", 400)
  if (typeof body.task_id !== "string" || !body.task_id.trim()) return jsonError("task_id is required", 400)
  if (typeof body.status !== "string" || !VALID_TASK_STATUSES.includes(body.status as TaskStatus)) {
    return jsonError("Invalid task status", 400)
  }

  const taskId = body.task_id.trim()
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
  if (!(await canAccessTask(env, userId, taskId))) return jsonError("Task not found or not accessible", 404)

  const task = await env.DB.prepare(
    "SELECT id, title, status FROM tasks WHERE id = ?",
  ).bind(taskId).first<{ id: string; title: string; status: TaskStatus }>()

  if (!task) return jsonError("Task not found", 404)
  if (task.status === body.status) return jsonError("Task already has the requested status", 409)

  const id = crypto.randomUUID()
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString()
  const payload = { status: body.status }
  const expected = { status: task.status }

  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO ai_operations (id, user_id, source_message_id, operation_type, resource_id, payload_json, expected_state_json, expires_at) VALUES (?, ?, ?, 'task.status.update', ?, ?, ?, ?)",
    ).bind(id, userId, sourceMessageId, taskId, JSON.stringify(payload), JSON.stringify(expected), expiresAt),
    env.DB.prepare(
      "INSERT INTO ai_operation_events (id, operation_id, actor_id, event_type, details_json) VALUES (?, ?, ?, 'proposed', ?)",
    ).bind(crypto.randomUUID(), id, userId, JSON.stringify({
      task_title: task.title,
      from_status: task.status,
      to_status: body.status,
      expires_at: expiresAt,
    })),
  ])

  return Response.json({
    operation: {
      id,
      type: "task.status.update",
      task_id: taskId,
      source_message_id: sourceMessageId,
      task_title: task.title,
      from_status: task.status,
      to_status: body.status,
      status: "pending",
      expires_at: expiresAt,
    },
  }, { status: 201 })
}

async function approveOperation(env: Env, userId: string, operation: OperationRow): Promise<Response> {
  if (!(await hasPermission(env, userId, "tasks.edit"))) {
    return jsonError("Forbidden: tasks.edit permission required", 403)
  }
  if (operation.user_id !== userId) return jsonError("Operation not found", 404)
  if (operation.status === "executed") {
    return Response.json({ operation: { id: operation.id, status: "executed" } })
  }
  if (operation.status !== "pending" && operation.status !== "approved") {
    return jsonError("Operation is not awaiting approval or execution", 409)
  }

  const now = new Date().toISOString()
  if (Date.parse(operation.expires_at) <= Date.now()) {
    await env.DB.prepare(
      "UPDATE ai_operations SET status = 'expired' WHERE id = ? AND status IN ('pending', 'approved')",
    ).bind(operation.id).run()
    await addEvent(env, operation.id, userId, "expired", { reason: "Approval window elapsed" })
    return jsonError("Operation expired; create a new proposal", 410)
  }

  if (!(await canAccessTask(env, userId, operation.resource_id))) {
    return jsonError("Task is no longer accessible", 403)
  }

  if (operation.status === "pending") {
    const transition = await env.DB.prepare(
      "UPDATE ai_operations SET status = 'approved', approved_by = ?, approved_at = ? WHERE id = ? AND user_id = ? AND status = 'pending' AND expires_at > ?",
    ).bind(userId, now, operation.id, userId, now).run()
    if (transition.meta.changes !== 1) return jsonError("Operation was already handled", 409)
    await addEvent(env, operation.id, userId, "approved", { approved_at: now })
  }

  const payload = JSON.parse(operation.payload_json) as { status?: TaskStatus }
  const expected = JSON.parse(operation.expected_state_json) as { status?: TaskStatus }
  if (!payload.status || !VALID_TASK_STATUSES.includes(payload.status) ||
      !expected.status || !VALID_TASK_STATUSES.includes(expected.status)) {
    await env.DB.prepare(
      "UPDATE ai_operations SET status = 'failed', failure_reason = ? WHERE id = ? AND status = 'approved'",
    ).bind("Stored operation payload is invalid", operation.id).run()
    await addEvent(env, operation.id, userId, "failed", { reason: "Stored operation payload is invalid" })
    return jsonError("Stored operation is invalid", 500)
  }

  const update = await env.DB.prepare(
    "UPDATE tasks SET status = ?, updated_at = ? WHERE id = ? AND status = ? AND EXISTS (SELECT 1 FROM ai_operations WHERE id = ? AND status = 'approved')",
  ).bind(payload.status, now, operation.resource_id, expected.status, operation.id).run()

  if (update.meta.changes !== 1) {
    const reason = "Task changed after proposal; review the latest task state and create a new proposal"
    const failed = await env.DB.prepare(
      "UPDATE ai_operations SET status = 'failed', failure_reason = ? WHERE id = ? AND status = 'approved'",
    ).bind(reason, operation.id).run()
    if (failed.meta.changes === 1) {
      await addEvent(env, operation.id, userId, "failed", { reason })
    }
    return jsonError(reason, 409)
  }

  const result = { task_id: operation.resource_id, from_status: expected.status, to_status: payload.status }
  const finalized = await env.DB.prepare(
    "UPDATE ai_operations SET status = 'executed', executed_at = ?, result_json = ? WHERE id = ? AND status = 'approved'",
  ).bind(now, JSON.stringify(result), operation.id).run()
  if (finalized.meta.changes !== 1) {
    return jsonError("Operation state changed during execution; refresh the operation history", 409)
  }
  await addEvent(env, operation.id, userId, "executed", result)

  return Response.json({ operation: { id: operation.id, status: "executed", result } })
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
      "SELECT id, operation_type, resource_id, source_message_id, payload_json, expected_state_json, status, created_at, expires_at, approved_at, executed_at, failure_reason FROM ai_operations WHERE user_id = ? ORDER BY created_at DESC LIMIT 30",
    ).bind(userId).all<Pick<OperationRow, "id" | "operation_type" | "resource_id" | "source_message_id" | "payload_json" | "expected_state_json" | "status" | "created_at" | "expires_at" | "approved_at" | "executed_at" | "failure_reason">>()
    return Response.json({ operations: result.results.map(item => ({
      id: item.id,
      type: item.operation_type,
      task_id: item.resource_id,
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
      "SELECT * FROM ai_operations WHERE id = ? AND user_id = ?",
    ).bind(operationId, userId).first<OperationRow>()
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
      "SELECT id FROM ai_operations WHERE id = ? AND user_id = ?",
    ).bind(pathParts[0], userId).first<{ id: string }>()
    if (!operation) return jsonError("Operation not found", 404)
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
