declare const __D1_MIGRATIONS__: string

import { applyD1Migrations, env } from "cloudflare:test"
import { afterEach, beforeAll, describe, expect, it } from "vitest"
import { createSession } from "../src/lib/session"
import { handleCalendarSync } from "../src/routes/calendar-sync"

const userIds: string[] = []
const sessionIds: string[] = []
const eventIds: string[] = []
const taskIds: string[] = []
const submissionIds: string[] = []

beforeAll(async () => {
  await applyD1Migrations(env.DB, JSON.parse(__D1_MIGRATIONS__))
})

afterEach(async () => {
  for (const id of eventIds.splice(0)) {
    await env.DB.prepare("DELETE FROM calendar_events WHERE id = ?").bind(id).run()
  }
  for (const id of taskIds.splice(0)) {
    await env.DB.prepare("DELETE FROM tasks WHERE id = ?").bind(id).run()
  }
  for (const id of submissionIds.splice(0)) {
    await env.DB.prepare("DELETE FROM submissions WHERE id = ?").bind(id).run()
  }
  for (const id of sessionIds.splice(0)) {
    await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(id).run()
  }
  for (const id of userIds.splice(0)) {
    await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(id).run()
  }
})

async function createUser(): Promise<{ userId: string; cookie: string }> {
  const userId = crypto.randomUUID()
  userIds.push(userId)
  await env.DB.prepare(
    "INSERT INTO users (id, student_number, name, nickname) VALUES (?, ?, ?, NULL)",
  ).bind(userId, "calendar-feed-test-" + userId, "カレンダーフィードテスト").run()
  const sessionId = await createSession(env, userId)
  sessionIds.push(sessionId)
  return { userId, cookie: "session_id=" + sessionId }
}

async function grantPermission(userId: string, permissionKey: string): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO user_permissions (user_id, permission_id, effect) " +
    "SELECT ?, id, 'allow' FROM permissions WHERE key = ?",
  ).bind(userId, permissionKey).run()
}

function request(method: string, path: string, cookie?: string, body?: unknown): Request {
  return new Request("https://api.example.com/api/calendar-sync" + path, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

describe("Personal calendar subscription feed", () => {
  it("requires authentication for feed settings", async () => {
    const response = await handleCalendarSync(
      request("GET", "/settings"),
      env,
      ["settings"],
    )
    expect(response.status).toBe(401)
  })

  it("issues a private token and publishes class calendar events", async () => {
    const owner = await createUser()
    const other = await createUser()
    await grantPermission(owner.userId, "schedule.view")

    const ownerEventId = crypto.randomUUID()
    const otherEventId = crypto.randomUUID()
    eventIds.push(ownerEventId, otherEventId)
    const now = new Date().toISOString()
    for (const [id, title, description, userId, startsAt, endsAt, isAllDay] of [
      [ownerEventId, "公開予定テスト", "説明1\rX-ALT-DESC:injected", owner.userId, "2026-12-24T15:00:00.000Z", "2026-12-24T15:00:00.000Z", 1],
      [otherEventId, "別ユーザーの予定テスト", null, other.userId, now, null, 0],
    ] as Array<[string, string, string | null, string, string, string | null, number]>) {
      await env.DB.prepare(
        "INSERT INTO calendar_events (id, title, description, starts_at, ends_at, is_all_day, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(id, title, description, startsAt, endsAt, isAllDay, userId, now, now).run()
    }

    const issued = await handleCalendarSync(
      request("POST", "/token", owner.cookie),
      env,
      ["token"],
    )
    expect(issued.status).toBe(200)
    const issuedData = await issued.json() as { feed_url: string }
    const token = issuedData.feed_url.split("/").pop() || ""

    await handleCalendarSync(
      request("PUT", "/settings", owner.cookie, {
        enabled: true,
        include_events: true,
        include_tasks: false,
        include_submissions: false,
      }),
      env,
      ["settings"],
    )

    const feed = await handleCalendarSync(
      request("GET", "/feed/" + token),
      env,
      ["feed", token],
    )
    const body = await feed.text()

    expect(feed.status).toBe(200)
    expect(feed.headers.get("Content-Type")).toContain("text/calendar")
    expect(body).toContain("公開予定テスト")
    expect(body).toContain("DTSTART;VALUE=DATE:20261225")
    expect(body).toContain("DTEND;VALUE=DATE:20261226")
    expect(body).toContain("別ユーザーの予定テスト")
    expect(body).toContain("DESCRIPTION:説明1\\nX-ALT-DESC\:injected")
    expect(body).not.toContain("DESCRIPTION:説明1\rX-ALT-DESC")
  })

  it("persists independent all-or-assigned scopes and applies them to the feed", async () => {
    const owner = await createUser()
    await grantPermission(owner.userId, "tasks.view")
    await grantPermission(owner.userId, "submissions.view")

    const assignedTaskId = crypto.randomUUID()
    const unassignedTaskId = crypto.randomUUID()
    taskIds.push(assignedTaskId, unassignedTaskId)
    for (const [id, title] of [
      [assignedTaskId, "担当タスク"],
      [unassignedTaskId, "全体タスク"],
    ]) {
      await env.DB.prepare(
        "INSERT INTO tasks (id, title, scope, status, due_at, created_by) VALUES (?, ?, 'class', 'todo', '2026-12-30', ?)",
      ).bind(id, title, owner.userId).run()
    }
    await env.DB.prepare(
      "INSERT INTO task_assignees (task_id, user_id) VALUES (?, ?)",
    ).bind(assignedTaskId, owner.userId).run()

    const submissionId = crypto.randomUUID()
    submissionIds.push(submissionId)
    await env.DB.prepare(
      "INSERT INTO submissions (id, title, destination, due_at, assigned_role_id, status, created_by) VALUES (?, ?, ?, ?, NULL, 'preparing', ?)",
    ).bind(submissionId, "全体提出物", "担当者", "2026-12-31", owner.userId).run()

    const issued = await handleCalendarSync(
      request("POST", "/token", owner.cookie),
      env,
      ["token"],
    )
    const issuedData = await issued.json() as { feed_url: string }
    const token = issuedData.feed_url.split("/").pop() || ""

    const update = await handleCalendarSync(
      request("PUT", "/settings", owner.cookie, {
        enabled: true,
        include_events: false,
        include_tasks: true,
        include_submissions: true,
        task_sync_scope: "all",
        submission_sync_scope: "all",
      }),
      env,
      ["settings"],
    )
    expect(update.status).toBe(200)
    const allFeed = await handleCalendarSync(
      request("GET", "/feed/" + token),
      env,
      ["feed", token],
    )
    const allBody = await allFeed.text()
    expect(allBody).toContain("担当タスク")
    expect(allBody).toContain("全体タスク")
    expect(allBody).toContain("全体提出物")

    const assignedUpdate = await handleCalendarSync(
      request("PUT", "/settings", owner.cookie, {
        task_sync_scope: "assigned",
        submission_sync_scope: "assigned",
      }),
      env,
      ["settings"],
    )
    expect(assignedUpdate.status).toBe(200)
    const assignedFeed = await handleCalendarSync(
      request("GET", "/feed/" + token),
      env,
      ["feed", token],
    )
    const assignedBody = await assignedFeed.text()
    expect(assignedBody).toContain("担当タスク")
    expect(assignedBody).not.toContain("全体タスク")
    expect(assignedBody).not.toContain("全体提出物")

    const settingsResponse = await handleCalendarSync(
      request("GET", "/settings", owner.cookie),
      env,
      ["settings"],
    )
    const settingsData = await settingsResponse.json() as {
      settings: { task_sync_scope: string; submission_sync_scope: string }
    }
    expect(settingsData.settings.task_sync_scope).toBe("assigned")
    expect(settingsData.settings.submission_sync_scope).toBe("assigned")
  })

  it("rejects invalid synchronization scopes", async () => {
    const owner = await createUser()
    const response = await handleCalendarSync(
      request("PUT", "/settings", owner.cookie, { task_sync_scope: "everyone" }),
      env,
      ["settings"],
    )
    expect(response.status).toBe(400)
  })

  it("disables a revoked feed token", async () => {
    const user = await createUser()
    const issued = await handleCalendarSync(
      request("POST", "/token", user.cookie),
      env,
      ["token"],
    )
    const issuedData = await issued.json() as { feed_url: string }
    const token = issuedData.feed_url.split("/").pop() || ""

    await handleCalendarSync(
      request("DELETE", "/token", user.cookie),
      env,
      ["token"],
    )

    const feed = await handleCalendarSync(
      request("GET", "/feed/" + token),
      env,
      ["feed", token],
    )
    expect(feed.status).toBe(404)
  })
})
