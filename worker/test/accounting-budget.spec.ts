declare const __D1_MIGRATIONS__: string;

import { applyD1Migrations, env, SELF } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

type Fixture = {
  userId: string;
  sessionId: string;
  budgetId: string;
};

const fixtures: Fixture[] = [];

beforeAll(async () => {
  await applyD1Migrations(env.DB, JSON.parse(__D1_MIGRATIONS__));
});

async function createFixture(): Promise<Fixture> {
  const userId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const budgetId = crypto.randomUUID();
  fixtures.push({ userId, sessionId, budgetId });

  await env.DB.prepare(
    "INSERT INTO users (id, student_number, name) VALUES (?, ?, ?)",
  ).bind(userId, `budget-test-${userId}`, "予算テストユーザー").run();

  await env.DB.prepare(
    "INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, datetime('now', '+1 day'))",
  ).bind(sessionId, userId).run();

  await env.DB.prepare(`
    INSERT INTO user_permissions (user_id, permission_id, effect)
    SELECT ?, id, 'allow'
    FROM permissions
    WHERE key = 'accounting.edit'
  `).bind(userId).run();

  await env.DB.prepare(
    "INSERT INTO budgets (id, name, amount, created_by) VALUES (?, ?, 0, ?)",
  ).bind(budgetId, "予算更新テスト", userId).run();

  await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO budget_sources (id, budget_id, source_type, amount)
      VALUES (?, ?, 'class_collection', 60000)
    `).bind(crypto.randomUUID(), budgetId),
    env.DB.prepare(`
      INSERT INTO budget_sources (id, budget_id, source_type, amount)
      VALUES (?, ?, 'organization_subsidy', 40000)
    `).bind(crypto.randomUUID(), budgetId),
    env.DB.prepare(`
      INSERT INTO budget_items (id, budget_id, name, budgeted_amount)
      VALUES (?, ?, '既存配分', 90000)
    `).bind(crypto.randomUUID(), budgetId),
  ]);

  return { userId, sessionId, budgetId };
}

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await env.DB.prepare("DELETE FROM budgets WHERE id = ?")
      .bind(fixture.budgetId).run();
    await env.DB.prepare("DELETE FROM sessions WHERE id = ?")
      .bind(fixture.sessionId).run();
    await env.DB.prepare("DELETE FROM user_permissions WHERE user_id = ?")
      .bind(fixture.userId).run();
    await env.DB.prepare("DELETE FROM users WHERE id = ?")
      .bind(fixture.userId).run();
  }
});

async function updateSources(
  fixture: Fixture,
  classCollection: number,
  organizationSubsidy: number,
) {
  return SELF.fetch(
    `http://example.com/api/accounting/budgets/${fixture.budgetId}/sources`,
    {
      method: "PATCH",
      headers: {
        Cookie: `session_id=${fixture.sessionId}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        class_collection: classCollection,
        organization_subsidy: organizationSubsidy,
      }),
    },
  );
}

describe("Accounting budget source updates", () => {
  it("does not change sources when the proposed total is below allocations", async () => {
    const fixture = await createFixture();

    const response = await updateSources(fixture, 40000, 30000);
    expect(response.status).toBe(400);

    const sources = await env.DB.prepare(`
      SELECT source_type, amount
      FROM budget_sources
      WHERE budget_id = ?
      ORDER BY source_type
    `).bind(fixture.budgetId).all<{
      source_type: string;
      amount: number;
    }>();

    expect(sources.results).toEqual([
      { source_type: "class_collection", amount: 60000 },
      { source_type: "organization_subsidy", amount: 40000 },
    ]);
  });

  it("updates both sources when the proposed total covers allocations", async () => {
    const fixture = await createFixture();

    const response = await updateSources(fixture, 50000, 50000);
    expect(response.status).toBe(200);

    const sources = await env.DB.prepare(`
      SELECT source_type, amount
      FROM budget_sources
      WHERE budget_id = ?
      ORDER BY source_type
    `).bind(fixture.budgetId).all<{
      source_type: string;
      amount: number;
    }>();

    expect(sources.results).toEqual([
      { source_type: "class_collection", amount: 50000 },
      { source_type: "organization_subsidy", amount: 50000 },
    ]);
  });
});
