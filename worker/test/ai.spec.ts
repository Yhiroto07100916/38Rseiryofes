declare const __D1_MIGRATIONS__: string;

import { applyD1Migrations, env, SELF } from "cloudflare:test";
import { runModelWithReadTools } from "../src/routes/ai";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { analyzeMinutesTaskConsistency, buildOperationalRecommendations, findCalendarTaskTextMatches, findMinutesTaskTextMatches, matchesRoleSpecificTaskEvidence, mergeAiSearchResultsIntoSources, extractOperationProposal, getAuthorizedContext, searchAuthorizedRecords, getRoleMemberCandidates, getExplicitTaskAssigneeTarget, getExplicitTaskDeadlineTarget, getExplicitTaskStatusTarget, getExplicitTaskTargetId, isExplicitCalendarCreateIntent, isExplicitTaskCreateIntent, isExplicitNewsCreateIntent, getExplicitTaskPriorityTarget } from "../src/routes/ai";


describe("AI search source merging", () => {
  it("prefers detailed search links when a record already exists in the initial context", () => {
    const sources = [{
      type: "tasks" as const,
      label: "タスク",
      href: "/tasks",
      count: 1,
      items: [{ id: "task-1", title: "初期コンテキスト", href: "/tasks?scope=mine" }],
    }];
    const merged = mergeAiSearchResultsIntoSources(sources, [{
      domain: "tasks",
      label: "タスク",
      count: 1,
      items: [
        { id: "task-1", title: "検索結果のタイトル", href: "/tasks/class/task-1" },
        { id: "task-2", title: "追加タスク", href: "/tasks/class/task-2" },
      ],
    }]);

    expect(merged[0].items).toEqual([
      { id: "task-1", title: "検索結果のタイトル", href: "/tasks/class/task-1" },
      { id: "task-2", title: "追加タスク", href: "/tasks/class/task-2" },
    ]);
    expect(merged[0].items_truncated).toBe(false);
  });

  it("deduplicates records, keeps at most ten links, and marks capped search results as truncated", () => {
    const sources = [{ type: "news" as const, label: "お知らせ", href: "/news", count: 0, items: [] }];
    const items = Array.from({ length: 11 }, (_, index) => ({
      id: `news-${index}`, title: `お知らせ ${index}`, href: `/news/${index}`,
    }));
    const merged = mergeAiSearchResultsIntoSources(sources, [{
      domain: "news", label: "お知らせ", count: 3, items,
    }]);

    expect(merged[0].items).toHaveLength(10);
    expect(merged[0].items_truncated).toBe(true);
    expect(new Set(merged[0].items?.map(item => item.id)).size).toBe(10);
  });
});

describe("AI minutes-task text matching", () => {
  it("matches decision phrases to open tasks and excludes completed tasks", () => {
    const matches = findMinutesTaskTextMatches(
      [{ id: "minute-1", title: "制作会議", decisions: "舞台装置の搬入は前日までに完了する。照明の確認を行う。" }],
      [
        { id: "task-1", title: "舞台装置の搬入準備", description: null, scope: "class", status: "todo" },
        { id: "task-2", title: "照明の確認作業", description: null, scope: "class", status: "done" },
        { id: "task-3", title: "衣装の採寸", description: null, scope: "class", status: "todo" },
      ],
    );
    expect(matches).toEqual([
      expect.objectContaining({ minute_id: "minute-1", task_id: "task-1", minute_title: "制作会議" }),
    ]);
  });

  it("ignores short generic overlaps and empty decision text", () => {
    expect(findMinutesTaskTextMatches(
      [{ id: "minute", title: "会議", decisions: "確認する。" }],
      [{ id: "task", title: "確認作業", scope: "class", status: "todo" }],
    )).toEqual([]);
    expect(findMinutesTaskTextMatches(
      [{ id: "minute", title: "会議", decisions: null }],
      [{ id: "task", title: "舞台装置の準備", scope: "class", status: "todo" }],
    )).toEqual([]);
  });
});

describe("AI minutes-task consistency analysis", () => {
  it("flags missing tasks, unassigned tasks, missing deadlines, and explicit date conflicts", () => {
    const issues = analyzeMinutesTaskConsistency(
      [{ id: "minute-1", title: "制作会議", decisions: "2027年8月10日までに舞台装置の搬入準備を完了する。照明設備の設置を担当する。衣装の採寸を進める。" }],
      [
        { id: "task-1", title: "舞台装置の搬入準備", scope: "class", status: "todo", due_at: "2027-08-12", assignees: [{ id: "u1" }] },
        { id: "task-2", title: "照明設備の設置", scope: "class", status: "todo", due_at: null, assignees: [], assigned_roles: [] },
      ],
    );
    expect(issues).toEqual([
      expect.objectContaining({ task_id: "task-1", issue: "deadline_mismatch", decision_due_at: "2027-08-10", task_due_at: "2027-08-12" }),
      expect.objectContaining({ task_id: "task-2", issue: "unassigned" }),
      expect.objectContaining({ task_id: "task-2", issue: "deadline_unset" }),
      expect.objectContaining({ task_id: null, issue: "task_not_found" }),
    ]);
  });

  it("creates a review-only consistency recommendation", () => {
    const recommendations = buildOperationalRecommendations([
      { key: "minutes_task_consistency", count: 4, description: "決定事項とタスクの整合性確認候補" },
    ]);
    expect(recommendations).toEqual([
      expect.objectContaining({
        id: "minutes_task_consistency",
        priority: "medium",
        source_types: ["minutes", "tasks"],
        action: expect.stringContaining("自動作成・変更は行いません"),
      }),
    ]);
  });

  it("does not flag a matching task with an assignee and matching explicit deadline", () => {
    expect(analyzeMinutesTaskConsistency(
      [{ id: "minute-1", title: "会議", decisions: "2027/08/10までに舞台装置の搬入準備を行う。" }],
      [{ id: "task-1", title: "舞台装置の搬入準備", scope: "class", status: "todo", due_at: "2027-08-10", assignees: [{ id: "u1" }] }],
    )).toEqual([]);
  });
});

describe("AI calendar-task text matching", () => {
  it("creates a review-only recommendation for text-overlap candidates", () => {
    const recommendations = buildOperationalRecommendations([
      { key: "calendar_task_text_matches", count: 2, description: "予定と未完了タスクのタイトル・説明に同じ語句があり、予定に未リンクの組み合わせ" },
    ]);
    expect(recommendations).toEqual([
      expect.objectContaining({
        id: "calendar_task_text_matches",
        priority: "medium",
        source_types: ["calendar", "tasks"],
        action: expect.stringContaining("自動で紐付けや変更は行いません"),
      }),
    ]);
  });


  it("suggests exact phrase overlaps only for unlinked events and open tasks", () => {
    const matches = findCalendarTaskTextMatches(
      [
        { id: "event-1", title: "舞台装置の搬入", description: "大道具の搬入確認", linked_task_count: 0 },
        { id: "event-2", title: "照明確認", description: null, linked_task_count: 1 },
      ],
      [
        { id: "task-1", title: "舞台装置の搬入準備", description: null, scope: "class", status: "todo" },
        { id: "task-2", title: "舞台装置の搬入準備完了", description: null, scope: "class", status: "done" },
        { id: "task-3", title: "照明確認の準備", description: null, scope: "class", status: "todo" },
      ],
    );
    expect(matches).toEqual([
      expect.objectContaining({ event_id: "event-1", task_id: "task-1" }),
    ]);
  });

  it("does not infer a relationship from short generic words", () => {
    expect(findCalendarTaskTextMatches(
      [{ id: "event", title: "会議", linked_task_count: 0 }],
      [{ id: "task", title: "会議準備", scope: "class", status: "todo" }],
    )).toEqual([]);
  });
});

describe("AI role-specific evidence matching", () => {
  const nowTime = Date.parse("2026-12-23T00:00:00.000Z");
  const sevenDaysTime = nowTime + 7 * 24 * 60 * 60 * 1000;

  it("includes only tasks assigned to the role named by the recommendation", () => {
    const task = {
      status: "in_progress",
      due_at: "2026-12-22T12:00:00.000Z",
      assigned_roles: [{ id: "role-a", name: "舞台班" }, { id: "role-b", name: "照明班" }],
    };
    expect(matchesRoleSpecificTaskEvidence(task, "role_overdue_tasks:ロール「舞台班」に割り当てられた期限超過の未完了タスク", nowTime, sevenDaysTime)).toBe(true);
    expect(matchesRoleSpecificTaskEvidence(task, "role_overdue_tasks:ロール「音響班」に割り当てられた期限超過の未完了タスク", nowTime, sevenDaysTime)).toBe(false);
  });

  it("matches due-soon tasks only for the exact role and excludes completed or invalid-date tasks", () => {
    const base = { status: "todo", due_at: "2026-12-26T12:00:00.000Z", assigned_roles: [{ id: "role-a", name: "舞台班" }] };
    const recommendationId = "role_tasks_due_soon:ロール「舞台班」に割り当てられた7日以内期限の未完了タスク";
    expect(matchesRoleSpecificTaskEvidence(base, recommendationId, nowTime, sevenDaysTime)).toBe(true);
    expect(matchesRoleSpecificTaskEvidence({ ...base, status: "done" }, recommendationId, nowTime, sevenDaysTime)).toBe(false);
    expect(matchesRoleSpecificTaskEvidence({ ...base, due_at: "invalid" }, recommendationId, nowTime, sevenDaysTime)).toBe(false);
  });
});

describe("AI operational recommendations", () => {
  it("retains role-specific due-soon guidance within the recommendation limit", () => {
    const recommendations = buildOperationalRecommendations([
      { key: "overdue_tasks", count: 1, description: "期限超過タスク" },
      { key: "role_overdue_tasks", count: 1, description: "ロール「舞台班」に割り当てられた期限超過の未完了タスク" },
      { key: "overdue_submissions", count: 1, description: "期限超過提出物" },
      { key: "budget_overrun", count: 1, description: "予算超過" },
      { key: "tasks_due_soon", count: 1, description: "近日締切タスク" },
      { key: "unassigned_tasks", count: 1, description: "担当未設定タスク" },
      { key: "budget_item_overrun", count: 1, description: "予算項目超過" },
      { key: "pending_reimbursements", count: 1, description: "未精算申請" },
      { key: "role_tasks_due_soon", count: 1, description: "ロール「舞台班」に割り当てられた7日以内期限の未完了タスク" },
    ]);
    expect(recommendations).toHaveLength(9);
    expect(recommendations.some(item => item.id.startsWith("role_tasks_due_soon:"))).toBe(true);
  });

  it("keeps class-wide risks visible when many roles have the same risk", () => {
    const roleSignals = Array.from({ length: 10 }, (_, index) => ({
      key: "role_overdue_tasks",
      count: index + 1,
      description: `ロール「担当班${index + 1}」に割り当てられた期限超過の未完了タスク`,
    }));
    const recommendations = buildOperationalRecommendations([
      ...roleSignals,
      { key: "overdue_tasks", count: 12, description: "期限超過タスク" },
      { key: "overdue_submissions", count: 3, description: "期限超過提出物" },
      { key: "budget_overrun", count: 1, description: "予算超過" },
      { key: "pending_reimbursements", count: 4, description: "未精算申請" },
    ]);

    expect(recommendations).toHaveLength(6);
    expect(recommendations.map(item => item.id)).toEqual(expect.arrayContaining([
      "overdue_tasks",
      "overdue_submissions",
      "budget_overrun",
      "pending_reimbursements",
    ]));
    expect(recommendations.filter(item => item.id.startsWith("role_overdue_tasks:"))).toHaveLength(2);
    expect(recommendations.slice(0, 4).map(item => item.id)).toEqual([
      "overdue_tasks",
      "overdue_submissions",
      "budget_overrun",
      "role_overdue_tasks:ロール「担当班1」に割り当てられた期限超過の未完了タスク",
    ]);
  });

  it("keeps role-specific recommendations distinct when multiple roles share a signal key", () => {
    const recommendations = buildOperationalRecommendations([
      { key: "role_overdue_tasks", count: 2, description: "ロール「衣装」に割り当てられた期限超過の未完了タスク" },
      { key: "role_overdue_tasks", count: 1, description: "ロール「照明」に割り当てられた期限超過の未完了タスク" },
      { key: "role_tasks_due_soon", count: 3, description: "ロール「音響」に割り当てられた7日以内期限の未完了タスク" },
    ]);

    expect(recommendations).toHaveLength(3);
    expect(new Set(recommendations.map(item => item.id)).size).toBe(3);
    expect(recommendations.map(item => item.title)).toEqual([
      "ロール別の期限超過タスクを確認する",
      "ロール別の期限超過タスクを確認する",
      "ロール別の近日締切タスクを確認する",
    ]);
  });
});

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
  budgetId: string;
  budgetItemId: string;
  receiptId: string;
  reimbursementId: string;
}> = [];

async function createContextFixture() {
  const fixture = {
    userIds: [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()],
    roleId: crypto.randomUUID(),
    taskId: crypto.randomUUID(),
    taskIds: [] as string[],
    eventId: crypto.randomUUID(),
    minuteId: crypto.randomUUID(),
    submissionId: crypto.randomUUID(),
    budgetId: crypto.randomUUID(),
    budgetItemId: crypto.randomUUID(),
    receiptId: crypto.randomUUID(),
    reimbursementId: crypto.randomUUID(),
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
      "INSERT INTO users (id, student_number, name, nickname) VALUES (?, ?, ?, ?)",
    ).bind(fixture.userIds[2], `ai-test-${fixture.userIds[2]}`, "ロール所属候補", "候補者"),
    env.DB.prepare(
      "INSERT INTO roles (id, name, description) VALUES (?, ?, ?)",
    ).bind(fixture.roleId, `AIテストロール-${fixture.roleId}`, "AIコンテキストテスト"),
    env.DB.prepare(
      "INSERT INTO user_roles (user_id, role_id) VALUES (?, ?), (?, ?)",
    ).bind(actorId, fixture.roleId, fixture.userIds[2], fixture.roleId),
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
      "INSERT INTO task_roles (task_id, role_id) VALUES (?, ?), (?, ?), (?, ?)",
    ).bind(fixture.taskId, fixture.roleId, fixture.taskIds[2], fixture.roleId, fixture.taskIds[3], fixture.roleId),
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
      "INSERT INTO task_calendar_events (task_id, event_id) VALUES (?, ?)",
    ).bind(fixture.taskId, fixture.eventId),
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
    env.DB.prepare("INSERT INTO budgets (id, name, amount, created_by) VALUES (?, ?, ?, ?)")
      .bind(fixture.budgetId, "AIテスト予算", 10000, actorId),
    env.DB.prepare("INSERT INTO budget_sources (id, budget_id, source_type, amount) VALUES (?, ?, 'class_collection', ?)")
      .bind(crypto.randomUUID(), fixture.budgetId, 10000),
    env.DB.prepare("INSERT INTO budget_items (id, budget_id, name, budgeted_amount, category) VALUES (?, ?, ?, ?, ?)")
      .bind(fixture.budgetItemId, fixture.budgetId, "AIテスト備品", 5000, "備品"),
    env.DB.prepare("INSERT INTO receipts (id, purchased_at, store_name, total_amount, created_by) VALUES (?, ?, ?, ?, ?)")
      .bind(fixture.receiptId, new Date().toISOString(), "AIテスト店舗", 12000, actorId),
    env.DB.prepare("INSERT INTO receipt_items (id, receipt_id, budget_item_id, name, unit_price, quantity, amount) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), fixture.receiptId, fixture.budgetItemId, "AIテスト備品", 7000, 1, 7000),
    env.DB.prepare("INSERT INTO receipt_reimbursements (id, receipt_id, user_id, amount, status) VALUES (?, ?, ?, ?, 'pending')")
      .bind(fixture.reimbursementId, fixture.receiptId, actorId, 7000),
  ]);

  for (const permission of ["tasks.view", "schedule.view", "minutes.view", "submissions.view", "accounting.view"]) {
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
      env.DB.prepare("DELETE FROM receipt_reimbursements WHERE id = ?").bind(fixture.reimbursementId),
      env.DB.prepare("DELETE FROM receipt_items WHERE receipt_id = ?").bind(fixture.receiptId),
      env.DB.prepare("DELETE FROM receipts WHERE id = ?").bind(fixture.receiptId),
      env.DB.prepare("DELETE FROM budget_items WHERE id = ?").bind(fixture.budgetItemId),
      env.DB.prepare("DELETE FROM budget_sources WHERE budget_id = ?").bind(fixture.budgetId),
      env.DB.prepare("DELETE FROM budgets WHERE id = ?").bind(fixture.budgetId),
      env.DB.prepare("DELETE FROM task_calendar_events WHERE task_id = ?").bind(fixture.taskId),
      env.DB.prepare("DELETE FROM task_assignees WHERE task_id = ?").bind(fixture.taskId),
      env.DB.prepare("DELETE FROM task_roles WHERE task_id = ?").bind(fixture.taskId),
      env.DB.prepare(
        `DELETE FROM tasks WHERE id IN (${fixture.taskIds.map(() => "?").join(", ")})`,
      ).bind(...fixture.taskIds),
      env.DB.prepare("DELETE FROM user_roles WHERE role_id = ?").bind(fixture.roleId),
      env.DB.prepare("DELETE FROM roles WHERE id = ?").bind(fixture.roleId),
      env.DB.prepare("DELETE FROM user_permissions WHERE user_id = ?").bind(fixture.userIds[0]),
      ...fixture.userIds.map(userId => env.DB.prepare("DELETE FROM users WHERE id = ?").bind(userId)),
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
      cross_domain_analysis: {
        signals: Array<{ key: string; domain: string; severity: string; count: number }>;
      };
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
          role_progress: Array<{
            role_id: string;
            role_name: string;
            task_count: number;
            completed_task_count: number;
            open_task_count: number;
            completion_rate: number;
            overdue_open_task_count: number;
            due_next_7_days_open_task_count: number;
          }>;
          role_progress_truncated: boolean;
          unassigned_open_task_count: number;
        };
      };
      calendar: {
        operational_analysis: {
          upcoming_7_days_count: number;
          upcoming_30_days_count: number;
          task_relationships: {
            event_count: number;
            events_with_tasks_count: number;
            events_without_tasks_count: number;
            linked_task_count: number;
            events: Array<{
              event_id: string;
              linked_task_count: number;
              open_linked_task_count: number;
              completed_linked_task_count: number;
            }>;
            truncated: boolean;
          };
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
      accounting: {
        summary: {
          budget_amount: number; purchase_amount: number; remaining_budget: number;
          receipt_count: number;
          reimbursements: Array<{ status: string; count: number; amount: number }>;
        };
        budget_items: Array<{ name: string; budgeted_amount: number; used_amount: number; remaining_amount: number }>;
        over_budget_item_count_in_sample: number;
        budget_items_truncated: boolean;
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
    expect(context.tasks.items.some(item => item.id === fixture.taskId)).toBe(true);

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
    const roleCandidates = await getRoleMemberCandidates(env.DB, [fixture.taskId]);
    expect(roleCandidates).toEqual([
      expect.objectContaining({
        task_id: fixture.taskId,
        id: fixture.userIds[2],
        nickname: "候補者",
        role_names: expect.stringContaining("AIテストロール-"),
        candidate_count: 1,
      }),
    ]);

    const taskAnalysis = context.tasks.operational_analysis;
    expect(taskAnalysis.deadline_risks.open_count).toBe(40);
    expect(taskAnalysis.deadline_risks.overdue_open_count).toBe(1);
    expect(taskAnalysis.deadline_risks.due_next_7_days_open_count).toBe(1);
    expect(taskAnalysis.deadline_risks.no_deadline_open_count).toBe(38);
    expect(taskAnalysis.deadline_risks.high_priority_open_count).toBe(1);
    expect(taskAnalysis.unassigned_open_task_count).toBe(37);
    expect(taskAnalysis.assignment_distribution).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          user_id: fixture.userIds[0],
          open_task_count: 3,
          direct_open_task_count: 1,
          role_open_task_count: 3,
        }),
        expect.objectContaining({
          user_id: fixture.userIds[1],
          open_task_count: 1,
          direct_open_task_count: 1,
          role_open_task_count: 0,
        }),
      ]),
    );
    expect(taskAnalysis.role_progress).toEqual([
      expect.objectContaining({
        role_id: fixture.roleId,
        task_count: 3,
        completed_task_count: 0,
        open_task_count: 3,
        completion_rate: 0,
        overdue_open_task_count: 1,
        due_next_7_days_open_task_count: 1,
      }),
    ]);
    expect(taskAnalysis.role_progress_truncated).toBe(false);
    expect(result.recommendations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: expect.stringMatching(/^role_overdue_tasks:/),
          priority: "high",
          source_types: ["tasks"],
        }),
        expect.objectContaining({
          id: expect.stringMatching(/^role_tasks_due_soon:/),
          priority: "medium",
          source_types: ["tasks"],
        }),
      ]),
    );
    expect(context.cross_domain_analysis.signals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "role_overdue_tasks",
          domain: "tasks",
          severity: "attention",
          count: 1,
        }),
      ]),
    );

    const event = context.calendar.events.find(item => item.id === fixture.eventId);
    expect(event?.current_user_attendance).toBe("attending");
    expect(context.calendar.operational_analysis.upcoming_7_days_count).toBe(1);
    expect(context.calendar.operational_analysis.upcoming_30_days_count).toBe(1);
    expect(context.calendar.operational_analysis.task_relationships.event_count).toBe(1);
    expect(context.calendar.operational_analysis.task_relationships.truncated).toBe(false);
    expect(context.calendar.operational_analysis.task_relationships.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event_id: fixture.eventId,
          linked_task_count: 1,
          open_linked_task_count: 1,
        }),
      ]),
    );
    expect(context.calendar.operational_analysis.task_relationships).toEqual(
      expect.objectContaining({
        event_count: 1,
        events_with_tasks_count: 1,
        events_without_tasks_count: 0,
        linked_task_count: 1,
        events: [
          expect.objectContaining({
            event_id: fixture.eventId,
            linked_task_count: 1,
            open_linked_task_count: 1,
            completed_linked_task_count: 0,
          }),
        ],
      }),
    );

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
    const overdueTaskRecommendation = result.recommendations.find(item => item.id === "overdue_tasks")
    expect(overdueTaskRecommendation?.evidence_records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: fixture.taskIds[2],
          href: `/tasks/class/${encodeURIComponent(fixture.taskIds[2])}`,
          detail: expect.stringContaining("優先度：中"),
        }),
      ]),
    )
    expect(overdueTaskRecommendation?.evidence_note).toContain("最大3件")
    const unassignedTaskRecommendation = result.recommendations.find(item => item.id === "unassigned_tasks")
    expect(unassignedTaskRecommendation?.evidence_records?.length).toBeGreaterThan(0)
    expect(unassignedTaskRecommendation?.evidence_records?.every(record => record.detail.includes("担当未設定"))).toBe(true)
    expect(unassignedTaskRecommendation?.evidence_note).toContain("最大3件")
    const overdueSubmissionRecommendation = result.recommendations.find(item => item.id === "overdue_submissions")
    expect(overdueSubmissionRecommendation?.evidence_records).toEqual([
      expect.objectContaining({
        id: fixture.submissionId,
        href: `/submissions/${encodeURIComponent(fixture.submissionId)}`,
        detail: expect.stringContaining("準備中"),
      }),
    ])
    expect(overdueSubmissionRecommendation?.evidence_note).toBeUndefined()

    expect(context.accounting.summary).toEqual({
      budget_amount: 10000, purchase_amount: 12000, remaining_budget: -2000,
      receipt_count: 1,
      reimbursements: [{ status: "pending", count: 1, amount: 7000 }],
    });
    expect(context.accounting.budget_items).toEqual([
      expect.objectContaining({ name: "AIテスト備品", budgeted_amount: 5000, used_amount: 7000, remaining_amount: -2000 }),
    ]);
    expect(context.accounting.over_budget_item_count_in_sample).toBe(1);
    expect(result.sources).toEqual(expect.arrayContaining([expect.objectContaining({ type: "accounting", href: "/accounting" })]));
    expect(result.recommendations).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "budget_overrun", priority: "high" }),
      expect.objectContaining({ id: "budget_item_overrun", priority: "medium" }),
    ]));
    expect(result.recommendations[0]?.priority).toBe("high");
    expect(result.recommendations.length).toBeLessThanOrEqual(10);

    expect(context.cross_domain_analysis.signals).toEqual(expect.arrayContaining([
      expect.objectContaining({
        key: "role_overdue_tasks",
        domain: "tasks",
        severity: "attention",
        count: 1,
      }),
      expect.objectContaining({
        key: "role_tasks_due_soon",
        domain: "tasks",
        count: 1,
      }),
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
        count: 37,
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
      expect.objectContaining({ key: "budget_overrun", domain: "accounting", severity: "attention", count: 1 }),
      expect.objectContaining({ key: "budget_item_overrun", domain: "accounting", count: 1 }),
      expect.objectContaining({ key: "pending_reimbursements", domain: "accounting", count: 1 }),
    ]));
  });

  it("limits role-member candidate query results while preserving the total candidate count", async () => {
    const fixture = await createContextFixture();
    const extraUserIds = Array.from({ length: 6 }, () => crypto.randomUUID());
    fixture.userIds.push(...extraUserIds);
    await env.DB.batch(extraUserIds.flatMap((userId, index) => [
      env.DB.prepare(
        "INSERT INTO users (id, student_number, name, nickname) VALUES (?, ?, ?, ?)",
      ).bind(userId, `ai-candidate-${userId}`, `追加候補者${index}`, null),
      env.DB.prepare(
        "INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)",
      ).bind(userId, fixture.roleId),
    ]));

    const candidates = await getRoleMemberCandidates(env.DB, [fixture.taskId]);
    expect(candidates).toHaveLength(6);
    expect(candidates.every(candidate => candidate.candidate_count === 7)).toBe(true);
    expect(new Set(candidates.map(candidate => candidate.id)).size).toBe(6);
    expect(candidates.some(candidate => candidate.id === fixture.userIds[0])).toBe(false);
    expect(candidates.some(candidate => candidate.id === fixture.userIds[1])).toBe(false);
  });

  it("returns direct links to individual records only for authorized data sources", async () => {
    const fixture = await createContextFixture();
    const result = await getAuthorizedContext(env, fixture.userIds[0]);
    const sources = new Map(result.sources.map(source => [source.type, source]));

    expect(sources.get("tasks")?.items).toContainEqual({
      id: fixture.taskId,
      title: "AIコンテキスト確認タスク",
      href: `/tasks/class/${fixture.taskId}`,
    });
    expect(sources.get("calendar")?.items).toContainEqual({
      id: fixture.eventId,
      title: "AIコンテキスト確認予定",
      href: `/calendar/${fixture.eventId}`,
    });
    expect(sources.get("submissions")?.items).toContainEqual({
      id: fixture.submissionId,
      title: "AIテスト提出物",
      href: `/submissions/${fixture.submissionId}`,
    });
    expect(sources.get("tasks")?.items_truncated).toBe(true);
    expect(sources.get("calendar")?.items_truncated).toBe(false);
    expect(sources.get("submissions")?.items_truncated).toBe(false);
    expect(sources.has("news")).toBe(false);
  });

  it("searches matching operational records only within the caller's view permissions", async () => {
    const fixture = await createContextFixture();
    const results = await searchAuthorizedRecords(
      env,
      fixture.userIds[0],
      JSON.stringify({
        query: "AIコンテキスト確認",
        domains: ["tasks", "calendar", "minutes", "submissions"],
        limit: 3,
      }),
    );
    const byDomain = new Map(results.map(result => [result.domain, result]));

    expect(byDomain.get("tasks")?.items).toContainEqual(expect.objectContaining({
      id: fixture.taskId,
      title: "AIコンテキスト確認タスク",
      href: `/tasks/class/${fixture.taskId}`,
    }));
    expect(byDomain.get("calendar")?.items).toContainEqual(expect.objectContaining({
      id: fixture.eventId,
      title: "AIコンテキスト確認予定",
      href: `/calendar/${fixture.eventId}`,
    }));
    expect(results.every(result => result.items.length <= 3)).toBe(true);

    const minutesAndSubmissions = await searchAuthorizedRecords(
      env,
      fixture.userIds[0],
      JSON.stringify({ query: "AIテスト", domains: ["minutes", "submissions"], limit: 3 }),
    );
    expect(minutesAndSubmissions.find(result => result.domain === "minutes")?.items)
      .toContainEqual(expect.objectContaining({ id: fixture.minuteId, title: "AIテスト議事録" }));
    expect(minutesAndSubmissions.find(result => result.domain === "submissions")?.items)
      .toContainEqual(expect.objectContaining({ id: fixture.submissionId, title: "AIテスト提出物" }));

    const accounting = await searchAuthorizedRecords(
      env,
      fixture.userIds[0],
      JSON.stringify({ query: "AIテスト備品", domains: ["accounting"], limit: 3 }),
    );
    expect(accounting[0]?.items).toContainEqual(expect.objectContaining({
      id: fixture.budgetItemId,
      title: "AIテスト備品",
    }));

    const unauthorized = await searchAuthorizedRecords(
      env,
      fixture.userIds[1],
      JSON.stringify({ query: "AIコンテキスト確認", domains: ["tasks", "calendar", "minutes", "submissions"] }),
    );
    expect(unauthorized).toEqual([]);
  });

  it("rejects malformed search tool arguments and ignores unsupported domains", async () => {
    const fixture = await createContextFixture();
    expect(await searchAuthorizedRecords(env, fixture.userIds[0], "{")).toEqual([]);
    expect(await searchAuthorizedRecords(
      env,
      fixture.userIds[0],
      JSON.stringify({ query: "AIコンテキスト確認", domains: ["users", "permissions"] }),
    )).toEqual([]);
    expect(await searchAuthorizedRecords(
      env,
      fixture.userIds[0],
      JSON.stringify({ query: "   ", domains: ["tasks"] }),
    )).toEqual([]);

    const cappedDomains = await searchAuthorizedRecords(
      env,
      fixture.userIds[0],
      JSON.stringify({
        query: "AI",
        domains: ["tasks", "calendar", "minutes", "submissions", "news", "accounting"],
        limit: 3,
      }),
    );
    expect(cappedDomains.length).toBeLessThanOrEqual(3);
  });

  it("does not expose task or calendar analysis without the matching view permissions", async () => {
    const fixture = await createContextFixture();
    const result = await getAuthorizedContext(env, fixture.userIds[1]);

    expect(result.context).not.toHaveProperty("tasks");
    expect(result.context).not.toHaveProperty("calendar");
    expect(result.context).not.toHaveProperty("minutes");
    expect(result.context).not.toHaveProperty("submissions");
    expect(result.context).not.toHaveProperty("accounting");
    expect(result.context).not.toHaveProperty("cross_domain_analysis");
    expect(result.sources).toEqual([]);
    expect(result.recommendations).toEqual([]);
  });
});


describe("AI operation proposal extraction", () => {
  const allowedTasks = [
    {
      id: "task-1",
      title: "衣装資料を作成する",
      status: "todo",
      priority: "medium",
      due_at: null,
      assignees: [],
      allowed_operations: ["task.status.update", "task.deadline.update", "task.assignees.update", "task.priority.update"] as Array<"task.status.update" | "task.deadline.update" | "task.assignees.update" | "task.priority.update">,
    },
  ];
  const allowedUsers = [{ id: "user-1", name: "山田太郎", nickname: null }];

  it("extracts a proposal only for a task in the authorized candidate list", () => {
    const result = extractOperationProposal(
      `衣装資料の作成を進行中にする提案です。
<operation_proposal>{"task_id":"task-1","status":"in_progress","reason":"作業を開始したため"}</operation_proposal>`,
      allowedTasks,
    );
    expect(result.answer).toBe("衣装資料の作成を進行中にする提案です。");
    expect(result.proposal).toEqual({
      type: "task.status.update",
      task_id: "task-1",
      task_title: "衣装資料を作成する",
      current_status: "todo",
      target_status: "in_progress",
      reason: "作業を開始したため",
    });
  });

  it("extracts task priority proposals only for authorized tasks and explicit targets", () => {
    const answer = "<operation_proposal>{\"type\":\"task.priority.update\",\"task_id\":\"task-1\",\"priority\":\"high\",\"reason\":\"優先して確認するため\"}</operation_proposal>";
    const extracted = extractOperationProposal(answer, allowedTasks);
    expect(extracted.proposal).toEqual({
      type: "task.priority.update",
      task_id: "task-1",
      task_title: "衣装資料を作成する",
      current_priority: "medium",
      target_priority: "high",
      reason: "優先して確認するため",
    });
    const noPermission = extractOperationProposal(
      answer,
      [{ ...allowedTasks[0], allowed_operations: ["task.status.update"] }],
    );
    expect(noPermission.proposal).toBeNull();
    expect(getExplicitTaskPriorityTarget("衣装資料を作成するタスクの優先度を高くして")).toBe("high");
    expect(getExplicitTaskPriorityTarget("衣装資料を作成するタスクを最優先にして")).toBe("urgent");
    expect(getExplicitTaskPriorityTarget("タスクの優先度を見直したい")).toBeNull();
  });

  it("extracts deadline and assignee proposals only from allowed fields", () => {
    const deadline = extractOperationProposal(
      "<operation_proposal>{\"type\":\"task.deadline.update\",\"task_id\":\"task-1\",\"due_at\":\"2027-01-15\",\"reason\":\"準備期間を確保するため\"}</operation_proposal>",
      allowedTasks,
      allowedUsers,
    );
    expect(deadline.proposal).toMatchObject({
      type: "task.deadline.update",
      current_due_at: null,
      target_due_at: "2027-01-15",
    });

    const assignees = extractOperationProposal(
      "<operation_proposal>{\"type\":\"task.assignees.update\",\"task_id\":\"task-1\",\"assignee_user_ids\":[\"user-1\"]}</operation_proposal>",
      allowedTasks,
      allowedUsers,
    );
    expect(assignees.proposal).toMatchObject({
      type: "task.assignees.update",
      target_assignee_user_ids: ["user-1"],
      target_assignee_names: ["山田太郎"],
    });

    const invalidUser = extractOperationProposal(
      "<operation_proposal>{\"type\":\"task.assignees.update\",\"task_id\":\"task-1\",\"assignee_user_ids\":[\"unknown\"]}</operation_proposal>",
      allowedTasks,
      allowedUsers,
    );
    expect(invalidUser.proposal).toBeNull();
  });

  it("extracts task creation proposals only when task creation is authorized", () => {
    const answer = "<operation_proposal>{\"type\":\"task.create\",\"title\":\"衣装資料を整理する\",\"description\":\"資料を集める\",\"scope\":\"class\",\"priority\":\"high\",\"due_at\":\"2027-01-20\",\"reason\":\"依頼されたため\"}</operation_proposal>";
    const allowed = extractOperationProposal(answer, allowedTasks, allowedUsers, false, true);
    expect(allowed.proposal).toEqual({
      type: "task.create",
      title: "衣装資料を整理する",
      description: "資料を集める",
      scope: "class",
      priority: "high",
      due_at: "2027-01-20",
      reason: "依頼されたため",
    });
    expect(extractOperationProposal(answer, allowedTasks, allowedUsers, false, false).proposal).toBeNull();
    const invalidScope = extractOperationProposal(
      "<operation_proposal>{\"type\":\"task.create\",\"title\":\"タスク\",\"scope\":\"global\"}</operation_proposal>",
      allowedTasks,
      allowedUsers,
      false,
      true,
    );
    expect(invalidScope.proposal).toBeNull();
  });

  it("requires explicit task creation wording and scope", () => {
    expect(isExplicitTaskCreateIntent("クラス全体のタスクを作成して")).toBe(true);
    expect(isExplicitTaskCreateIntent("代表者向けのタスクを追加して")).toBe(true);
    expect(isExplicitTaskCreateIntent("タスクの作成方法を教えて")).toBe(false);
    expect(isExplicitTaskCreateIntent("タスクを作成して")).toBe(false);
  });

  it("extracts news creation proposals only when news creation is authorized", () => {
    const answer = "<operation_proposal>{\"type\":\"news.create\",\"title\":\"衣装合わせのお知らせ\",\"detail\":\"次回の活動で衣装合わせを行います。\",\"author\":null,\"is_important\":true,\"reason\":\"依頼されたため\"}</operation_proposal>";
    const allowed = extractOperationProposal(answer, allowedTasks, allowedUsers, false, false, true);
    expect(allowed.proposal).toEqual({
      type: "news.create",
      title: "衣装合わせのお知らせ",
      detail: "次回の活動で衣装合わせを行います。",
      author: null,
      is_important: true,
      reason: "依頼されたため",
    });
    expect(extractOperationProposal(answer, allowedTasks, allowedUsers, false, false, false).proposal).toBeNull();
    const invalid = extractOperationProposal(
      "<operation_proposal>{\"type\":\"news.create\",\"title\":\"お知らせ\",\"detail\":\"本文\",\"author\":null,\"is_important\":\"true\"}</operation_proposal>",
      allowedTasks,
      allowedUsers,
      false,
      false,
      true,
    );
    expect(invalid.proposal).toBeNull();
  });

  it("requires explicit news creation wording", () => {
    expect(isExplicitNewsCreateIntent("お知らせを作成して")).toBe(true);
    expect(isExplicitNewsCreateIntent("次の内容でニュースを投稿して")).toBe(true);
    expect(isExplicitNewsCreateIntent("お知らせの作成方法を教えて")).toBe(false);
    expect(isExplicitNewsCreateIntent("お知らせを作成できる？")).toBe(false);
  });

  it("extracts a calendar event proposal only when calendar creation is authorized", () => {
    const answer = `予定を作成する提案です。
<operation_proposal>{"type":"calendar.event.create","title":"舞台リハーサル","starts_at":"2027-01-15T10:00:00+09:00","ends_at":"2027-01-15T12:00:00+09:00","is_all_day":false,"location":"体育館","description":null,"category_id":null,"reason":"依頼された予定"}</operation_proposal>`;
    const allowed = extractOperationProposal(answer, allowedTasks, allowedUsers, true);
    expect(allowed.proposal).toMatchObject({
      type: "calendar.event.create",
      title: "舞台リハーサル",
      starts_at: "2027-01-15T10:00:00+09:00",
      ends_at: "2027-01-15T12:00:00+09:00",
      is_all_day: false,
      location: "体育館",
      category_id: null,
    });
    expect(extractOperationProposal(answer, allowedTasks, allowedUsers, false).proposal).toBeNull();
  });

  it("rejects malformed calendar event proposals", () => {
    const invalid = extractOperationProposal(
      `<operation_proposal>{"type":"calendar.event.create","title":"予定","starts_at":"2027-01-15T12:00:00+09:00","ends_at":"2027-01-15T10:00:00+09:00","is_all_day":false,"location":null,"description":null,"category_id":null}</operation_proposal>`,
      allowedTasks,
      allowedUsers,
      true,
    );
    expect(invalid.proposal).toBeNull();
  });

  it("does not create proposals for unknown tasks", () => {
    const result = extractOperationProposal(
      `<operation_proposal>{"task_id":"other-task","status":"done"}</operation_proposal>`,
      allowedTasks,
    );
    expect(result.proposal).toBeNull();
  });

  it("does not create proposals for invalid or unchanged statuses", () => {
    const invalid = extractOperationProposal(
      `<operation_proposal>{"task_id":"task-1","status":"deleted"}</operation_proposal>`,
      allowedTasks,
    );
    const unchanged = extractOperationProposal(
      `<operation_proposal>{"task_id":"task-1","status":"todo"}</operation_proposal>`,
      allowedTasks,
    );
    expect(invalid.proposal).toBeNull();
    expect(unchanged.proposal).toBeNull();
  });

  it("removes malformed proposal metadata from the user-visible answer", () => {
    const result = extractOperationProposal(
      `回答です。<operation_proposal>{not-json}</operation_proposal>`,
      allowedTasks,
    );
    expect(result.answer).toBe("回答です。");
    expect(result.proposal).toBeNull();
  });
});


describe("AI explicit calendar creation intent", () => {
  it("accepts direct requests to create or add an event", () => {
    expect(isExplicitCalendarCreateIntent("明日10時に会議を入れて")).toBe(true);
    expect(isExplicitCalendarCreateIntent("リハーサルの予定を作成して")).toBe(true);
    expect(isExplicitCalendarCreateIntent("カレンダーに予定を追加して")).toBe(true);
  });

  it("does not treat questions about how to create events as execution requests", () => {
    expect(isExplicitCalendarCreateIntent("予定を作成する方法を教えて")).toBe(false);
    expect(isExplicitCalendarCreateIntent("カレンダーに予定を追加できる？")).toBe(false);
    expect(isExplicitCalendarCreateIntent("明日の会議について教えて")).toBe(false);
  });
});


describe("AI explicit task status intent", () => {
  it("recognizes an explicit requested target status", () => {
    expect(getExplicitTaskStatusTarget("このタスクを完了にして")).toBe("done");
    expect(getExplicitTaskStatusTarget("衣装資料を進行中に変更して")).toBe("in_progress");
    expect(getExplicitTaskStatusTarget("この作業を確認待ちにして")).toBe("review");
    expect(getExplicitTaskStatusTarget("未着手に戻して")).toBe("todo");
  });

  it("recognizes explicit deadline, assignee, and task-name intent", () => {
    expect(getExplicitTaskDeadlineTarget("衣装資料を作成するの期限を2027-01-15に変更して")).toBe("2027-01-15");
    expect(getExplicitTaskDeadlineTarget("期限を適当に延ばして")).toBeNull();
    expect(getExplicitTaskAssigneeTarget("衣装資料を作成するの担当を山田太郎に変更して", [{ id: "user-1", name: "山田太郎", nickname: null }])).toBe("user-1");
    expect(getExplicitTaskAssigneeTarget("担当者を決めて", [{ id: "user-1", name: "山田太郎", nickname: null }])).toBeNull();
    expect(getExplicitTaskAssigneeTarget("衣装資料を作成するの担当を変更して。山田太郎が今の担当です。", [{ id: "user-1", name: "山田太郎", nickname: null }])).toBeNull();
    expect(getExplicitTaskTargetId("衣装資料を作成するの期限を2027-01-15に変更して", [{ id: "task-1", title: "衣装資料を作成する" }])).toBe("task-1");
  });

  it("does not infer a target status from a question or an ambiguous request", () => {
    expect(getExplicitTaskStatusTarget("完了したタスクを一覧にして")).toBeNull();
    expect(getExplicitTaskStatusTarget("タスクの進捗を更新して")).toBeNull();
    expect(getExplicitTaskStatusTarget("完了にして、確認待ちにもして")).toBeNull();
  });
});


describe("AI read-only Function Calling orchestration", () => {
  it("does not run a second inference when the model answers without calling a tool", async () => {
    const messages = [{ role: "user" as const, content: "今日の準備で大切なことは？" }];
    let inferenceCount = 0;
    let searchCount = 0;
    const result = await runModelWithReadTools(
      messages,
      async (_currentMessages, options) => {
        inferenceCount += 1;
        expect(options.tool_choice).toBe("auto");
        return {
          choices: [{ message: { content: "まず期限の近い準備を確認しましょう。" } }],
          usage: { prompt_tokens: 80, completion_tokens: 24 },
        };
      },
      async () => {
        searchCount += 1;
        return [];
      },
    );

    expect(inferenceCount).toBe(1);
    expect(searchCount).toBe(0);
    expect(result.response.choices?.[0]?.message?.content).toContain("期限の近い準備");
    expect(result.promptTokens).toBe(80);
    expect(result.completionTokens).toBe(24);
    expect(result.searchResults).toEqual([]);
  });

  it("runs the search tool and sends its results to a final inference", async () => {
    const messages = [{ role: "user" as const, content: "議事録を調べて" }];
    const calls: Array<{ messages: Array<{ role: string; content: string; tool_call_id?: string }>; options: { tools?: unknown[]; tool_choice?: string } }> = [];
    const searchResults = [{
      domain: "minutes" as const,
      label: "議事録",
      count: 1,
      items: [{ id: "minute-1", title: "舞台準備の議事録", href: "/minutes" }],
    }];
    const result = await runModelWithReadTools(
      messages,
      async (currentMessages, options) => {
        calls.push({ messages: currentMessages.map(message => ({ role: message.role, content: message.content, tool_call_id: message.tool_call_id })), options });
        if (calls.length === 1) {
          return {
            choices: [{
              message: {
                content: null,
                tool_calls: [{
                  id: "call-1",
                  type: "function",
                  function: {
                    name: "search_authorized_records",
                    arguments: JSON.stringify({ query: "舞台", domains: ["minutes"] }),
                  },
                }],
              },
            }],
            usage: { prompt_tokens: 100, completion_tokens: 20 },
          };
        }
        return {
          choices: [{ message: { content: "議事録を確認したところ、舞台準備について記録があります。" } }],
          usage: { prompt_tokens: 150, completion_tokens: 30 },
        };
      },
      async rawArguments => {
        expect(JSON.parse(rawArguments)).toEqual({ query: "舞台", domains: ["minutes"] });
        return searchResults;
      },
    );

    expect(calls).toHaveLength(2);
    expect(calls[0].options).toMatchObject({ tool_choice: "auto" });
    expect(calls[0].options.tools).toBeDefined();
    expect(calls[1].options).toEqual({ tool_choice: "none" });
    expect(calls[1].messages.some(message => message.role === "tool" && message.content === JSON.stringify(searchResults))).toBe(true);
    expect(result.response.choices?.[0]?.message?.content).toContain("議事録を確認");
    expect(result.promptTokens).toBe(250);
    expect(result.completionTokens).toBe(50);
    expect(result.searchResults).toEqual(searchResults);
  });

  it("limits execution to two tool calls and returns a tool error for additional calls", async () => {
    const messages = [{ role: "user" as const, content: "検索して" }];
    let searchCount = 0;
    let finalMessages: Array<{ role: string; content: string; tool_call_id?: string }> = [];
    const result = await runModelWithReadTools(
      messages,
      async (currentMessages, options) => {
        if (options.tool_choice === "auto") {
          return {
            choices: [{
              message: {
                content: null,
                tool_calls: [1, 2, 3].map(index => ({
                  id: `call-${index}`,
                  type: "function" as const,
                  function: {
                    name: "search_authorized_records",
                    arguments: JSON.stringify({ query: `q${index}`, domains: ["tasks"] }),
                  },
                })),
              },
            }],
          };
        }
        finalMessages = currentMessages.map(message => ({
          role: message.role,
          content: message.content,
          tool_call_id: message.tool_call_id,
        }));
        return { choices: [{ message: { content: "検索結果をまとめました。" } }] };
      },
      async () => {
        searchCount += 1;
        return [];
      },
    );

    expect(searchCount).toBe(2);
    expect(finalMessages).toContainEqual(expect.objectContaining({
      role: "tool",
      tool_call_id: "call-3",
      content: JSON.stringify({ error: "Read tool call limit reached" }),
    }));
    expect(result.response.choices?.[0]?.message?.content).toBe("検索結果をまとめました。");
  });

  it("normalizes malformed tool-call IDs and missing function fields without crashing", async () => {
    const messages = [{ role: "user" as const, content: "検索して" }];
    let finalMessages: Array<{ role: string; content: string; tool_call_id?: string }> = [];
    const result = await runModelWithReadTools(
      messages,
      async (currentMessages, options) => options.tool_choice === "auto"
        ? {
            choices: [{
              message: {
                content: null,
                tool_calls: [
                  { id: "", type: "function", function: { name: "unknown_tool", arguments: "{}" } },
                  { id: "call-missing-function", type: "function" } as never,
                ],
              },
            }],
          }
        : (() => {
            finalMessages = currentMessages.map(message => ({
              role: message.role,
              content: message.content,
              tool_call_id: message.tool_call_id,
            }));
            return { choices: [{ message: { content: "検索ツールの形式を確認できませんでした。" } }] };
          })(),
      async () => {
        throw new Error("must not execute unsupported calls");
      },
    );

    expect(finalMessages).toContainEqual(expect.objectContaining({
      role: "tool",
      tool_call_id: "call-missing-function",
      content: JSON.stringify({ error: "Unsupported read tool" }),
    }));
    expect(finalMessages).toContainEqual(expect.objectContaining({
      role: "tool",
      tool_call_id: "invalid-read-tool-call-1",
      content: JSON.stringify({ error: "Unsupported read tool" }),
    }));
    expect(finalMessages).toContainEqual(expect.objectContaining({
      role: "tool",
      tool_call_id: "call-missing-function",
      content: JSON.stringify({ error: "Unsupported read tool" }),
    }));
    expect(result.response.choices?.[0]?.message?.content).toContain("形式を確認");
    expect(result.searchResults).toEqual([]);
  });

  it("converts search executor failures into a safe tool error and completes the conversation", async () => {
    const messages = [{ role: "user" as const, content: "議事録を調べて" }];
    let inferenceCount = 0;
    let finalMessages: Array<{ role: string; content: string; tool_call_id?: string }> = [];
    const result = await runModelWithReadTools(
      messages,
      async (currentMessages, options) => {
        inferenceCount += 1;
        if (options.tool_choice === "auto") {
          return {
            choices: [{
              message: {
                content: null,
                tool_calls: [{
                  id: "call-failing-search",
                  type: "function",
                  function: {
                    name: "search_authorized_records",
                    arguments: JSON.stringify({ query: "舞台", domains: ["minutes"] }),
                  },
                }],
              },
            }],
          };
        }
        finalMessages = currentMessages.map(message => ({
          role: message.role,
          content: message.content,
          tool_call_id: message.tool_call_id,
        }));
        return {
          choices: [{ message: { content: "検索処理で問題が発生したため、記録を確認できませんでした。" } }],
          usage: { prompt_tokens: 40, completion_tokens: 12 },
        };
      },
      async () => {
        throw new Error("database unavailable");
      },
    );

    expect(inferenceCount).toBe(2);
    expect(finalMessages).toContainEqual(expect.objectContaining({
      role: "tool",
      tool_call_id: "call-failing-search",
      content: JSON.stringify({ error: "Read tool execution failed. No search results are available." }),
    }));
    expect(finalMessages.some(message => message.content.includes("database unavailable"))).toBe(false);
    expect(result.searchResults).toEqual([]);
    expect(result.promptTokens).toBe(40);
    expect(result.completionTokens).toBe(12);
  });

  it("does not execute unknown tool names", async () => {
    const messages = [{ role: "user" as const, content: "検索して" }];
    let searchCount = 0;
    let finalMessages: Array<{ role: string; content: string; tool_call_id?: string }> = [];
    const result = await runModelWithReadTools(
      messages,
      async (currentMessages, options) => options.tool_choice === "auto"
        ? {
            choices: [{
              message: {
                content: null,
                tool_calls: [{
                  id: "call-unknown",
                  type: "function",
                  function: { name: "delete_records", arguments: "{}" },
                }],
              },
            }],
          }
        : (() => { finalMessages = currentMessages.map(message => ({ role: message.role, content: message.content, tool_call_id: message.tool_call_id })); return { choices: [{ message: { content: "読み取り専用の検索だけを利用できます。" } }] }; })(),
      async () => {
        searchCount += 1;
        return [];
      },
    );

    expect(searchCount).toBe(0);
    expect(finalMessages.some(message => message.role === "tool" && message.content.includes("Unsupported read tool"))).toBe(true);
    expect(result.response.choices?.[0]?.message?.content).toContain("読み取り専用");
  });
});
