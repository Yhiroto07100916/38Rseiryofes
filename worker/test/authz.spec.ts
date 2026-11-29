declare const __D1_MIGRATIONS__: string;

import { applyD1Migrations, env } from "cloudflare:test";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { getUserPermissions, getUsersWithPermission, hasPermission } from "../src/lib/authz";

const userIds: string[] = [];
const roleIds: string[] = [];
const accountRoleIds: string[] = [];

beforeAll(async () => {
  await applyD1Migrations(env.DB, JSON.parse(__D1_MIGRATIONS__));
});

afterEach(async () => {
  for (const userId of userIds.splice(0)) {
    await env.DB.prepare("DELETE FROM users WHERE id = ?")
      .bind(userId).run();
  }

  for (const roleId of roleIds.splice(0)) {
    await env.DB.prepare("DELETE FROM roles WHERE id = ?")
      .bind(roleId).run();
  }

  for (const roleId of accountRoleIds.splice(0)) {
    await env.DB.prepare("DELETE FROM account_roles WHERE id = ?")
      .bind(roleId).run();
  }
});

afterAll(async () => {
  for (const userId of userIds.splice(0)) {
    await env.DB.prepare("DELETE FROM users WHERE id = ?")
      .bind(userId).run();
  }
});

async function createUser() {
  const id = crypto.randomUUID();
  userIds.push(id);

  await env.DB.prepare(`
    INSERT INTO users (id, student_number, name, nickname)
    VALUES (?, ?, ?, NULL)
  `).bind(id, `authz-test-${id}`, "権限テストユーザー").run();

  return id;
}

async function createRole() {
  const id = crypto.randomUUID();
  roleIds.push(id);

  await env.DB.prepare(`
    INSERT INTO roles (id, name, description)
    VALUES (?, ?, ?)
  `).bind(id, `authz-test-role-${id}`, "権限テスト").run();

  return id;
}

async function createAccountRole(name?: string) {
  const id = crypto.randomUUID();
  accountRoleIds.push(id);

  await env.DB.prepare(`
    INSERT INTO account_roles (id, name, description)
    VALUES (?, ?, ?)
  `).bind(id, name ?? `authz-test-account-role-${id}`, "権限テスト").run();

  return id;
}

async function assignPermission(
  table: "user_permissions" | "role_permissions" | "account_role_permissions",
  ownerColumn: "user_id" | "role_id" | "account_role_id",
  ownerId: string,
  key: string,
  effect: "allow" | "deny",
) {
  const allowedTables: Record<string, string> = {
    user_permissions: "user_permissions",
    role_permissions: "role_permissions",
    account_role_permissions: "account_role_permissions",
  };
  const allowedColumns: Record<string, string> = {
    user_id: "user_id",
    role_id: "role_id",
    account_role_id: "account_role_id",
  };

  if (!allowedTables[table] || !allowedColumns[ownerColumn]) {
    throw new Error("Unsupported permission assignment");
  }

  await env.DB.prepare(`
    INSERT INTO ${table} (${ownerColumn}, permission_id, effect)
    SELECT ?, id, ?
    FROM permissions
    WHERE key = ?
  `).bind(ownerId, effect, key).run();
}

describe("hasPermission", () => {
  it("denies a user when no matching permission exists", async () => {
    const userId = await createUser();

    expect(await hasPermission(env, userId, "tasks.view")).toBe(false);
  });

  it("lets a user-specific allow override a role deny", async () => {
    const userId = await createUser();
    const roleId = await createRole();

    await env.DB.prepare(`
      INSERT INTO user_roles (user_id, role_id)
      VALUES (?, ?)
    `).bind(userId, roleId).run();

    await assignPermission(
      "role_permissions", "role_id", roleId, "tasks.view", "deny",
    );
    await assignPermission(
      "user_permissions", "user_id", userId, "tasks.view", "allow",
    );

    expect(await hasPermission(env, userId, "tasks.view")).toBe(true);
  });

  it("allows at equal priority when multiple roles conflict", async () => {
    const userId = await createUser();
    const allowRoleId = await createRole();
    const denyRoleId = await createRole();

    for (const roleId of [allowRoleId, denyRoleId]) {
      await env.DB.prepare(`
        INSERT INTO user_roles (user_id, role_id)
        VALUES (?, ?)
      `).bind(userId, roleId).run();
    }

    await assignPermission(
      "role_permissions", "role_id", allowRoleId, "tasks.view", "allow",
    );
    await assignPermission(
      "role_permissions", "role_id", denyRoleId, "tasks.view", "deny",
    );

    expect(await hasPermission(env, userId, "tasks.view")).toBe(true);
  });

  it("uses account-role permissions when higher levels are unset", async () => {
    const userId = await createUser();
    const accountRoleId = await createAccountRole();

    await env.DB.prepare(`
      INSERT INTO user_account_roles (user_id, account_role_id)
      VALUES (?, ?)
    `).bind(userId, accountRoleId).run();

    await assignPermission(
      "account_role_permissions",
      "account_role_id",
      accountRoleId,
      "tasks.view",
      "allow",
    );

    expect(await hasPermission(env, userId, "tasks.view")).toBe(true);
  });

  it("resolves equal-priority activity and account roles with allow winning", async () => {
    const userId = await createUser();
    const roleId = await createRole();
    const accountRoleId = await createAccountRole();

    await env.DB.prepare(`
      INSERT INTO user_roles (user_id, role_id)
      VALUES (?, ?)
    `).bind(userId, roleId).run();

    await env.DB.prepare(`
      INSERT INTO user_account_roles (user_id, account_role_id)
      VALUES (?, ?)
    `).bind(userId, accountRoleId).run();

    await assignPermission(
      "role_permissions", "role_id", roleId, "tasks.view", "allow",
    );
    await assignPermission(
      "account_role_permissions",
      "account_role_id",
      accountRoleId,
      "tasks.view",
      "deny",
    );

    expect(await hasPermission(env, userId, "tasks.view")).toBe(true);
  });

  it("lets a higher-priority account role override a lower-priority activity role", async () => {
    const userId = await createUser();
    const activityRoleId = await createRole();
    const accountRoleId = await createAccountRole();

    await env.DB.prepare("UPDATE roles SET priority = 20 WHERE id = ?").bind(activityRoleId).run();
    await env.DB.prepare("UPDATE account_roles SET priority = 10 WHERE id = ?").bind(accountRoleId).run();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)").bind(userId, activityRoleId),
      env.DB.prepare("INSERT INTO user_account_roles (user_id, account_role_id) VALUES (?, ?)").bind(userId, accountRoleId),
    ]);
    await assignPermission("role_permissions", "role_id", activityRoleId, "tasks.view", "deny");
    await assignPermission("account_role_permissions", "account_role_id", accountRoleId, "tasks.view", "allow");

    expect(await hasPermission(env, userId, "tasks.view")).toBe(true);
    expect(await getUserPermissions(env, userId)).toContain("tasks.view");
    expect(await getUsersWithPermission(env, "tasks.view")).toContain(userId);
  });

  it("lets a higher-priority activity role deny override a lower-priority account role allow", async () => {
    const userId = await createUser();
    const activityRoleId = await createRole();
    const accountRoleId = await createAccountRole();

    await env.DB.prepare("UPDATE roles SET priority = 5 WHERE id = ?").bind(activityRoleId).run();
    await env.DB.prepare("UPDATE account_roles SET priority = 50 WHERE id = ?").bind(accountRoleId).run();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)").bind(userId, activityRoleId),
      env.DB.prepare("INSERT INTO user_account_roles (user_id, account_role_id) VALUES (?, ?)").bind(userId, accountRoleId),
    ]);
    await assignPermission("role_permissions", "role_id", activityRoleId, "tasks.view", "deny");
    await assignPermission("account_role_permissions", "account_role_id", accountRoleId, "tasks.view", "allow");

    expect(await hasPermission(env, userId, "tasks.view")).toBe(false);
    expect(await getUserPermissions(env, userId)).not.toContain("tasks.view");
    expect(await getUsersWithPermission(env, "tasks.view")).not.toContain(userId);
  });

  it("allows administrators even for an unregistered permission key", async () => {
    const userId = await createUser();

    await env.DB.prepare(`
      INSERT INTO user_account_roles (user_id, account_role_id)
      SELECT ?, id
      FROM account_roles
      WHERE name = 'admin'
    `).bind(userId).run();

    expect(
      await hasPermission(env, userId, "permission.not.registered"),
    ).toBe(true);
  });

  it("blocks a disabled feature even for administrators", async () => {
    const userId = await createUser();
    await env.DB.prepare(`
      INSERT INTO user_account_roles (user_id, account_role_id)
      SELECT ?, id FROM account_roles WHERE name = 'admin'
    `).bind(userId).run();

    const previous = await env.DB.prepare(
      "SELECT value FROM site_settings WHERE key = 'feature_settings'",
    ).first<{ value: string }>();
    await env.DB.prepare(
      "UPDATE site_settings SET value = ? WHERE key = 'feature_settings'",
    ).bind(JSON.stringify({ tasks: { enabled: false } })).run();

    try {
      expect(await hasPermission(env, userId, "tasks.view")).toBe(false);
    } finally {
      if (previous) {
        await env.DB.prepare(
          "UPDATE site_settings SET value = ? WHERE key = 'feature_settings'",
        ).bind(previous.value).run();
      }
    }
  });

  it("applies operation switches without granting existing permissions", async () => {
    const userId = await createUser();
    await assignPermission("user_permissions", "user_id", userId, "tasks.view", "allow");
    await assignPermission("user_permissions", "user_id", userId, "tasks.create", "allow");

    const previous = await env.DB.prepare(
      "SELECT value FROM site_settings WHERE key = 'feature_settings'",
    ).first<{ value: string }>();
    await env.DB.prepare(
      "UPDATE site_settings SET value = ? WHERE key = 'feature_settings'",
    ).bind(JSON.stringify({ tasks: { enabled: true, view: true, create: false } })).run();

    try {
      expect(await hasPermission(env, userId, "tasks.view")).toBe(true);
      expect(await hasPermission(env, userId, "tasks.create")).toBe(false);
    } finally {
      if (previous) {
        await env.DB.prepare(
          "UPDATE site_settings SET value = ? WHERE key = 'feature_settings'",
        ).bind(previous.value).run();
      }
    }
  });
});


describe("getUserPermissions", () => {
  it("resolves permission precedence and feature switches in the returned permission set", async () => {
    const userId = await createUser();
    const roleId = await createRole();
    const accountRoleId = await createAccountRole();

    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)",
      ).bind(userId, roleId),
      env.DB.prepare(
        "INSERT INTO user_account_roles (user_id, account_role_id) VALUES (?, ?)",
      ).bind(userId, accountRoleId),
    ]);

    await assignPermission(
      "role_permissions", "role_id", roleId, "tasks.view", "allow",
    );
    await assignPermission(
      "user_permissions", "user_id", userId, "tasks.view", "deny",
    );
    await assignPermission(
      "account_role_permissions",
      "account_role_id",
      accountRoleId,
      "news.view",
      "allow",
    );
    await assignPermission(
      "user_permissions", "user_id", userId, "schedule.view", "allow",
    );

    const previous = await env.DB.prepare(
      "SELECT value FROM site_settings WHERE key = 'feature_settings'",
    ).first<{ value: string }>();
    await env.DB.prepare(
      "UPDATE site_settings SET value = ? WHERE key = 'feature_settings'",
    ).bind(JSON.stringify({ tasks: { enabled: false } })).run();

    try {
      const permissions = await getUserPermissions(env, userId);
      expect(permissions).toContain("news.view");
      expect(permissions).toContain("schedule.view");
      expect(permissions).not.toContain("tasks.view");
    } finally {
      if (previous) {
        await env.DB.prepare(
          "UPDATE site_settings SET value = ? WHERE key = 'feature_settings'",
        ).bind(previous.value).run();
      }
    }
  });
});

describe("getUsersWithPermission", () => {
  it("resolves user, role, account-role, deny precedence, and admin in one permission lookup", async () => {
    const directAllowUser = await createUser();
    const userDenyUser = await createUser();
    const roleAllowUser = await createUser();
    const roleDenyUser = await createUser();
    const accountRoleUser = await createUser();
    const adminUser = await createUser();

    const allowRoleId = await createRole();
    const denyRoleId = await createRole();
    const accountRoleId = await createAccountRole();

    await env.DB.batch([
      env.DB.prepare("INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)").bind(userDenyUser, allowRoleId),
      env.DB.prepare("INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)").bind(roleAllowUser, allowRoleId),
      env.DB.prepare("INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)").bind(roleDenyUser, allowRoleId),
      env.DB.prepare("INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)").bind(roleDenyUser, denyRoleId),
      env.DB.prepare("INSERT INTO user_account_roles (user_id, account_role_id) VALUES (?, ?)").bind(accountRoleUser, accountRoleId),
      env.DB.prepare("INSERT INTO user_account_roles (user_id, account_role_id) SELECT ?, id FROM account_roles WHERE name = 'admin'").bind(adminUser),
    ]);

    await assignPermission("user_permissions", "user_id", directAllowUser, "tasks.view", "allow");
    await assignPermission("user_permissions", "user_id", userDenyUser, "tasks.view", "deny");
    await assignPermission("role_permissions", "role_id", allowRoleId, "tasks.view", "allow");
    await assignPermission("role_permissions", "role_id", denyRoleId, "tasks.view", "deny");
    await assignPermission("account_role_permissions", "account_role_id", accountRoleId, "tasks.view", "allow");

    const recipients = await getUsersWithPermission(env, "tasks.view");

    expect(recipients).toContain(directAllowUser);
    expect(recipients).not.toContain(userDenyUser);
    expect(recipients).toContain(roleAllowUser);
    expect(recipients).toContain(roleDenyUser);
    expect(recipients).toContain(accountRoleUser);
    expect(recipients).toContain(adminUser);
  });

  it("includes the actor when they have the requested permission", async () => {
    const actorId = await createUser();
    const recipientId = await createUser();
    await assignPermission("user_permissions", "user_id", actorId, "news.view", "allow");
    await assignPermission("user_permissions", "user_id", recipientId, "news.view", "allow");

    const recipients = await getUsersWithPermission(env, "news.view");

    expect(recipients).toContain(actorId);
    expect(recipients).toContain(recipientId);
  });
});

