declare const __D1_MIGRATIONS__: string;

import { applyD1Migrations, env, SELF } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { getAuthorizedContext } from "../src/routes/ai";

beforeAll(async () => {
  const migrations = JSON.parse(__D1_MIGRATIONS__);
  await applyD1Migrations(env.DB, migrations);
});

const fixtures: Array<{
  userIds: string[];
  roleId: string;
  taskId: string;
  taskIds: string[];
  eventId: string;
  minuteId: string;
  submissionId: string;
}> = [];

async function createContextFixture() {
  const fixture = {
    userIds: [crypto.randomUUID(), crypto.randomUUID()],
    roleId: crypto.randomUUID(),
    taskId: crypto.randomUUID(),
    taskIds: [] as string[],
    eventId: crypto.randomUUID(),
    minuteId: crypto.randomUUID(),
    submissionId: crypto.randomUUID(),
  };
  fixture.taskIds = [
    fixture.taskId,
    ...Array.from({ length: 40 }, () => crypto.randomUUID()),
  ];
  fixtures.push(fixture);

  const [actorId, otherUserId] = fixture.userIds;
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, student_number, name, nickname) VALUES (?, ?, ?, ?)",
    ).bind(actorId, `ai-test-${actorId}`, "AIテスト利用者", "テスト"),
    env.DB.prepare(
      "INSERT INTO users (id, student_number, name, nickname) VALUES (?, ?, ?, ?)",
    ).bind(otherUserId, `ai-test-${otherUserId}`, "別の担当者", null),
    env.DB.prepare(
      "INSERT INTO roles (id, name, description) VALUES (?, ?, ?)",
    ).bind(fixture.roleId, `AIテストロール-${fixture.roleId}`, "AIコンテキストテスト"),
    env.DB.prepare(
      "INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)",
    ).bind(actorId, fixture.roleId),
    ...fixture.taskIds.map((taskId, index) => {
      const status = index === 1 ? "done" : "todo";
      const priority = index === 4 ? "high" : "medium";
      const dueAt = index === 2
        ? new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
        : index === 3
          ? new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString()
          : null;
      return env.DB.prepare(
        "INSERT INTO tasks (id, title, scope, status, priority, due_at, created_by) " +
        "VALUES (?, ?, 'class', ?, ?, ?, ?)",
      ).bind(
        taskId,
        index === 0 ? "AIコンテキスト確認タスク" : `AIテスト対象外タスク-${index}`,
        status,
        priority,
        dueAt,
        actorId,
      );
    }),
    env.DB.prepare(
      "INSERT INTO task_assignees (task_id, user_id) VALUES (?, ?), (?, ?)",
    ).bind(fixture.taskId, actorId, fixture.taskId, otherUserId),
    env.DB.prepare(
      "INSERT INTO task_roles (task_id, role_id) VALUES (?, ?)",
    ).bind(fixture.taskId, fixture.roleId),
    env.DB.prepare(
      "INSERT INTO calendar_events (id, title, starts_at, created_by) VALUES (?, ?, ?, ?)",
    ).bind(
      fixture.eventId,
      "AIコンテキスト確認予定",
      new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      actorId,
    ),
    env.DB.prepare(
      "INSERT INTO calendar_event_attendance (event_id, user_id, status) VALUES (?, ?, 'attending')",
    ).bind(fixture.eventId, actorId),
    env.DB.prepare(
      "INSERT INTO minutes (id, title, meeting_at, agenda, discussion, decisions, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      fixture.minuteId,
      "AIテスト議事録",
      new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
      "次回公演の準備",
      "担当を確認する",
      "衣装担当が資料を作成する",
      actorId,
    ),
    env.DB.prepare(
      "INSERT INTO submissions (id, title, description, destination, due_at, assigned_role_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      fixture.submissionId,
      "AIテスト提出物",
      "提出用資料",
      "学校",
      new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
      fixture.roleId,
      actorId,
    ),
  ]);

  for (const permission of ["tasks.view", "schedule.view", "minutes.view", "submissions.view"]) {
    await env.DB.prepare(
      "INSERT INTO user_permissions (user_id, permission_id, effect) " +
      "SELECT ?, id, 'allow' FROM permissions WHERE key = ?",
    ).bind(actorId, permission).run();
  }

  return fixture;
}

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM calendar_event_attendance WHERE event_id = ?").bind(fixture.eventId),
      env.DB.prepare("DELETE FROM calendar_events WHERE id = ?").bind(fixture.eventId),
      env.DB.prepare("DELETE FROM minutes WHERE id = ?").bind(fixture.minuteId),
      env.DB.prepare("DELETE FROM submissions WHERE id = ?").bind(fixture.submissionId),
      env.DB.prepare("DELETE FROM task_assignees WHERE task_id = ?").bind(fixture.taskId),
      env.DB.prepare("DELETE FROM task_roles WHERE task_id = ?").bind(fixture.taskId),
      env.DB.prepare(
        `DELETE FROM tasks WHERE id IN (${fixture.taskIds.map(() => "?").join(", ")})`,
      ).bind(...fixture.taskIds),
      env.DB.prepare("DELETE FROM user_roles WHERE role_id = ?").bind(fixture.roleId),
      env.DB.prepare("DELETE FROM roles WHERE id = ?").bind(fixture.roleId),
      env.DB.prepare("DELETE FROM user_permissions WHERE user_id = ?").bind(fixture.userIds[0]),
      env.DB.prepare("DELETE FROM users WHERE id = ?").bind(fixture.userIds[0]),
      env.DB.prepare("DELETE FROM users WHERE id = ?").bind(fixture.userIds[1]),
    ]);
  }
});

describe("AI assistant API authentication", () => {
  it("requires authentication to start a conversation", async () => {
    const response = await SELF.fetch("http://example.com/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "今の準備状況を教えて" }),
    });

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Unauthorized" });
  });

  it("requires authentication to list conversations", async () => {
    const response = await SELF.fetch("http://example.com/api/ai/conversations");

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Unauthorized" });
  });

  it("requires authentication to read a conversation", async () => {
    const response = await SELF.fetch(
      "http://example.com/api/ai/conversations/not-a-real-id",
    );

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Unauthorized" });
  });
});

describe("AI authorized context", () => {
  it("includes the current user's direct and role-based tasks and event attendance", async () => {
    const fixture = await createContextFixture();
    const result = await getAuthorizedContext(env, fixture.userIds[0]);
    const context = result.context as {
      current_user: { id: string; roles: Array<{ id: string }> };
      tasks: {
        truncated: boolean;
        items: Array<{
          id: string;
          assignees: Array<{ id: string }>;
          assigned_roles: Array<{ id: string }>;
          assigned_to_current_user: boolean;
          assigned_to_current_user_role: boolean;
        }>;
        operational_analysis: {
          deadline_risks: {
            open_count: number;
            overdue_open_count: number;
            due_next_7_days_open_count: number;
            no_deadline_open_count: number;
            high_priority_open_count: number;
          };
          assignment_distribution: Array<{
            user_id: string;
            open_task_count: number;
            direct_open_task_count: number;
            role_open_task_count: number;
          }>;
          unassigned_open_task_count: number;
        };
      };
      calendar: {
        operational_analysis: {
          upcoming_7_days_count: number;
          upcoming_30_days_count: number;
        };
        events: Array<{
          id: string;
          current_user_attendance: string | null;
        }>;
      };
      minutes: {
        items: Array<{ id: string; decisions: string }>;
        truncated: boolean;
      };
      submissions: {
        operational_analysis: {
          open_count: number;
          overdue_open_count: number;
          due_next_7_days_open_count: number;
        };
        items: Array<{ id: string; assigned_role_name: string | null }>;
      };
      cross_domain_analysis: {
        signals: Array<{
          key: string;
          domain: string;
          severity: string;
          count: number;
          description: string;
        }>;
      };
    };

    expect(context.current_user.id).toBe(fixture.userIds[0]);
    expect(context.current_user.roles).toEqual([
      expect.objectContaining({ id: fixture.roleId }),
    ]);

    expect(context.tasks.items).toHaveLength(40);
    expect(context.tasks.truncated).toBe(true);
    expect(context.tasks.items[0]?.id).toBe(fixture.taskId);

    const task = context.tasks.items.find(item => item.id === fixture.taskId);
    expect(task?.assignees).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: fixture.userIds[0] }),
        expect.objectContaining({ id: fixture.userIds[1] }),
      ]),
    );
    expect(task?.assigned_roles).toEqual([
      expect.objectContaining({ id: fixture.roleId }),
    ]);
    expect(task?.assigned_to_current_user).toBe(true);
    expect(task?.assigned_to_current_user_role).toBe(true);

    const taskAnalysis = context.tasks.operational_analysis;
    expect(taskAnalysis.deadline_risks.open_count).toBe(40);
    expect(taskAnalysis.deadline_risks.overdue_open_count).toBe(1);
    expect(taskAnalysis.deadline_risks.due_next_7_days_open_count).toBe(1);
    expect(taskAnalysis.deadline_risks.no_deadline_open_count).toBe(38);
    expect(taskAnalysis.deadline_risks.high_priority_open_count).toBe(1);
    expect(taskAnalysis.unassigned_open_task_count).toBe(39);
    expect(taskAnalysis.assignment_distribution).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          user_id: fixture.userIds[0],
          open_task_count: 1,
          direct_open_task_count: 1,
          role_open_task_count: 1,
        }),
        expect.objectContaining({
          user_id: fixture.userIds[1],
          open_task_count: 1,
          direct_open_task_count: 1,
          role_open_task_count: 0,
        }),
      ]),
    );

    const event = context.calendar.events.find(item => item.id === fixture.eventId);
    expect(event?.current_user_attendance).toBe("attending");
    expect(context.calendar.operational_analysis.upcoming_7_days_count).toBe(1);
    expect(context.calendar.operational_analysis.upcoming_30_days_count).toBe(1);

    expect(context.minutes.items).toEqual([
      expect.objectContaining({
        id: fixture.minuteId,
        decisions: "衣装担当が資料を作成する",
      }),
    ]);
    expect(context.minutes.truncated).toBe(false);

    expect(context.submissions.operational_analysis).toEqual({
      open_count: 1,
      overdue_open_count: 1,
      due_next_7_days_open_count: 0,
    });
    expect(context.submissions.items).toEqual([
      expect.objectContaining({
        id: fixture.submissionId,
        assigned_role_name: expect.stringContaining("AIテストロール-"),
      }),
    ]);

    expect(result.recommendations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "overdue_tasks",
          priority: "high",
          evidence: "期限超過の未完了タスク：1件",
        }),
        expect.objectContaining({
          id: "overdue_submissions",
          priority: "high",
          evidence: "期限超過の未完了提出物：1件",
        }),
        expect.objectContaining({ id: "unassigned_tasks", priority: "medium" }),
      ]),
    );
    expect(result.recommendations[0]?.priority).toBe("high");
    expect(result.recommendations.length).toBeLessThanOrEqual(5);

    expect(context.cross_domain_analysis.signals).toEqual([
      expect.objectContaining({
        key: "overdue_tasks",
        domain: "tasks",
        severity: "attention",
        count: 1,
      }),
      expect.objectContaining({
        key: "tasks_due_soon",
        domain: "tasks",
        count: 1,
      }),
      expect.objectContaining({
        key: "unassigned_tasks",
        domain: "tasks",
        count: 39,
      }),
      expect.objectContaining({
        key: "tasks_without_deadline",
        domain: "tasks",
        count: 38,
      }),
      expect.objectContaining({
        key: "upcoming_events",
        domain: "calendar",
        count: 1,
      }),
      expect.objectContaining({
        key: "overdue_submissions",
        domain: "submissions",
        severity: "attention",
        count: 1,
      }),
    ]);
  });

  it("does not expose task or calendar analysis without the matching view permissions", async () => {
    const fixture = await createContextFixture();
    const result = await getAuthorizedContext(env, fixture.userIds[1]);

    expect(result.context).not.toHaveProperty("tasks");
    expect(result.context).not.toHaveProperty("calendar");
    expect(result.context).not.toHaveProperty("minutes");
    expect(result.context).not.toHaveProperty("submissions");
    expect(result.context).not.toHaveProperty("cross_domain_analysis");
    expect(result.sources).toEqual([]);
    expect(result.recommendations).toEqual([]);
  });
});
