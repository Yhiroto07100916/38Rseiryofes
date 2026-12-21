declare const __D1_MIGRATIONS__: string;

import { applyD1Migrations, env, SELF } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

beforeAll(async () => {
  const migrations = JSON.parse(__D1_MIGRATIONS__);
  await applyD1Migrations(env.DB, migrations);
});

const fixtures: Array<{
  userId: string;
  assigneeUserId: string;
  roleId: string;
  sessionId: string;
  taskId: string;
  conversationId: string;
  sourceMessageId: string;
}> = [];

async function createFixture() {
  const fixture = {
    userId: crypto.randomUUID(),
    assigneeUserId: crypto.randomUUID(),
    roleId: crypto.randomUUID(),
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
    "INSERT INTO users (id, student_number, name) VALUES (?, ?, ?)",
  ).bind(fixture.assigneeUserId, `assignee-${fixture.assigneeUserId}`, "変更先担当者").run();

  await env.DB.prepare(
    "INSERT INTO roles (id, name) VALUES (?, ?)",
  ).bind(fixture.roleId, `operation-role-${fixture.roleId}`).run();

  await env.DB.prepare(
    "INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, datetime('now', '+1 day'))",
  ).bind(fixture.sessionId, fixture.userId).run();

  await env.DB.prepare(
    "INSERT INTO ai_conversations (id, user_id, title) VALUES (?, ?, ?)",
  ).bind(fixture.conversationId, fixture.userId, "操作提案テスト").run();

  await env.DB.prepare(
    "INSERT INTO ai_messages (id, conversation_id, role, content) VALUES (?, ?, 'assistant', ?)",
  ).bind(fixture.sourceMessageId, fixture.conversationId, "タスク進捗の変更を提案します。").run();

  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO user_permissions (user_id, permission_id, effect) SELECT ?, id, 'allow' FROM permissions WHERE key = 'tasks.edit'",
    ).bind(fixture.userId),
    env.DB.prepare(
      "INSERT INTO user_permissions (user_id, permission_id, effect) SELECT ?, id, 'allow' FROM permissions WHERE key = 'tasks.create'",
    ).bind(fixture.userId),
    env.DB.prepare(
      "INSERT INTO user_permissions (user_id, permission_id, effect) SELECT ?, id, 'allow' FROM permissions WHERE key = 'tasks.assign'",
    ).bind(fixture.userId),
    env.DB.prepare(
      "INSERT INTO user_permissions (user_id, permission_id, effect) SELECT ?, id, 'allow' FROM permissions WHERE key = 'schedule.create'",
    ).bind(fixture.userId),
    env.DB.prepare(
      "INSERT INTO user_permissions (user_id, permission_id, effect) SELECT ?, id, 'allow' FROM permissions WHERE key = 'news.create'",
    ).bind(fixture.userId),
  ]);

  await env.DB.prepare(
    "INSERT INTO tasks (id, title, scope, status, created_by) VALUES (?, ?, 'class', 'todo', ?)",
  ).bind(fixture.taskId, "承認フローのテストタスク", fixture.userId).run();

  return { ...fixture, cookie: `session_id=${fixture.sessionId}` };
}

afterEach(async () => {
  await env.DB.prepare("DELETE FROM site_settings WHERE key = 'ai_approval_settings'").run();
  for (const fixture of fixtures.splice(0)) {
    await env.DB.prepare("DELETE FROM ai_operations WHERE user_id = ?").bind(fixture.userId).run();
    await env.DB.prepare("DELETE FROM calendar_events WHERE created_by = ?").bind(fixture.userId).run();
    await env.DB.prepare("DELETE FROM news WHERE created_by = ?").bind(fixture.userId).run();
    await env.DB.prepare("DELETE FROM tasks WHERE created_by = ? AND id != ?").bind(fixture.userId, fixture.taskId).run();
    await env.DB.prepare("DELETE FROM tasks WHERE id = ?").bind(fixture.taskId).run();
    await env.DB.prepare("DELETE FROM roles WHERE id = ?").bind(fixture.roleId).run();
    await env.DB.prepare("DELETE FROM ai_conversations WHERE id = ?").bind(fixture.conversationId).run();
    await env.DB.prepare("DELETE FROM user_permissions WHERE user_id = ?").bind(fixture.userId).run();
    await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(fixture.sessionId).run();
    await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(fixture.userId).run();
    await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(fixture.assigneeUserId).run();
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

  it("creates a task only after explicit approval and records the proposer as creator", async () => {
    const fixture = await createFixture();
    const response = await SELF.fetch("http://example.com/api/ai/operations", {
      method: "POST",
      headers: { Cookie: fixture.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "task.create",
        title: "AIから提案された準備タスク",
        description: "承認後にだけ作成される",
        scope: "class",
        priority: "high",
        due_at: "2027-01-20",
      }),
    });
    expect(response.status).toBe(201);
    const body = await response.json() as {
      operation: { id: string; resource_id: string; status: string; payload: Record<string, unknown> };
    };
    expect(body.operation).toMatchObject({
      status: "pending",
      payload: {
        title: "AIから提案された準備タスク",
        description: "承認後にだけ作成される",
        scope: "class",
        status: "todo",
        priority: "high",
        due_at: "2027-01-20T14:59:00.000Z",
      },
    });
    expect(await env.DB.prepare("SELECT id FROM tasks WHERE id = ?")
      .bind(body.operation.resource_id).first()).toBeNull();

    const approved = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: fixture.cookie } },
    );
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({
      operation: { id: body.operation.id, status: "executed" },
    });
    expect(await env.DB.prepare(
      "SELECT title, description, scope, status, priority, due_at, created_by FROM tasks WHERE id = ?",
    ).bind(body.operation.resource_id).first()).toMatchObject({
      title: "AIから提案された準備タスク",
      description: "承認後にだけ作成される",
      scope: "class",
      status: "todo",
      priority: "high",
      due_at: "2027-01-20T14:59:00.000Z",
      created_by: fixture.userId,
    });

    const repeatedApproval = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: fixture.cookie } },
    );
    expect(repeatedApproval.status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM tasks WHERE id = ?")
      .bind(body.operation.resource_id).first()).toMatchObject({ count: 1 });
  });

  it("requires a different operator to approve task creation when tasks are important", async () => {
    const proposer = await createFixture();
    const reviewer = await createFixture();
    await env.DB.prepare(
      "INSERT INTO site_settings (key, value) VALUES ('ai_approval_settings', ?)",
    ).bind(JSON.stringify({ tasks: true })).run();

    const proposed = await SELF.fetch("http://example.com/api/ai/operations", {
      method: "POST",
      headers: { Cookie: proposer.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "task.create",
        title: "重要タスク",
        scope: "class",
      }),
    });
    expect(proposed.status).toBe(201);
    const body = await proposed.json() as { operation: { id: string; resource_id: string } };

    const selfApproval = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: proposer.cookie } },
    );
    expect(selfApproval.status).toBe(403);

    const pendingForReviewer = await SELF.fetch(
      "http://example.com/api/ai/operations",
      { headers: { Cookie: reviewer.cookie } },
    );
    expect(await pendingForReviewer.json()).toMatchObject({
      operations: [expect.objectContaining({ id: body.operation.id, can_approve: true })],
    });

    const secondApproval = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: reviewer.cookie } },
    );
    expect(secondApproval.status).toBe(200);
    expect(await env.DB.prepare("SELECT created_by FROM tasks WHERE id = ?")
      .bind(body.operation.resource_id).first()).toMatchObject({ created_by: proposer.userId });
  });

  it("creates an AI-proposed news item only after approval and records the proposer", async () => {
    const fixture = await createFixture();
    await env.DB.prepare(
      "INSERT INTO site_settings (key, value) VALUES ('ai_approval_settings', ?)",
    ).bind(JSON.stringify({ news: false })).run();
    const response = await SELF.fetch("http://example.com/api/ai/operations", {
      method: "POST",
      headers: { Cookie: fixture.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "news.create",
        title: "衣装合わせのお知らせ",
        detail: "次回の活動で衣装合わせを行います。",
        is_important: true,
        source_message_id: fixture.sourceMessageId,
      }),
    });
    expect(response.status).toBe(201);
    const body = await response.json() as {
      operation: { id: string; resource_id: string; status: string; payload: Record<string, unknown> };
    };
    expect(body.operation).toMatchObject({
      status: "pending",
      payload: {
        title: "衣装合わせのお知らせ",
        detail: "次回の活動で衣装合わせを行います。",
        author: "AI操作テスト",
        is_important: 1,
      },
    });
    expect(await env.DB.prepare("SELECT id FROM news WHERE id = ?")
      .bind(body.operation.resource_id).first()).toBeNull();

    const approved = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: fixture.cookie } },
    );
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({
      operation: { id: body.operation.id, status: "executed" },
    });
    expect(await env.DB.prepare(
      "SELECT title, detail, author, is_important, created_by FROM news WHERE id = ?",
    ).bind(body.operation.resource_id).first()).toMatchObject({
      title: "衣装合わせのお知らせ",
      detail: "次回の活動で衣装合わせを行います。",
      author: "AI操作テスト",
      is_important: 1,
      created_by: fixture.userId,
    });

    const repeatedApproval = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: fixture.cookie } },
    );
    expect(repeatedApproval.status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM news WHERE id = ?")
      .bind(body.operation.resource_id).first()).toMatchObject({ count: 1 });
    expect(await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM ai_operation_events WHERE operation_id = ? AND event_type = 'executed'",
    ).bind(body.operation.id).first()).toMatchObject({ count: 1 });
  });

  it("requires a different news operator by default when approval settings are not saved", async () => {
    const proposer = await createFixture();
    const reviewer = await createFixture();

    const proposed = await SELF.fetch("http://example.com/api/ai/operations", {
      method: "POST",
      headers: { Cookie: proposer.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "news.create",
        title: "運営からのお知らせ",
        detail: "次回の集合時間を確認してください。",
      }),
    });
    expect(proposed.status).toBe(201);
    const body = await proposed.json() as { operation: { id: string; resource_id: string } };

    const selfApproval = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: proposer.cookie } },
    );
    expect(selfApproval.status).toBe(403);

    const pendingForReviewer = await SELF.fetch(
      "http://example.com/api/ai/operations",
      { headers: { Cookie: reviewer.cookie } },
    );
    expect(await pendingForReviewer.json()).toMatchObject({
      operations: [expect.objectContaining({ id: body.operation.id, can_approve: true })],
    });

    const secondApproval = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: reviewer.cookie } },
    );
    expect(secondApproval.status).toBe(200);
    expect(await env.DB.prepare("SELECT created_by FROM news WHERE id = ?")
      .bind(body.operation.resource_id).first()).toMatchObject({ created_by: proposer.userId });
  });

  it("requires news.create permission to propose news", async () => {
    const fixture = await createFixture();
    await env.DB.prepare(
      "DELETE FROM user_permissions WHERE user_id = ? AND permission_id = (SELECT id FROM permissions WHERE key = 'news.create')",
    ).bind(fixture.userId).run();
    const response = await SELF.fetch("http://example.com/api/ai/operations", {
      method: "POST",
      headers: { Cookie: fixture.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "news.create",
        title: "権限テスト",
        detail: "投稿権限がない場合は提案できません。",
      }),
    });
    expect(response.status).toBe(403);
  });

  it("creates a calendar event only after explicit approval", async () => {
    const fixture = await createFixture();
    const response = await SELF.fetch("http://example.com/api/ai/operations", {
      method: "POST",
      headers: { Cookie: fixture.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "calendar.event.create",
        title: "舞台リハーサル",
        starts_at: "2027-01-15T10:00:00+09:00",
        ends_at: "2027-01-15T12:00:00+09:00",
        is_all_day: false,
        location: "体育館",
        description: "音響と照明の確認",
        category_id: null,
        source_message_id: fixture.sourceMessageId,
      }),
    });
    expect(response.status).toBe(201);
    const body = await response.json() as {
      operation: { id: string; resource_id: string; status: string; payload: Record<string, unknown> };
    };
    expect(body.operation).toMatchObject({
      status: "pending",
      payload: {
        title: "舞台リハーサル",
        starts_at: "2027-01-15T10:00:00+09:00",
        ends_at: "2027-01-15T12:00:00+09:00",
        is_all_day: false,
        location: "体育館",
        description: "音響と照明の確認",
        category_id: null,
      },
    });
    expect(await env.DB.prepare("SELECT id FROM calendar_events WHERE id = ?")
      .bind(body.operation.resource_id).first()).toBeNull();

    const approved = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: fixture.cookie } },
    );
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({
      operation: {
        id: body.operation.id,
        status: "executed",
        result: { event_id: body.operation.resource_id, title: "舞台リハーサル" },
      },
    });
    expect(await env.DB.prepare(
      "SELECT title, starts_at, ends_at, is_all_day, location, description, created_by FROM calendar_events WHERE id = ?",
    ).bind(body.operation.resource_id).first()).toMatchObject({
      title: "舞台リハーサル",
      starts_at: "2027-01-15T10:00:00+09:00",
      ends_at: "2027-01-15T12:00:00+09:00",
      is_all_day: 0,
      location: "体育館",
      description: "音響と照明の確認",
      created_by: fixture.userId,
    });

    const repeatedApproval = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: fixture.cookie } },
    );
    expect(repeatedApproval.status).toBe(200);
    expect(await repeatedApproval.json()).toMatchObject({
      operation: { id: body.operation.id, status: "executed" },
    });
    expect(await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM calendar_events WHERE id = ?",
    ).bind(body.operation.resource_id).first<{ count: number }>()).toMatchObject({ count: 1 });
    expect(await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM ai_operation_events WHERE operation_id = ? AND event_type = 'executed'",
    ).bind(body.operation.id).first<{ count: number }>()).toMatchObject({ count: 1 });
  });

  it("requires a second operator when calendar operations are configured as important", async () => {
    const proposer = await createFixture();
    const reviewer = await createFixture();
    await env.DB.prepare(
      "INSERT INTO site_settings (key, value) VALUES ('ai_approval_settings', ?)",
    ).bind(JSON.stringify({ calendar: true })).run();

    const proposed = await SELF.fetch("http://example.com/api/ai/operations", {
      method: "POST",
      headers: { Cookie: proposer.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "calendar.event.create",
        title: "重要カテゴリの予定",
        starts_at: "2027-01-16T10:00:00+09:00",
        ends_at: null,
        is_all_day: false,
        location: null,
        description: null,
        category_id: null,
      }),
    });
    expect(proposed.status).toBe(201);
    const body = await proposed.json() as { operation: { id: string; resource_id: string } };

    const selfApproval = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: proposer.cookie } },
    );
    expect(selfApproval.status).toBe(403);
    expect(await env.DB.prepare("SELECT id FROM calendar_events WHERE id = ?")
      .bind(body.operation.resource_id).first()).toBeNull();

    const secondApproval = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: reviewer.cookie } },
    );
    expect(secondApproval.status).toBe(200);
    expect(await secondApproval.json()).toMatchObject({
      operation: { id: body.operation.id, status: "executed" },
    });
    expect(await env.DB.prepare("SELECT created_by FROM calendar_events WHERE id = ?")
      .bind(body.operation.resource_id).first()).toMatchObject({ created_by: reviewer.userId });
  });

  it("requires schedule.create permission to propose calendar events", async () => {
    const fixture = await createFixture();
    await env.DB.prepare(
      "DELETE FROM user_permissions WHERE user_id = ? AND permission_id = (SELECT id FROM permissions WHERE key = 'schedule.create')",
    ).bind(fixture.userId).run();
    const response = await SELF.fetch("http://example.com/api/ai/operations", {
      method: "POST",
      headers: { Cookie: fixture.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "calendar.event.create",
        title: "予定",
        starts_at: "2027-01-15T10:00:00+09:00",
        ends_at: null,
        is_all_day: false,
        location: null,
        description: null,
        category_id: null,
      }),
    });
    expect(response.status).toBe(403);
  });

  it("rejects invalid calendar event proposals", async () => {
    const fixture = await createFixture();
    const invalidBodies = [
      { type: "calendar.event.create", title: "", starts_at: "2027-01-15T10:00:00+09:00" },
      { type: "calendar.event.create", title: "予定", starts_at: "not-a-date" },
      { type: "calendar.event.create", title: "予定", starts_at: "2027-01-15T12:00:00+09:00", ends_at: "2027-01-15T10:00:00+09:00" },
      { type: "calendar.event.create", title: "予定", starts_at: "2027-01-15T10:00:00+09:00", is_all_day: "true" },
    ];
    for (const body of invalidBodies) {
      const response = await SELF.fetch("http://example.com/api/ai/operations", {
        method: "POST",
        headers: { Cookie: fixture.cookie, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
    }
  });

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


  it("updates task priority only after approval and rejects stale priority proposals", async () => {
    const fixture = await createFixture();
    const response = await SELF.fetch("http://example.com/api/ai/operations", {
      method: "POST",
      headers: { Cookie: fixture.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "task.priority.update",
        task_id: fixture.taskId,
        priority: "high",
      }),
    });
    expect(response.status).toBe(201);
    const body = await response.json() as { operation: { id: string; status: string; expected_state: Record<string, unknown>; payload: Record<string, unknown> } };
    expect(body.operation).toMatchObject({
      status: "pending",
      expected_state: { priority: "medium" },
      payload: { priority: "high" },
    });
    expect(await env.DB.prepare("SELECT priority FROM tasks WHERE id = ?")
      .bind(fixture.taskId).first()).toMatchObject({ priority: "medium" });

    const approved = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: fixture.cookie } },
    );
    expect(approved.status).toBe(200);
    expect(await env.DB.prepare("SELECT priority FROM tasks WHERE id = ?")
      .bind(fixture.taskId).first()).toMatchObject({ priority: "high" });

    const staleProposal = await SELF.fetch("http://example.com/api/ai/operations", {
      method: "POST",
      headers: { Cookie: fixture.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "task.priority.update",
        task_id: fixture.taskId,
        priority: "urgent",
      }),
    });
    const staleBody = await staleProposal.json() as { operation: { id: string } };
    await env.DB.prepare("UPDATE tasks SET priority = 'low' WHERE id = ?").bind(fixture.taskId).run();
    const staleApproval = await SELF.fetch(
      `http://example.com/api/ai/operations/${staleBody.operation.id}/approve`,
      { method: "POST", headers: { Cookie: fixture.cookie } },
    );
    expect(staleApproval.status).toBe(409);
    expect(await env.DB.prepare("SELECT priority FROM tasks WHERE id = ?")
      .bind(fixture.taskId).first()).toMatchObject({ priority: "low" });
  });

  it("creates a deadline proposal without changing the task, then updates it only after approval", async () => {
    const fixture = await createFixture();
    const response = await SELF.fetch("http://example.com/api/ai/operations", {
      method: "POST",
      headers: { Cookie: fixture.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ type: "task.deadline.update", task_id: fixture.taskId, due_at: "2027-01-15" }),
    });
    expect(response.status).toBe(201);
    const body = await response.json() as { operation: { id: string; status: string; type: string } };
    expect(body.operation).toMatchObject({ status: "pending", type: "task.deadline.update" });
    expect(await env.DB.prepare("SELECT due_at FROM tasks WHERE id = ?")
      .bind(fixture.taskId).first<{ due_at: string | null }>()).toMatchObject({ due_at: null });

    const approved = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: fixture.cookie } },
    );
    expect(approved.status).toBe(200);
    expect(await env.DB.prepare("SELECT due_at FROM tasks WHERE id = ?")
      .bind(fixture.taskId).first<{ due_at: string | null }>()).toMatchObject({ due_at: "2027-01-15T14:59:00.000Z" });
  });

  it("changes direct assignees only after approval and preserves role assignments", async () => {
    const fixture = await createFixture();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO task_roles (task_id, role_id) VALUES (?, ?)").bind(fixture.taskId, fixture.roleId),
      env.DB.prepare("INSERT INTO task_assignees (task_id, user_id) VALUES (?, ?)").bind(fixture.taskId, fixture.userId),
    ]);
    const response = await SELF.fetch("http://example.com/api/ai/operations", {
      method: "POST",
      headers: { Cookie: fixture.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "task.assignees.update",
        task_id: fixture.taskId,
        assignee_user_ids: [fixture.assigneeUserId],
      }),
    });
    expect(response.status).toBe(201);
    const body = await response.json() as { operation: { id: string; status: string; type: string } };
    expect(body.operation).toMatchObject({ status: "pending", type: "task.assignees.update" });
    expect(await env.DB.prepare("SELECT user_id FROM task_assignees WHERE task_id = ?")
      .bind(fixture.taskId).all<{ user_id: string }>()).toMatchObject({
        results: [{ user_id: fixture.userId }],
      });

    const approved = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: fixture.cookie } },
    );
    expect(approved.status).toBe(200);
    expect(await env.DB.prepare("SELECT user_id FROM task_assignees WHERE task_id = ?")
      .bind(fixture.taskId).all<{ user_id: string }>()).toMatchObject({
        results: [{ user_id: fixture.assigneeUserId }],
      });
    expect(await env.DB.prepare("SELECT role_id FROM task_roles WHERE task_id = ?")
      .bind(fixture.taskId).all<{ role_id: string }>()).toMatchObject({
        results: [{ role_id: fixture.roleId }],
      });
  });

  it("rejects stale deadline and assignee proposals", async () => {
    const fixture = await createFixture();
    const deadlineProposal = await SELF.fetch("http://example.com/api/ai/operations", {
      method: "POST",
      headers: { Cookie: fixture.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ type: "task.deadline.update", task_id: fixture.taskId, due_at: "2027-02-01" }),
    });
    const deadlineBody = await deadlineProposal.json() as { operation: { id: string } };
    await env.DB.prepare("UPDATE tasks SET due_at = '2027-01-20' WHERE id = ?").bind(fixture.taskId).run();
    const staleDeadline = await SELF.fetch(
      `http://example.com/api/ai/operations/${deadlineBody.operation.id}/approve`,
      { method: "POST", headers: { Cookie: fixture.cookie } },
    );
    expect(staleDeadline.status).toBe(409);
    expect(await env.DB.prepare("SELECT due_at FROM tasks WHERE id = ?")
      .bind(fixture.taskId).first<{ due_at: string }>()).toMatchObject({ due_at: "2027-01-20" });

    const assigneeProposal = await SELF.fetch("http://example.com/api/ai/operations", {
      method: "POST",
      headers: { Cookie: fixture.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "task.assignees.update",
        task_id: fixture.taskId,
        assignee_user_ids: [fixture.assigneeUserId],
      }),
    });
    const assigneeBody = await assigneeProposal.json() as { operation: { id: string } };
    await env.DB.prepare("INSERT INTO task_assignees (task_id, user_id) VALUES (?, ?)")
      .bind(fixture.taskId, fixture.userId).run();
    const staleAssignees = await SELF.fetch(
      `http://example.com/api/ai/operations/${assigneeBody.operation.id}/approve`,
      { method: "POST", headers: { Cookie: fixture.cookie } },
    );
    expect(staleAssignees.status).toBe(409);
    expect(await env.DB.prepare("SELECT user_id FROM task_assignees WHERE task_id = ?")
      .bind(fixture.taskId).all<{ user_id: string }>()).toMatchObject({
        results: [{ user_id: fixture.userId }],
      });
  });

  it("rejects invalid deadlines and requires tasks.assign for assignee changes", async () => {
    const fixture = await createFixture();
    const invalidDeadline = await SELF.fetch("http://example.com/api/ai/operations", {
      method: "POST",
      headers: { Cookie: fixture.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ type: "task.deadline.update", task_id: fixture.taskId, due_at: "tomorrow" }),
    });
    expect(invalidDeadline.status).toBe(400);

    const invalidDateTime = await SELF.fetch("http://example.com/api/ai/operations", {
      method: "POST",
      headers: { Cookie: fixture.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "task.deadline.update",
        task_id: fixture.taskId,
        due_at: "2027-01-15T99:99",
      }),
    });
    expect(invalidDateTime.status).toBe(400);

    await env.DB.prepare(
      "DELETE FROM user_permissions WHERE user_id = ? AND permission_id = (SELECT id FROM permissions WHERE key = 'tasks.assign')",
    ).bind(fixture.userId).run();
    const denied = await SELF.fetch("http://example.com/api/ai/operations", {
      method: "POST",
      headers: { Cookie: fixture.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "task.assignees.update",
        task_id: fixture.taskId,
        assignee_user_ids: [fixture.assigneeUserId],
      }),
    });
    expect(denied.status).toBe(403);
  });

  it("resumes an approved operation when the first approval request was interrupted", async () => {
    const fixture = await createFixture();
    const response = await propose(fixture.cookie, fixture.taskId);
    const body = await response.json() as { operation: { id: string } };

    await env.DB.prepare(
      "UPDATE ai_operations SET status = 'approved', approved_by = ?, approved_at = datetime('now') WHERE id = ?",
    ).bind(fixture.userId, body.operation.id).run();

    const retry = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: fixture.cookie } },
    );
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({
      operation: { id: body.operation.id, status: "executed" },
    });
    expect(await env.DB.prepare("SELECT status FROM tasks WHERE id = ?")
      .bind(fixture.taskId).first<{ status: string }>()).toMatchObject({ status: "in_progress" });
    expect(await env.DB.prepare("SELECT status FROM ai_operations WHERE id = ?")
      .bind(body.operation.id).first<{ status: string }>()).toMatchObject({ status: "executed" });
  });

  it("finalizes an approved operation when its task update already succeeded", async () => {
    const fixture = await createFixture();
    const response = await propose(fixture.cookie, fixture.taskId);
    const body = await response.json() as { operation: { id: string } };

    await env.DB.batch([
      env.DB.prepare(
        "UPDATE ai_operations SET status = 'approved', approved_by = ?, approved_at = datetime('now') WHERE id = ?",
      ).bind(fixture.userId, body.operation.id),
      env.DB.prepare("UPDATE tasks SET status = 'in_progress' WHERE id = ?").bind(fixture.taskId),
    ]);

    const retry = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: fixture.cookie } },
    );
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({
      operation: { id: body.operation.id, status: "executed" },
    });
    expect(await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM ai_operation_events WHERE operation_id = ? AND event_type = 'executed'",
    ).bind(body.operation.id).first<{ count: number }>()).toMatchObject({ count: 1 });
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

  it("requires a different operator when the task category is configured as important", async () => {
    const fixture = await createFixture();
    const other = await createFixture();
    await env.DB.prepare(
      "INSERT INTO site_settings (key, value) VALUES ('ai_approval_settings', ?)",
    ).bind(JSON.stringify({ tasks: true })).run();
    await env.DB.prepare(
      "INSERT INTO task_assignees (task_id, user_id) VALUES (?, ?)",
    ).bind(fixture.taskId, other.userId).run();

    const response = await propose(fixture.cookie, fixture.taskId);
    const body = await response.json() as { operation: { id: string } };
    const proposerApproval = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: fixture.cookie } },
    );
    expect(proposerApproval.status).toBe(403);

    const otherApproval = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: other.cookie } },
    );
    expect(otherApproval.status).toBe(200);
    expect(await env.DB.prepare("SELECT status, approved_by FROM ai_operations WHERE id = ?")
      .bind(body.operation.id).first<{ status: string; approved_by: string }>()).toMatchObject({
        status: "executed",
        approved_by: other.userId,
      });
  });

  it("does not allow a different user to approve an ordinary category", async () => {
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

  it("rechecks the proposer's permission before another operator executes task changes", async () => {
    const proposer = await createFixture();
    const reviewer = await createFixture();
    await env.DB.prepare(
      "INSERT INTO site_settings (key, value) VALUES ('ai_approval_settings', ?)",
    ).bind(JSON.stringify({ tasks: true })).run();
    await env.DB.prepare(
      "INSERT INTO task_assignees (task_id, user_id) VALUES (?, ?)",
    ).bind(proposer.taskId, reviewer.userId).run();

    const proposals = await Promise.all([
      SELF.fetch("http://example.com/api/ai/operations", {
        method: "POST",
        headers: { Cookie: proposer.cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ type: "task.status.update", task_id: proposer.taskId, status: "in_progress" }),
      }),
      SELF.fetch("http://example.com/api/ai/operations", {
        method: "POST",
        headers: { Cookie: proposer.cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ type: "task.deadline.update", task_id: proposer.taskId, due_at: "2027-02-01" }),
      }),
      SELF.fetch("http://example.com/api/ai/operations", {
        method: "POST",
        headers: { Cookie: proposer.cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ type: "task.assignees.update", task_id: proposer.taskId, assignee_user_ids: [proposer.assigneeUserId] }),
      }),
    ]);
    const operationIds = await Promise.all(proposals.map(async response => {
      expect(response.status).toBe(201);
      const body = await response.json() as { operation: { id: string } };
      return body.operation.id;
    }));

    await env.DB.prepare(
      "DELETE FROM user_permissions WHERE user_id = ? AND permission_id IN (SELECT id FROM permissions WHERE key IN ('tasks.edit', 'tasks.assign'))",
    ).bind(proposer.userId).run();

    for (const operationId of operationIds) {
      const approval = await SELF.fetch(
        `http://example.com/api/ai/operations/${operationId}/approve`,
        { method: "POST", headers: { Cookie: reviewer.cookie } },
      );
      expect(approval.status).toBe(403);
    }

    expect(await env.DB.prepare("SELECT status, due_at FROM tasks WHERE id = ?")
      .bind(proposer.taskId).first()).toMatchObject({ status: "todo", due_at: null });
    expect(await env.DB.prepare("SELECT user_id FROM task_assignees WHERE task_id = ? ORDER BY user_id")
      .bind(proposer.taskId).all<{ user_id: string }>()).toMatchObject({
        results: [{ user_id: reviewer.userId }],
      });
  });

  it("rechecks the calendar proposer's schedule.create permission before execution", async () => {
    const proposer = await createFixture();
    const reviewer = await createFixture();
    await env.DB.prepare(
      "INSERT INTO site_settings (key, value) VALUES ('ai_approval_settings', ?)",
    ).bind(JSON.stringify({ calendar: true })).run();

    const proposed = await SELF.fetch("http://example.com/api/ai/operations", {
      method: "POST",
      headers: { Cookie: proposer.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "calendar.event.create",
        title: "権限変更後の予定",
        starts_at: "2027-02-01T10:00:00+09:00",
        ends_at: null,
        is_all_day: false,
        location: null,
        description: null,
        category_id: null,
      }),
    });
    expect(proposed.status).toBe(201);
    const body = await proposed.json() as { operation: { id: string; resource_id: string } };

    await env.DB.prepare(
      "DELETE FROM user_permissions WHERE user_id = ? AND permission_id = (SELECT id FROM permissions WHERE key = 'schedule.create')",
    ).bind(proposer.userId).run();

    const approval = await SELF.fetch(
      `http://example.com/api/ai/operations/${body.operation.id}/approve`,
      { method: "POST", headers: { Cookie: reviewer.cookie } },
    );
    expect(approval.status).toBe(403);
    expect(await env.DB.prepare("SELECT id FROM calendar_events WHERE id = ?")
      .bind(body.operation.resource_id).first()).toBeNull();
  });
});
