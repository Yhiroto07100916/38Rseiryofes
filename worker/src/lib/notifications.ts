import { getUsersWithPermission } from "./authz"
import { enqueueNotificationPushDeliveries, processDueNotificationPushDeliveries } from "../routes/push"

export interface CreateNotificationsInput {
  recipientUserIds: string[]
  eventKey: string
  category: string
  title: string
  body?: string
  targetUrl?: string | null
  requiredPermission?: string | null
  activityPermission?: string | null
  activityRecipientUserIds?: string[]
  actorUserId?: string | null
  entityType?: string | null
  entityId?: string | null
  dedupeKey: string
}

const ACTIVITY_PERMISSIONS_BY_CATEGORY: Record<string, string[]> = {
  tasks: ["tasks.view"],
  calendar: ["schedule.view"],
  submissions: ["submissions.view"],
  news: ["news.view"],
  surveys: ["surveys.view"],
  decisions: ["decisions.view"],
  equipment: ["equipment.view"],
  tool_rental: ["tool_rental.view"],
  accounting: ["accounting.view"],
  milk_collection: ["milk_collection.view"],
  wishlist: ["wishlist.view"],
}

export async function createNotificationsForUsers(
  env: Env,
  input: CreateNotificationsInput,
): Promise<number> {
  // recipientUserIds は従来どおり、個人宛て通知・Pushの対象者。
  const personalRecipientIds = new Set([...new Set(input.recipientUserIds)].filter(Boolean))

  // 閲覧権限を持つユーザーには活動記録も残す。権限が取得できない場合でも
  // 個人宛て通知の作成は継続し、Push対象を誤って広げない。
  // 期限リマインダー等のシステム通知は、行動履歴ではないため対象者だけに残す。
  const isActivityEvent = !/(?:reminder|deadline|due_soon|timer_end|overdue)/i.test(input.eventKey)
  const permissionKeys = !isActivityEvent
    ? []
    : input.activityPermission
      ? [input.activityPermission]
      : (ACTIVITY_PERMISSIONS_BY_CATEGORY[input.category] ?? [])
  const activityRecipientIds = new Set<string>(
    isActivityEvent ? (input.activityRecipientUserIds ?? []).filter(Boolean) : [],
  )

  for (const permission of permissionKeys) {
    try {
      const users = await getUsersWithPermission(env, permission)
      for (const userId of users) activityRecipientIds.add(userId)
    } catch (error) {
      console.error("Failed to resolve notification activity audience:", permission, error)
    }
  }

  const recipientIds = [...new Set([
    ...personalRecipientIds,
    ...activityRecipientIds,
  ])]
  if (recipientIds.length === 0) return 0

  const results = await env.DB.batch(
    recipientIds.map(userId => env.DB.prepare(
      "INSERT OR IGNORE INTO notifications (" +
      "id, recipient_user_id, event_key, category, title, body, target_url, required_permission, actor_user_id, entity_type, entity_id, dedupe_key, is_personal, expires_at, read_updated_at" +
      ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+90 days'), CURRENT_TIMESTAMP)",
    ).bind(
      crypto.randomUUID(),
      userId,
      input.eventKey,
      input.category,
      input.title,
      input.body ?? "",
      input.targetUrl ?? null,
      input.requiredPermission ?? null,
      input.actorUserId ?? null,
      input.entityType ?? null,
      input.entityId ?? null,
      input.dedupeKey,
      personalRecipientIds.has(userId) ? 1 : 0,
    )),
  )

  let createdCount = 0
  let createdPersonalCount = 0
  for (let index = 0; index < recipientIds.length; index += 1) {
    if ((results[index]?.meta?.changes ?? 0) !== 1) continue
    createdCount += 1

    // 活動記録はアプリ内だけに保存し、Push配信キューには入れない。
    if (!personalRecipientIds.has(recipientIds[index]!)) continue
    createdPersonalCount += 1

    const notification = await env.DB.prepare(
      "SELECT id FROM notifications WHERE recipient_user_id = ? AND dedupe_key = ?",
    ).bind(recipientIds[index], input.dedupeKey).first<{ id: string }>()

    if (notification) {
      try {
        await enqueueNotificationPushDeliveries(env, notification.id)
      } catch (error) {
        console.error("Failed to enqueue notification Push delivery:", error)
      }
    }
  }

  if (createdCount > 0) {
    // 通知の作成直後にPush配信を開始する。失敗分はキューに残り、Cronで再試行する。
    try {
      await processDueNotificationPushDeliveries(env)
    } catch (error) {
      console.error("Failed to start notification Push delivery:", error)
    }
  }

  return createdCount
}


/**
 * Requeue the original personal news notifications without creating new
 * in-app notification records. The original notification remains the source
 * of truth; current permission and Push settings are evaluated at enqueue time.
 */
export async function reenqueueNewsNotificationPushDeliveries(
  env: Env,
  newsId: string,
  operatorUserId: string,
): Promise<number> {
  const eligibleUserIds = (await getUsersWithPermission(env, "news.view"))
    .filter(userId => userId !== operatorUserId)

  if (eligibleUserIds.length === 0) return 0

  let queued = 0
  // Stay below D1's bound-parameter limit even for a large audience.
  for (let offset = 0; offset < eligibleUserIds.length; offset += 90) {
    const userIds = eligibleUserIds.slice(offset, offset + 90)
    const placeholders = userIds.map(() => "?").join(", ")
    const result = await env.DB.prepare(
      "INSERT INTO notification_push_deliveries (" +
      "id, notification_id, subscription_id, status, attempt_count, next_attempt_at" +
      ") SELECT lower(hex(randomblob(16))), n.id, s.id, 'pending', 0, CURRENT_TIMESTAMP " +
      "FROM notifications n " +
      "INNER JOIN push_subscriptions s ON s.user_id = n.recipient_user_id " +
      "LEFT JOIN notification_user_settings us ON us.user_id = n.recipient_user_id " +
      "LEFT JOIN notification_category_settings cs " +
      "ON cs.user_id = n.recipient_user_id AND cs.category = 'news' " +
      "WHERE n.entity_type = 'news' AND n.entity_id = ? AND n.category = 'news' " +
      "AND n.is_personal = 1 AND n.recipient_user_id IN (" + placeholders + ") " +
      "AND COALESCE(us.global_push_enabled, 1) = 1 " +
      "AND COALESCE(cs.push_enabled, 1) = 1 " +
      "ON CONFLICT(notification_id, subscription_id) DO UPDATE SET " +
      "status = 'pending', attempt_count = 0, next_attempt_at = CURRENT_TIMESTAMP, " +
      "lease_until = NULL, last_error = NULL, updated_at = CURRENT_TIMESTAMP",
    ).bind(newsId, ...userIds).run()
    queued += result.meta?.changes ?? 0
  }

  return queued
}
