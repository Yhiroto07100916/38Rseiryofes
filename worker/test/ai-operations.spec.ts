declare const __D1_MIGRATIONS__: string;

import { applyD1Migrations, env, SELF } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

beforeAll(async () => {
  const migrations = JSON.parse(__D1_MIGRATIONS__);
  await applyD1Migrations(env.DB, migrations);
});

const fixtures: Array<{
  userId: string;
  sessionId: string;
  taskId: string;
  conversationId: string;
  sourceMessageId: string;
}> = [];

async function createFixture() {
  const fixture = {
    userId: crypto.randomUUID(),
    sessionId: crypto.randomUUID(),
    taskId: crypto.randomUUID(),
    conversationId: crypto.randomUUID(),
    sourceMessageId: crypto.randomUUID(),
  };
  fixtures.push(fixture);

  await env.DB.prepare(
    "INSERT INTO users (id, student_number, name) VALUES (?, ?, ?)",
  ).bind(fixture.userId, `operation-${fixture.userId}`, "AI操作テスト").run();

  await env.DB.prepare(
    "INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, datetime('now', '+1 day'))",
  ).bind(fixture.sessionId, fixture.userId).run();

  await env.DB.prepare(
    "INSERT INTO ai_conversations (id, user_id, title) VALUES (?, ?, ?)",
  ).bind(fixture.conversationId, fixture.userId, "操作提案テスト").run();

  await env.DB.prepare(
    "INSERT INTO ai_messages (id, conversation_id, role, content) VALUES (?, ?, 'assistant', ?)",
  ).bind(fixture.sourceMessageId, fixture.conversationId, "タスク進捗の変更を提案します。").run();

  await env.DB.prepare(
    "INSERT INTO user_permissions (user_id, permission_id, effect) SELECT ?, id, 'allow' FROM permissions WHERE key = 'tasks.edit'",
  ).bind(fixture.userId).run();

  await env.DB.prepare(
    "INSERT INTO tasks (id, title, scope, status, created_by) VALUES (?, ?, 'class', 'todo', ?)",
  ).bind(fixture.taskId, "承認フローのテストタスク", fixture.userId).run();

  return { ...fixture, cookie: `session_id=${fixture.sessionId}` };
}

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await env.DB.prepare("DELETE FROM ai_operations WHERE user_id = ?").bind(fixture.userId).run();
    await env.DB.prepare("DELETE FROM tasks WHERE id = ?").bind(fixture.taskId).run();
    await env.DB.prepare("DELETE FROM ai_conversations WHERE id = ?").bind(fixture.conversationId).run();
    await env.DB.prepare("DELETE FROM user_permissions WHERE user_id = ?").bind(fixture.userId).run();
    await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(fixture.sessionId).run();
    await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(fixture.userId).run();
  }
});

async function propose(cookie: string, taskId: string, status = "in_progress", sourceMessageId?: string) {
  return SELF.fetch("http://example.com/api/ai/operations", {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "task.status.update", task_id: taskId, status, source_message_id: sourceMessageId }),
  });
}

describe("AI approval-gated operations", () => {
  it("requires authentication", async () => {
    const response = await SELF.fetch("http://example.com/api/ai/operations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "task.status.update", task_id: "x", status: "done" }),
    });
    expect(response.status).toBe(401);
  });

  it("creates a pending proposal without changing the task, then executes only after approval", async () => {
    const fixture = await createFixture();
    const proposalResponse = await propose(fixture.cookie, fixture.taskId, "in_progress", fixture.sourceMessageId);
    expect(proposalResponse.status).toBe(201);
    const proposalBody = await proposalResponse.json() as { operation: { id: string; status: string; from_status: string; to_status: string } };
    expect(proposalBody.operation).toMatchObject({
      status: "pending",
      source_message_id: fixture.sourceMessageId,
      from_status: "todo",
      to_status: "in_progress",
    });

    const duplicateProposal = await propose(fixture.cookie, fixture.taskId, "in_progress", fixture.sourceMessageId);
    expect(duplicateProposal.status).toBe(200);
    expect(await duplicateProposal.json()).toMatchObject({
      operation: { id: proposalBody.operation.id, status: "pending" },
    });

    const beforeApproval = await env.DB.prepare("SELECT status FROM tasks WHERE id = ?")
      .bind(fixture.taskId).first<{ status: string }>();
    expect(beforeApproval?.status).toBe("todo");

    const approvalResponse = await SELF.fetch(
      `http://example.com/api/ai/operations/${proposalBody.operation.id}/approve`,
      { method: "POST", headers: { Cookie: fixture.cookie } },
    );
    expect(approvalResponse.status).toBe(200);
    expect(await approvalResponse.json()).toMatchObject({
      operation: { id: proposalBody.operation.id, status: "executed", result: { from_status: "todo", to_status: "in_progress" } },
    });

    const afterApproval = await env.DB.prepare("SELECT status FROM tasks WHERE id = ?")
      .bind(fixture.taskId).first<{ status: string }>();
    expect(afterApproval?.status).toBe("in_progress");

    const events = await env.DB.prepare(
      "SELECT event_type FROM ai_operation_events WHERE operation_id = ? ORDER BY created_at, rowid",
    ).bind(proposalBody.operation.id).all<{ event_type: string }>();
    expect(events.results.map(item => item.event_type)).toEqual(["proposed", "approved", "executed"]);

    const auditResponse = await SELF.fetch(
      `http://example.com/api/ai/operations/${proposalBody.operation.id}/events`,
      { headers: { Cookie: fixture.cookie } },
    );
    expect(auditResponse.status).toBe(200);
    expect(await auditResponse.json()).toMatchObject({
      events: [
        { event_type: "proposed", actor_name: "AI操作テスト" },
        { event_type: "approved", actor_name: "AI操作テスト" },
        { event_type: "executed", actor_name: "AI操作テスト", details: { from_status: "todo", to_status: "in_progress" } },
      ],
    });
  });

  it("rejects a proposal without changing the task", async () => {
    const fixture = await createFixture();
    const response = await propose(fixture.cookie, fixture.taskId);
    const body = await response.json() as { operation: { id: string } };

    const rejected = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/reject`,
      { method: "POST", headers: { Cookie: fixture.cookie } },
    );
    expect(rejected.status).toBe(200);
    expect(await env.DB.prepare("SELECT status FROM tasks WHERE id = ?")
      .bind(fixture.taskId).first<{ status: string }>()).toMatchObject({ status: "todo" });
  });

  it("does not execute a proposal when the task changed after it was proposed", async () => {
    const fixture = await createFixture();
    const response = await propose(fixture.cookie, fixture.taskId);
    const body = await response.json() as { operation: { id: string } };
    await env.DB.prepare("UPDATE tasks SET status = 'review' WHERE id = ?")
      .bind(fixture.taskId).run();

    const approved = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: fixture.cookie } },
    );
    expect(approved.status).toBe(409);
    expect(await env.DB.prepare("SELECT status FROM tasks WHERE id = ?")
      .bind(fixture.taskId).first<{ status: string }>()).toMatchObject({ status: "review" });
    expect(await env.DB.prepare("SELECT status FROM ai_operations WHERE id = ?")
      .bind(body.operation.id).first<{ status: string }>()).toMatchObject({ status: "failed" });
  });

  it("does not allow approval by a different user", async () => {
    const fixture = await createFixture();
    const other = await createFixture();
    const response = await propose(fixture.cookie, fixture.taskId);
    const body = await response.json() as { operation: { id: string } };
    const approved = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: other.cookie } },
    );
    expect(approved.status).toBe(404);

    const events = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/events`,
      { headers: { Cookie: other.cookie } },
    );
    expect(events.status).toBe(404);
  });
});
