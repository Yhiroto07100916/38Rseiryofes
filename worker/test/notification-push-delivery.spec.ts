declare const __D1_MIGRATIONS__: string

import { applyD1Migrations, env } from "cloudflare:test"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { canAccessNotificationTarget, processDueNotificationPushDeliveries } from "../src/routes/push"
import { reenqueueNewsNotificationPushDeliveries } from "../src/lib/notifications"

const userIds: string[] = []
const notificationIds: string[] = []
const subscriptionIds: string[] = []
const surveyIds: string[] = []
const calendarEventIds: string[] = []
const taskIds: string[] = []
const newsIds: string[] = []

let pushEnv: Env

function toBase64Url(bytes: Uint8Array): string {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, JSON.parse(__D1_MIGRATIONS__))
  const keys = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )
  const privateKey = await crypto.subtle.exportKey("jwk", keys.privateKey)
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey))
  pushEnv = Object.assign(Object.create(env), {
    VAPID_PUBLIC_KEY: toBase64Url(publicKey),
    VAPID_PRIVATE_KEY: JSON.stringify(privateKey),
  }) as Env
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const id of newsIds.splice(0)) {
    await env.DB.prepare("DELETE FROM news WHERE id = ?").bind(id).run()
  }
  for (const id of notificationIds.splice(0)) {
    await env.DB.prepare("DELETE FROM notifications WHERE id = ?").bind(id).run()
  }
  for (const id of calendarEventIds.splice(0)) {
    await env.DB.prepare("DELETE FROM calendar_events WHERE id = ?").bind(id).run()
  }
  for (const id of surveyIds.splice(0)) {
    await env.DB.prepare("DELETE FROM surveys WHERE id = ?").bind(id).run()
  }
  for (const id of taskIds.splice(0)) {
    await env.DB.prepare("DELETE FROM tasks WHERE id = ?").bind(id).run()
  }
  for (const id of subscriptionIds.splice(0)) {
    await env.DB.prepare("DELETE FROM push_subscriptions WHERE id = ?").bind(id).run()
  }
  for (const id of userIds.splice(0)) {
    await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(id).run()
  }
})

async function createUser(name: string, permissions: string[] = []): Promise<string> {
  const id = crypto.randomUUID()
  userIds.push(id)
  await env.DB.prepare(
    "INSERT INTO users (id, student_number, name, nickname) VALUES (?, ?, ?, NULL)",
  ).bind(id, "notification-push-" + id, name).run()
  for (const permission of permissions) {
    await env.DB.prepare(
      "INSERT INTO user_permissions (user_id, permission_id, effect) " +
      "SELECT ?, id, 'allow' FROM permissions WHERE key = ?",
    ).bind(id, permission).run()
  }
  return id
}

function deliveryFor(input: {
  recipientId: string
  category: string
  eventKey: string
  entityType: string
  entityId: string
  targetUrl: string
  requiredPermission?: string | null
  dedupeKey?: string
}): Parameters<typeof canAccessNotificationTarget>[1] {
  return {
    delivery_id: crypto.randomUUID(),
    notification_id: crypto.randomUUID(),
    subscription_id: crypto.randomUUID(),
    attempt_count: 0,
    endpoint: "https://fcm.googleapis.com/fcm/send/test",
    p256dh: "test",
    auth: "test",
    title: "テスト通知",
    body: "本文",
    target_url: input.targetUrl,
    recipient_user_id: input.recipientId,
    category: input.category,
    event_key: input.eventKey,
    dedupe_key: input.dedupeKey ?? input.eventKey + ":" + input.entityId,
    required_permission: input.requiredPermission ?? null,
    entity_type: input.entityType,
    entity_id: input.entityId,
  }
}

async function createNewsDeliveryFixture() {
  const recipientId = await createUser("Push配信テスト受信者", ["news.view"])
  const actorId = await createUser("Push配信テスト作成者", ["news.view"])
  const newsId = crypto.randomUUID()
  const notificationId = crypto.randomUUID()
  const subscriptionId = crypto.randomUUID()
  const endpoint = "https://fcm.googleapis.com/fcm/send/" + crypto.randomUUID()
  newsIds.push(newsId)
  notificationIds.push(notificationId)
  subscriptionIds.push(subscriptionId)

  await env.DB.prepare(
    "INSERT INTO news (id, title, detail, author, created_by) VALUES (?, ?, ?, ?, ?)",
  ).bind(newsId, "配信テスト", "通知センターのPush配信テスト本文", "テスト", actorId).run()
  await env.DB.prepare(
    "INSERT INTO notifications (id, recipient_user_id, event_key, category, title, body, target_url, actor_user_id, entity_type, entity_id, dedupe_key, is_personal, expires_at) " +
    "VALUES (?, ?, 'news.created', 'news', '配信テスト', '本文', ?, ?, 'news', ?, ?, 1, datetime('now', '+90 days'))",
  ).bind(notificationId, recipientId, "/news/" + newsId, actorId, newsId, "news.created:" + newsId).run()
  const subscriptionKeys = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  )
  const p256dh = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", subscriptionKeys.publicKey)))
  const authKey = toBase64Url(crypto.getRandomValues(new Uint8Array(16)))
  await env.DB.prepare(
    "INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?, ?)",
  ).bind(subscriptionId, recipientId, endpoint, p256dh, authKey).run()
  await env.DB.prepare(
    "INSERT INTO notification_push_deliveries (id, notification_id, subscription_id, status, attempt_count, next_attempt_at) " +
    "VALUES (?, ?, ?, 'pending', 0, datetime('now', '-1 minute'))",
  ).bind(crypto.randomUUID(), notificationId, subscriptionId).run()
  return { newsId, notificationId, subscriptionId }
}

describe("notification Push delivery account isolation", () => {
  it("suppresses an attendance reminder if the recipient answers before Push delivery", async () => {
    const recipientId = await createUser("出欠回答済みユーザー")
    const eventId = crypto.randomUUID()
    const startsAt = new Date(Date.now() + 60 * 60_000).toISOString()
    calendarEventIds.push(eventId)

    await env.DB.prepare(
      "INSERT INTO user_permissions (user_id, permission_id, effect) " +
      "SELECT ?, id, 'allow' FROM permissions WHERE key = 'schedule.view'",
    ).bind(recipientId).run()
    await env.DB.prepare(
      "INSERT INTO calendar_events (id, title, starts_at, is_all_day, created_by) VALUES (?, ?, ?, 0, ?)",
    ).bind(eventId, "出欠リマインダーテスト", startsAt, recipientId).run()
    await env.DB.prepare(
      "INSERT INTO calendar_event_attendance (event_id, user_id, status) VALUES (?, ?, 'attending')",
    ).bind(eventId, recipientId).run()

    const delivery = {
      delivery_id: crypto.randomUUID(),
      notification_id: crypto.randomUUID(),
      subscription_id: crypto.randomUUID(),
      attempt_count: 0,
      endpoint: "https://fcm.googleapis.com/fcm/send/test",
      p256dh: "test-p256dh",
      auth: "test-auth",
      title: "出欠を回答してください",
      body: "予定",
      target_url: "/calendar",
      recipient_user_id: recipientId,
      category: "calendar",
      event_key: "calendar.attendance_reminder_1h",
      dedupe_key: "calendar.attendance_reminder_1h:" + eventId + ":" + startsAt + ":1h",
      required_permission: "schedule.view",
      entity_type: "calendar_event",
      entity_id: eventId,
    }

    expect(await canAccessNotificationTarget(env, delivery)).toBe(false)

    await env.DB.prepare(
      "UPDATE calendar_event_attendance SET status = 'undecided' WHERE event_id = ? AND user_id = ?",
    ).bind(eventId, recipientId).run()
    expect(await canAccessNotificationTarget(env, delivery)).toBe(true)
  })

  it("suppresses survey publication Push after respondent permission is revoked", async () => {
    const creatorId = await createUser("アンケート作成者")
    const recipientId = await createUser("閲覧のみ", ["surveys.view"])
    const surveyId = crypto.randomUUID()
    surveyIds.push(surveyId)
    await env.DB.prepare(
      "INSERT INTO surveys (id, title, status, created_by) VALUES (?, ?, 'published', ?)",
    ).bind(surveyId, "回答アンケート", creatorId).run()

    const allowed = await canAccessNotificationTarget(env, deliveryFor({
      recipientId,
      category: "surveys",
      eventKey: "surveys.published",
      entityType: "survey",
      entityId: surveyId,
      targetUrl: "/surveys?open=" + surveyId,
    }))

    expect(allowed).toBe(false)
  })

  it("suppresses timed reminders after an event becomes all-day", async () => {
    const creatorId = await createUser("予定作成者")
    const recipientId = await createUser("予定閲覧者", ["schedule.view"])
    const eventId = crypto.randomUUID()
    const startsAt = new Date(Date.now() + 24 * 60 * 60_000).toISOString()
    calendarEventIds.push(eventId)
    await env.DB.prepare(
      "INSERT INTO calendar_events (id, title, starts_at, is_all_day, created_by) VALUES (?, ?, ?, 1, ?)",
    ).bind(eventId, "終日予定", startsAt, creatorId).run()

    const allowed = await canAccessNotificationTarget(env, deliveryFor({
      recipientId,
      category: "calendar",
      eventKey: "calendar.reminder_24h",
      entityType: "calendar_event",
      entityId: eventId,
      targetUrl: "/calendar/" + eventId,
      requiredPermission: "schedule.view",
      dedupeKey: "calendar.reminder_24h:" + eventId + ":" + startsAt + ":24h",
    }))

    expect(allowed).toBe(false)
  })

  it("still delivers assignment removal notices after task access is lost", async () => {
    const creatorId = await createUser("タスク作成者")
    const removedAssigneeId = await createUser("担当解除されたユーザー", ["tasks.view"])
    const taskId = crypto.randomUUID()
    taskIds.push(taskId)
    await env.DB.prepare(
      "INSERT INTO tasks (id, title, scope, status, priority, created_by) VALUES (?, ?, 'class', 'todo', 'medium', ?)",
    ).bind(taskId, "担当解除通知テスト", creatorId).run()

    const allowed = await canAccessNotificationTarget(env, deliveryFor({
      recipientId: removedAssigneeId,
      category: "tasks",
      eventKey: "task.assignee_removed",
      entityType: "task",
      entityId: taskId,
      targetUrl: "/tasks",
    }))

    expect(allowed).toBe(true)
  })

  it("requeues original news notifications through the unified queue and excludes the operator", async () => {
    const recipientId = await createUser("お知らせ受信者", ["news.view"])
    const operatorId = await createUser("再通知実行者", ["news.view"])
    const newsId = crypto.randomUUID()
    const notificationId = crypto.randomUUID()
    const subscriptionId = crypto.randomUUID()
    notificationIds.push(notificationId)
    subscriptionIds.push(subscriptionId)

    await env.DB.prepare(
      "INSERT INTO notifications (id, recipient_user_id, event_key, category, title, body, target_url, actor_user_id, entity_type, entity_id, dedupe_key, is_personal, expires_at) " +
      "VALUES (?, ?, 'news.created', 'news', '再通知テスト', '本文', ?, ?, 'news', ?, ?, 1, datetime('now', '+90 days'))",
    ).bind(notificationId, recipientId, "/news/" + newsId, operatorId, newsId, "news.created:" + newsId).run()

    await env.DB.prepare(
      "INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?, ?)",
    ).bind(subscriptionId, recipientId, "https://fcm.googleapis.com/fcm/send/" + crypto.randomUUID(), "test-p256dh", "test-auth").run()

    const queued = await reenqueueNewsNotificationPushDeliveries(pushEnv, newsId, operatorId)
    expect(queued).toBe(1)

    const deliveries = await env.DB.prepare(
      "SELECT notification_id, subscription_id, status FROM notification_push_deliveries WHERE notification_id = ?",
    ).bind(notificationId).all<{ notification_id: string; subscription_id: string; status: string }>()

    expect(deliveries.results).toEqual([{
      notification_id: notificationId,
      subscription_id: subscriptionId,
      status: "pending",
    }])

    const operatorNotifications = await env.DB.prepare(
      "SELECT id FROM notifications WHERE recipient_user_id = ? AND entity_type = 'news' AND entity_id = ?",
    ).bind(operatorId, newsId).all()
    expect(operatorNotifications.results).toHaveLength(0)
  })

  it("respects global and news-category Push opt-outs during re-notification", async () => {
    const allowedUserId = await createUser("再通知を許可したユーザー", ["news.view"])
    const globalOptOutUserId = await createUser("全体Push停止ユーザー", ["news.view"])
    const categoryOptOutUserId = await createUser("ニュースPush停止ユーザー", ["news.view"])
    const operatorId = await createUser("再通知実行者", ["news.view"])
    const newsId = crypto.randomUUID()
    const recipients = [
      { userId: allowedUserId },
      { userId: globalOptOutUserId },
      { userId: categoryOptOutUserId },
    ]

    for (const recipient of recipients) {
      const notificationId = crypto.randomUUID()
      const subscriptionId = crypto.randomUUID()
      notificationIds.push(notificationId)
      subscriptionIds.push(subscriptionId)
      await env.DB.prepare(
        "INSERT INTO notifications (id, recipient_user_id, event_key, category, title, body, target_url, actor_user_id, entity_type, entity_id, dedupe_key, is_personal, expires_at) " +
        "VALUES (?, ?, 'news.created', 'news', '再通知設定テスト', '本文', ?, ?, 'news', ?, ?, 1, datetime('now', '+90 days'))",
      ).bind(notificationId, recipient.userId, "/news/" + newsId, operatorId, newsId, "news.created:" + newsId).run()
      await env.DB.prepare(
        "INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?, ?)",
      ).bind(subscriptionId, recipient.userId, "https://fcm.googleapis.com/fcm/send/" + crypto.randomUUID(), "test-p256dh", "test-auth").run()
    }

    await env.DB.prepare(
      "INSERT INTO notification_user_settings (user_id, global_push_enabled) VALUES (?, 0)",
    ).bind(globalOptOutUserId).run()
    await env.DB.prepare(
      "INSERT INTO notification_category_settings (user_id, category, push_enabled) VALUES (?, 'news', 0)",
    ).bind(categoryOptOutUserId).run()

    const queued = await reenqueueNewsNotificationPushDeliveries(pushEnv, newsId, operatorId)
    expect(queued).toBe(1)
    const deliveries = await env.DB.prepare(
      "SELECT n.recipient_user_id, d.status FROM notification_push_deliveries d " +
      "INNER JOIN notifications n ON n.id = d.notification_id " +
      "WHERE n.entity_type = 'news' AND n.entity_id = ?",
    ).bind(newsId).all<{ recipient_user_id: string; status: string }>()
    expect(deliveries.results).toEqual([{ recipient_user_id: allowedUserId, status: "pending" }])
  })
  it("does not send an old account's notification to a subscription reassigned to another account", async () => {
    const recipientId = await createUser("通知の受信者")
    const currentSubscriptionOwnerId = await createUser("現在の端末所有者")
    const notificationId = crypto.randomUUID()
    const subscriptionId = crypto.randomUUID()
    const endpoint = "https://fcm.googleapis.com/fcm/send/" + crypto.randomUUID()
    notificationIds.push(notificationId)
    subscriptionIds.push(subscriptionId)

    await env.DB.prepare(
      "INSERT INTO notifications (id, recipient_user_id, event_key, category, title, body, target_url, dedupe_key, expires_at) " +
      "VALUES (?, ?, 'tasks.created', 'tasks', 'テスト通知', '本文', '/tasks/test', ?, datetime('now', '+90 days'))",
    ).bind(notificationId, recipientId, "test:" + notificationId).run()

    await env.DB.prepare(
      "INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?, ?)",
    ).bind(subscriptionId, currentSubscriptionOwnerId, endpoint, "test-p256dh", "test-auth").run()

    await env.DB.prepare(
      "INSERT INTO notification_push_deliveries (id, notification_id, subscription_id, status, attempt_count, next_attempt_at) " +
      "VALUES (?, ?, ?, 'pending', 0, CURRENT_TIMESTAMP)",
    ).bind(crypto.randomUUID(), notificationId, subscriptionId).run()

    const fetchMock = vi.fn(async () => new Response(null, { status: 201 }))
    vi.stubGlobal("fetch", fetchMock)

    await processDueNotificationPushDeliveries(pushEnv)

    expect(fetchMock).not.toHaveBeenCalled()

    const delivery = await env.DB.prepare(
      "SELECT status FROM notification_push_deliveries WHERE notification_id = ?",
    ).bind(notificationId).first<{ status: string }>()
    expect(delivery?.status).toBe("failed")
  })
  it("sends a due news Push through the unified delivery queue", async () => {
    const fixture = await createNewsDeliveryFixture()
    const fetchMock = vi.fn(async () => new Response(null, { status: 201 }))
    vi.stubGlobal("fetch", fetchMock)

    await processDueNotificationPushDeliveries(pushEnv)

    const delivery = await env.DB.prepare(
      "SELECT status, attempt_count FROM notification_push_deliveries WHERE notification_id = ?",
    ).bind(fixture.notificationId).first<{ status: string; attempt_count: number }>()
    expect(delivery).toEqual({ status: "sent", attempt_count: 1 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("schedules a retry after a temporary unified Push delivery failure", async () => {
    const fixture = await createNewsDeliveryFixture()
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })))

    await processDueNotificationPushDeliveries(pushEnv)

    const delivery = await env.DB.prepare(
      "SELECT status, attempt_count, last_error FROM notification_push_deliveries WHERE notification_id = ?",
    ).bind(fixture.notificationId).first<{ status: string; attempt_count: number; last_error: string | null }>()
    expect(delivery?.status).toBe("pending")
    expect(delivery?.attempt_count).toBe(1)
    expect(delivery?.last_error).toBe("Push service returned 503")
  })

  it("marks a unified Push delivery failed after the fourth temporary failure", async () => {
    const fixture = await createNewsDeliveryFixture()
    const fetchMock = vi.fn(async () => new Response(null, { status: 503 }))
    vi.stubGlobal("fetch", fetchMock)

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      if (attempt > 1) {
        await env.DB.prepare(
          "UPDATE notification_push_deliveries SET next_attempt_at = datetime('now', '-1 minute') WHERE notification_id = ?",
        ).bind(fixture.notificationId).run()
      }
      await processDueNotificationPushDeliveries(pushEnv)
    }

    const delivery = await env.DB.prepare(
      "SELECT status, attempt_count, last_error FROM notification_push_deliveries WHERE notification_id = ?",
    ).bind(fixture.notificationId).first<{ status: string; attempt_count: number; last_error: string | null }>()
    expect(delivery).toEqual({
      status: "failed",
      attempt_count: 4,
      last_error: "Push service returned 503",
    })
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it.each([404, 410])("removes an expired subscription after Push service returns %i", async (status) => {
    const fixture = await createNewsDeliveryFixture()
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status })))

    await processDueNotificationPushDeliveries(pushEnv)

    const subscription = await env.DB.prepare(
      "SELECT id FROM push_subscriptions WHERE id = ?",
    ).bind(fixture.subscriptionId).first()
    expect(subscription).toBeNull()
  })


})
