import { getSessionId, getSessionUser, type SessionUser } from "./session"
import {
  isFeaturePermissionEnabled,
  isFeaturePermissionEnabledForSettings,
  type FeatureSettings,
} from "./site-settings"

type AuthEnv = Pick<Env, "DB">

export interface AuthContext {
  user: SessionUser
  sessionId: string
}


export async function requireAuth(
  request: Request,
  env: AuthEnv,
): Promise<AuthContext | Response> {
  const sessionId = getSessionId(request)

  if (!sessionId) {
    return Response.json(
      { error: "Unauthorized" },
      { status: 401 },
    )
  }

  const user = await getSessionUser(request, env)

  if (!user) {
    return Response.json(
      { error: "Unauthorized" },
      { status: 401 },
    )
  }

  return {
    user,
    sessionId,
  }
}

export async function requireAccountRole(
  request: Request,
  env: AuthEnv,
  roleName: string,
): Promise<AuthContext | Response> {
  const auth = await requireAuth(request, env)

  if (auth instanceof Response) {
    return auth
  }

  const role = await env.DB
    .prepare(`
      SELECT 1
      FROM user_account_roles uar
      INNER JOIN account_roles ar
        ON ar.id = uar.account_role_id
      WHERE uar.user_id = ?
        AND ar.name = ?
      LIMIT 1
    `)
    .bind(auth.user.id, roleName)
    .first<{ 1: number }>()

  if (!role) {
    return Response.json(
      { error: "Forbidden" },
      { status: 403 },
    )
  }

  return auth
}

export async function getUserPermissions(
  env: AuthEnv,
  userId: string,
): Promise<string[]> {
  const result = await env.DB.prepare(`
    WITH admin_check AS (
      SELECT EXISTS (
        SELECT 1
        FROM user_account_roles uar
        INNER JOIN account_roles ar ON ar.id = uar.account_role_id
        WHERE uar.user_id = ? AND ar.name = 'admin'
      ) AS is_admin
    ),
    feature_setting AS (
      SELECT value FROM site_settings WHERE key = 'feature_settings' LIMIT 1
    ),
    user_effects AS (
      SELECT permission_id, effect
      FROM user_permissions
      WHERE user_id = ?
    ),
    role_assignments AS (
      SELECT ur.user_id, rp.permission_id, r.priority, rp.effect
      FROM user_roles ur
      INNER JOIN roles r ON r.id = ur.role_id
      INNER JOIN role_permissions rp ON rp.role_id = r.id
      WHERE ur.user_id = ?
      UNION ALL
      SELECT uar.user_id, arp.permission_id, ar.priority, arp.effect
      FROM user_account_roles uar
      INNER JOIN account_roles ar ON ar.id = uar.account_role_id
      INNER JOIN account_role_permissions arp ON arp.account_role_id = ar.id
      WHERE uar.user_id = ?
    ),
    role_best_priority AS (
      SELECT permission_id, MIN(priority) AS priority
      FROM role_assignments
      GROUP BY permission_id
    ),
    role_effects AS (
      SELECT
        ra.permission_id,
        CASE WHEN MAX(CASE WHEN ra.effect = 'allow' THEN 1 ELSE 0 END) = 1
          THEN 'allow' ELSE 'deny' END AS effect
      FROM role_assignments ra
      INNER JOIN role_best_priority rb
        ON rb.permission_id = ra.permission_id AND rb.priority = ra.priority
      GROUP BY ra.permission_id
    )
    SELECT
      p.key,
      CASE
        WHEN ac.is_admin = 1 THEN 1
        WHEN ue.effect IS NOT NULL THEN ue.effect = 'allow'
        WHEN re.effect IS NOT NULL THEN re.effect = 'allow'
        ELSE 0
      END AS allowed,
      (SELECT value FROM feature_setting) AS feature_settings_json
    FROM permissions p
    CROSS JOIN admin_check ac
    LEFT JOIN user_effects ue ON ue.permission_id = p.id
    LEFT JOIN role_effects re ON re.permission_id = p.id
    ORDER BY p.key
  `).bind(userId, userId, userId, userId).all<{
    key: string
    allowed: number
    feature_settings_json: string | null
  }>()

  let featureSettings: FeatureSettings = {}
  const rawSettings = result.results[0]?.feature_settings_json
  if (rawSettings) {
    try {
      const parsed: unknown = JSON.parse(rawSettings)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        featureSettings = parsed as FeatureSettings
      }
    } catch {
      featureSettings = {}
    }
  }

  return result.results
    .filter(row =>
      row.allowed === 1 &&
      isFeaturePermissionEnabledForSettings(featureSettings, row.key),
    )
    .map(row => row.key)
}

/**
 * Returns users with an effective permission. Individual assignments override
 * role assignments; activity and account roles share one priority scale.
 * At the best matching role priority, allow wins ties.
 */
export async function getUsersWithPermission(
  env: AuthEnv,
  permissionKey: string,
): Promise<string[]> {
  if (!(await isFeaturePermissionEnabled(env, permissionKey))) return []

  const result = await env.DB.prepare(`
    WITH target_permission AS (
      SELECT id FROM permissions WHERE key = ?
    ),
    admin_users AS (
      SELECT DISTINCT uar.user_id
      FROM user_account_roles uar
      INNER JOIN account_roles ar ON ar.id = uar.account_role_id
      WHERE ar.name = 'admin'
    ),
    user_effects AS (
      SELECT up.user_id, up.effect
      FROM user_permissions up
      INNER JOIN target_permission tp ON tp.id = up.permission_id
    ),
    role_assignments AS (
      SELECT ur.user_id, rp.permission_id, r.priority, rp.effect
      FROM user_roles ur
      INNER JOIN roles r ON r.id = ur.role_id
      INNER JOIN role_permissions rp ON rp.role_id = r.id
      INNER JOIN target_permission tp ON tp.id = rp.permission_id
      UNION ALL
      SELECT uar.user_id, arp.permission_id, ar.priority, arp.effect
      FROM user_account_roles uar
      INNER JOIN account_roles ar ON ar.id = uar.account_role_id
      INNER JOIN account_role_permissions arp ON arp.account_role_id = ar.id
      INNER JOIN target_permission tp ON tp.id = arp.permission_id
    ),
    role_best_priority AS (
      SELECT user_id, permission_id, MIN(priority) AS priority
      FROM role_assignments
      GROUP BY user_id, permission_id
    ),
    role_effects AS (
      SELECT
        ra.user_id,
        CASE WHEN MAX(CASE WHEN ra.effect = 'allow' THEN 1 ELSE 0 END) = 1
          THEN 'allow' ELSE 'deny' END AS effect
      FROM role_assignments ra
      INNER JOIN role_best_priority rb
        ON rb.user_id = ra.user_id
        AND rb.permission_id = ra.permission_id
        AND rb.priority = ra.priority
      GROUP BY ra.user_id, ra.permission_id
    )
    SELECT u.id
    FROM users u
    LEFT JOIN admin_users au ON au.user_id = u.id
    LEFT JOIN user_effects ue ON ue.user_id = u.id
    LEFT JOIN role_effects re ON re.user_id = u.id
    WHERE CASE
      WHEN au.user_id IS NOT NULL THEN 1
      WHEN ue.effect IS NOT NULL THEN ue.effect = 'allow'
      WHEN re.effect IS NOT NULL THEN re.effect = 'allow'
      ELSE 0
    END = 1
    ORDER BY u.id
  `).bind(permissionKey)
    .all<{ id: string }>()

  return result.results.map(row => row.id)
}

export async function hasPermission(
  env: AuthEnv,
  userId: string,
  permissionKey: string,
): Promise<boolean> {
  const result = await env.DB.prepare(`
    WITH feature_setting AS (
      SELECT value FROM site_settings WHERE key = 'feature_settings' LIMIT 1
    ),
    admin_check AS (
      SELECT EXISTS (
        SELECT 1
        FROM user_account_roles uar
        INNER JOIN account_roles ar ON ar.id = uar.account_role_id
        WHERE uar.user_id = ? AND ar.name = 'admin'
      ) AS is_admin
    ),
    user_effect AS (
      SELECT up.effect
      FROM user_permissions up
      INNER JOIN permissions p ON p.id = up.permission_id
      WHERE up.user_id = ? AND p.key = ?
      LIMIT 1
    ),
    role_assignments AS (
      SELECT rp.permission_id, r.priority, rp.effect
      FROM user_roles ur
      INNER JOIN roles r ON r.id = ur.role_id
      INNER JOIN role_permissions rp ON rp.role_id = r.id
      INNER JOIN permissions p ON p.id = rp.permission_id
      WHERE ur.user_id = ? AND p.key = ?
      UNION ALL
      SELECT arp.permission_id, ar.priority, arp.effect
      FROM user_account_roles uar
      INNER JOIN account_roles ar ON ar.id = uar.account_role_id
      INNER JOIN account_role_permissions arp ON arp.account_role_id = ar.id
      INNER JOIN permissions p ON p.id = arp.permission_id
      WHERE uar.user_id = ? AND p.key = ?
    ),
    best_priority AS (
      SELECT MIN(priority) AS priority FROM role_assignments
    ),
    role_effect AS (
      SELECT CASE
        WHEN MAX(CASE WHEN ra.effect = 'allow' THEN 1 ELSE 0 END) = 1
          THEN 'allow' ELSE 'deny' END AS effect
      FROM role_assignments ra
      CROSS JOIN best_priority bp
      WHERE ra.priority = bp.priority
      HAVING COUNT(*) > 0
    )
    SELECT
      CASE
        WHEN admin_check.is_admin = 1 THEN 1
        WHEN user_effect.effect IS NOT NULL THEN user_effect.effect = 'allow'
        WHEN role_effect.effect IS NOT NULL THEN role_effect.effect = 'allow'
        ELSE 0
      END AS allowed,
      (SELECT value FROM feature_setting) AS feature_settings_json
    FROM admin_check
    LEFT JOIN user_effect ON 1 = 1
    LEFT JOIN role_effect ON 1 = 1
  `).bind(userId, userId, permissionKey, userId, permissionKey, userId, permissionKey)
    .first<{ allowed: number; feature_settings_json: string | null }>()

  if (!result) return false

  let featureSettings: FeatureSettings = {}
  if (result.feature_settings_json) {
    try {
      const parsed: unknown = JSON.parse(result.feature_settings_json)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        featureSettings = parsed as FeatureSettings
      }
    } catch {
      featureSettings = {}
    }
  }

  if (!isFeaturePermissionEnabledForSettings(featureSettings, permissionKey)) {
    return false
  }
  return result.allowed === 1
}

export async function requirePermission(
  request: Request,
  env: AuthEnv,
  permissionKey: string,
): Promise<AuthContext | Response> {
  const auth = await requireAuth(request, env)

  if (auth instanceof Response) {
    return auth
  }

  const allowed = await hasPermission(
    env,
    auth.user.id,
    permissionKey,
  )

  if (!allowed) {
    return Response.json(
      {
        error: "Forbidden",
        permission: permissionKey,
      },
      { status: 403 },
    )
  }

  return auth
}
