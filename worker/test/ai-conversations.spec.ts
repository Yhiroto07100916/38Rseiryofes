declare const __D1_MIGRATIONS__: string;

import { applyD1Migrations, env, SELF } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { extractMemoryConflictProposal } from "../src/routes/ai";

beforeAll(async () => {
  const migrations = JSON.parse(__D1_MIGRATIONS__);
  await applyD1Migrations(env.DB, migrations);
});

const fixtures: Array<{
  userId: string;
  sessionId: string;
  conversationId: string;
  messageId: string;
}> = [];

async function createFixture(label: string) {
  const fixture = {
    userId: crypto.randomUUID(),
    sessionId: crypto.randomUUID(),
    conversationId: crypto.randomUUID(),
    messageId: crypto.randomUUID(),
  };
  fixtures.push(fixture);

  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, student_number, name) VALUES (?, ?, ?)",
    ).bind(fixture.userId, `ai-conversation-${fixture.userId}`, label),
    env.DB.prepare(
      "INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, datetime('now', '+1 day'))",
    ).bind(fixture.sessionId, fixture.userId),
    env.DB.prepare(
      "INSERT INTO ai_conversations (id, user_id, title) VALUES (?, ?, ?)",
    ).bind(fixture.conversationId, fixture.userId, `${label}の会話`),
    env.DB.prepare(
      "INSERT INTO ai_messages (id, conversation_id, role, content) VALUES (?, ?, 'assistant', ?)",
    ).bind(fixture.messageId, fixture.conversationId, `${label}のメッセージ`),
  ]);

  return { ...fixture, cookie: `session_id=${fixture.sessionId}` };
}

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM ai_conversations WHERE id = ?").bind(fixture.conversationId),
      env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(fixture.sessionId),
      env.DB.prepare("DELETE FROM users WHERE id = ?").bind(fixture.userId),
    ]);
  }
});

describe("AI memory conflict proposals", () => {
  it("accepts only a proposal for one of the user's saved memories", () => {
    const memories = [{
      id: "memory-owned",
      content: "以前の内容",
      updated_at: "2026-12-01T00:00:00.000Z",
    }];
    const answer = "内容が変わったようです。\n<memory_conflict_proposal>{\"memory_id\":\"memory-owned\",\"proposed_content\":\"新しい内容\",\"reason\":\"本人から訂正がありました\"}</memory_conflict_proposal>";
    const result = extractMemoryConflictProposal(answer, memories);
    expect(result.answer).toBe("内容が変わったようです。");
    expect(result.proposal).toMatchObject({
      memory_id: "memory-owned",
      existing_content: "以前の内容",
      proposed_content: "新しい内容",
      expected_updated_at: "2026-12-01T00:00:00.000Z",
    });
  });

  it("strips invalid proposal markers and never proposes unknown or unchanged memories", () => {
    const memories = [{
      id: "memory-owned",
      content: "同じ内容",
      updated_at: "2026-12-01T00:00:00.000Z",
    }];
    const unknown = extractMemoryConflictProposal(
      '<memory_conflict_proposal>{"memory_id":"other-user-memory","proposed_content":"更新"}</memory_conflict_proposal>回答',
      memories,
    );
    expect(unknown.answer).toBe("回答");
    expect(unknown.proposal).toBeNull();

    const unchanged = extractMemoryConflictProposal(
      '<memory_conflict_proposal>{"memory_id":"memory-owned","proposed_content":"同じ内容"}</memory_conflict_proposal>回答',
      memories,
    );
    expect(unchanged.answer).toBe("回答");
    expect(unchanged.proposal).toBeNull();
  });
});

describe("AI conversation ownership", () => {
  it("lists only conversations owned by the authenticated user", async () => {
    const owner = await createFixture("所有者");
    const other = await createFixture("別の利用者");

    const response = await SELF.fetch("http://example.com/api/ai/conversations", {
      headers: { Cookie: owner.cookie },
    });

    expect(response.status).toBe(200);
    const body = await response.json() as {
      conversations: Array<{ id: string; title: string }>;
    };
    expect(body.conversations.map(item => item.id)).toContain(owner.conversationId);
    expect(body.conversations.map(item => item.id)).not.toContain(other.conversationId);
  });

  it("returns 404 when another user tries to read a conversation", async () => {
    const owner = await createFixture("所有者");
    const other = await createFixture("別の利用者");

    const response = await SELF.fetch(
      `http://example.com/api/ai/conversations/${owner.conversationId}`,
      { headers: { Cookie: other.cookie } },
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Conversation not found" });
  });

  it("does not delete another user's conversation or messages", async () => {
    const owner = await createFixture("所有者");
    const other = await createFixture("別の利用者");

    const response = await SELF.fetch(
      `http://example.com/api/ai/conversations/${owner.conversationId}`,
      { method: "DELETE", headers: { Cookie: other.cookie } },
    );

    expect(response.status).toBe(404);
    expect(await env.DB.prepare(
      "SELECT id FROM ai_conversations WHERE id = ? AND user_id = ?",
    ).bind(owner.conversationId, owner.userId).first()).not.toBeNull();
    expect(await env.DB.prepare(
      "SELECT id FROM ai_messages WHERE id = ? AND conversation_id = ?",
    ).bind(owner.messageId, owner.conversationId).first()).not.toBeNull();
  });

  it("deletes the owner's conversation and its messages together", async () => {
    const owner = await createFixture("所有者");

    const response = await SELF.fetch(
      `http://example.com/api/ai/conversations/${owner.conversationId}`,
      { method: "DELETE", headers: { Cookie: owner.cookie } },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(await env.DB.prepare(
      "SELECT id FROM ai_conversations WHERE id = ?",
    ).bind(owner.conversationId).first()).toBeNull();
    expect(await env.DB.prepare(
      "SELECT id FROM ai_messages WHERE id = ?",
    ).bind(owner.messageId).first()).toBeNull();
  });

  it("rejects a chat request that references another user's conversation before reserving usage", async () => {
    const owner = await createFixture("所有者");
    const other = await createFixture("別の利用者");

    const response = await SELF.fetch("http://example.com/api/ai/chat", {
      method: "POST",
      headers: {
        Cookie: other.cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        conversation_id: owner.conversationId,
        message: "この会話を続けて",
      }),
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Conversation not found" });
    const usageDate = new Date().toISOString().slice(0, 10);
    expect(await env.DB.prepare(
      "SELECT request_count FROM ai_usage_daily WHERE user_id = ? AND usage_date = ?",
    ).bind(other.userId, usageDate).first()).toBeNull();
  });
});

describe("AI chat input validation", () => {
  it("rejects malformed, empty, and oversized messages without reserving usage", async () => {
    const user = await createFixture("入力検証");
    const headers = {
      Cookie: user.cookie,
      "Content-Type": "application/json",
    };

    const malformed = await SELF.fetch("http://example.com/api/ai/chat", {
      method: "POST",
      headers,
      body: "{",
    });
    expect(malformed.status).toBe(400);

    const empty = await SELF.fetch("http://example.com/api/ai/chat", {
      method: "POST",
      headers,
      body: JSON.stringify({ message: "   " }),
    });
    expect(empty.status).toBe(400);

    const oversized = await SELF.fetch("http://example.com/api/ai/chat", {
      method: "POST",
      headers,
      body: JSON.stringify({ message: "あ".repeat(1201) }),
    });
    expect(oversized.status).toBe(400);

    const usageDate = new Date().toISOString().slice(0, 10);
    expect(await env.DB.prepare(
      "SELECT request_count FROM ai_usage_daily WHERE user_id = ? AND usage_date = ?",
    ).bind(user.userId, usageDate).first()).toBeNull();
  });
});

describe("AI daily usage limits", () => {
  it("blocks requests at the per-user limit before writing a message", async () => {
    const user = await createFixture("利用上限");
    const usageDate = new Date().toISOString().slice(0, 10);
    await env.DB.prepare(
      "INSERT INTO ai_usage_daily (user_id, usage_date, request_count) VALUES (?, ?, 5)",
    ).bind(user.userId, usageDate).run();

    const response = await SELF.fetch("http://example.com/api/ai/chat", {
      method: "POST",
      headers: {
        Cookie: user.cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        conversation_id: user.conversationId,
        message: "今日の進捗を教えて",
      }),
    });

    expect(response.status).toBe(429);
    expect((await response.json() as { limit_scope: string }).limit_scope).toBe("user");
    expect(await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM ai_messages WHERE conversation_id = ?",
    ).bind(user.conversationId).first<{ count: number }>()).toEqual({ count: 1 });
    expect(await env.DB.prepare(
      "SELECT request_count FROM ai_usage_daily WHERE user_id = ? AND usage_date = ?",
    ).bind(user.userId, usageDate).first()).toEqual({ request_count: 5 });
  });
});


describe("AI user memories", () => {
  it("stores and lists only the authenticated user's explicitly saved memories", async () => {
    const owner = await createFixture("記憶所有者");
    const other = await createFixture("別の利用者");
    const saved = await SELF.fetch("http://example.com/api/ai/memories", {
      method: "POST",
      headers: { Cookie: owner.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ content: "回答は日本語で簡潔にする", category: "preference", source_conversation_id: owner.conversationId, source_message_id: owner.messageId }),
    });
    expect(saved.status).toBe(201);
    const savedBody = await saved.json() as { memory: { id: string; content: string; source_message_id: string } };
    expect(savedBody.memory.content).toBe("回答は日本語で簡潔にする");
    expect(savedBody.memory.source_message_id).toBe(owner.messageId);

    const otherSave = await SELF.fetch("http://example.com/api/ai/memories", {
      method: "POST",
      headers: { Cookie: other.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ content: "別ユーザーの記憶", category: "other" }),
    });
    expect(otherSave.status).toBe(201);
    const otherId = (await otherSave.json() as { memory: { id: string } }).memory.id;

    const listed = await SELF.fetch("http://example.com/api/ai/memories", { headers: { Cookie: owner.cookie } });
    expect(listed.status).toBe(200);
    const body = await listed.json() as { memories: Array<{ id: string }> };
    expect(body.memories.map(item => item.id)).toContain(savedBody.memory.id);
    expect(body.memories.map(item => item.id)).not.toContain(otherId);
  });

  it("rejects invalid content, categories, and another user's source conversation", async () => {
    const owner = await createFixture("記憶所有者");
    const other = await createFixture("別の利用者");
    const headers = { Cookie: owner.cookie, "Content-Type": "application/json" };
    const empty = await SELF.fetch("http://example.com/api/ai/memories", { method: "POST", headers, body: JSON.stringify({ content: "   ", category: "other" }) });
    expect(empty.status).toBe(400);
    const tooLong = await SELF.fetch("http://example.com/api/ai/memories", { method: "POST", headers, body: JSON.stringify({ content: "あ".repeat(501), category: "other" }) });
    expect(tooLong.status).toBe(400);
    const invalidCategory = await SELF.fetch("http://example.com/api/ai/memories", { method: "POST", headers, body: JSON.stringify({ content: "保存対象", category: "secret" }) });
    expect(invalidCategory.status).toBe(400);
    const foreignSource = await SELF.fetch("http://example.com/api/ai/memories", { method: "POST", headers, body: JSON.stringify({ content: "他人の会話を出典にしない", category: "other", source_conversation_id: other.conversationId }) });
    expect(foreignSource.status).toBe(404);
  });

  it("allows the owner to update and delete a memory but hides it from other users", async () => {
    const owner = await createFixture("記憶所有者");
    const other = await createFixture("別の利用者");
    const created = await SELF.fetch("http://example.com/api/ai/memories", {
      method: "POST",
      headers: { Cookie: owner.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ content: "最初の内容", category: "other" }),
    });
    const createdBody = await created.json() as { memory: { id: string; updated_at: string } }
    const memoryId = createdBody.memory.id
    const originalUpdatedAt = createdBody.memory.updated_at
    const foreignUpdate = await SELF.fetch("http://example.com/api/ai/memories/" + memoryId, {
      method: "PUT",
      headers: { Cookie: other.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ content: "書き換え", category: "other" }),
    });
    expect(foreignUpdate.status).toBe(404);
    const updated = await SELF.fetch("http://example.com/api/ai/memories/" + memoryId, {
      method: "PUT",
      headers: { Cookie: owner.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ content: "更新後の内容", category: "decision" }),
    });
    expect(updated.status).toBe(200);
    expect((await updated.json() as { memory: { content: string; category: string } }).memory).toMatchObject({ content: "更新後の内容", category: "decision" });
    const staleUpdate = await SELF.fetch("http://example.com/api/ai/memories/" + memoryId, {
      method: "PUT",
      headers: { Cookie: owner.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        content: "古い提案による上書き",
        category: "decision",
        expected_updated_at: originalUpdatedAt,
      }),
    });
    expect(staleUpdate.status).toBe(409);
    const stillUpdated = await env.DB.prepare("SELECT content FROM ai_user_memories WHERE id = ?").bind(memoryId).first<{ content: string }>();
    expect(stillUpdated?.content).toBe("更新後の内容");
    const foreignDelete = await SELF.fetch("http://example.com/api/ai/memories/" + memoryId, { method: "DELETE", headers: { Cookie: other.cookie } });
    expect(foreignDelete.status).toBe(404);
    const deleted = await SELF.fetch("http://example.com/api/ai/memories/" + memoryId, { method: "DELETE", headers: { Cookie: owner.cookie } });
    expect(deleted.status).toBe(200);
    expect(await env.DB.prepare("SELECT id FROM ai_user_memories WHERE id = ?").bind(memoryId).first()).toBeNull();
  });

  it("allows users to pause memory use without deleting saved memories", async () => {
    const owner = await createFixture("記憶利用設定");
    const initial = await SELF.fetch("http://example.com/api/ai/memories", {
      headers: { Cookie: owner.cookie },
    });
    expect(initial.status).toBe(200);
    expect((await initial.json() as { enabled: boolean }).enabled).toBe(true);

    const created = await SELF.fetch("http://example.com/api/ai/memories", {
      method: "POST",
      headers: { Cookie: owner.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ content: "残しておく記憶", category: "other" }),
    });
    expect(created.status).toBe(201);

    const paused = await SELF.fetch("http://example.com/api/ai/memories", {
      method: "PUT",
      headers: { Cookie: owner.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    expect(paused.status).toBe(200);
    expect(await paused.json()).toEqual({ enabled: false });

    const listed = await SELF.fetch("http://example.com/api/ai/memories", {
      headers: { Cookie: owner.cookie },
    });
    const body = await listed.json() as { enabled: boolean; memories: Array<{ content: string }> };
    expect(body.enabled).toBe(false);
    expect(body.memories.map(item => item.content)).toContain("残しておく記憶");

    const invalid = await SELF.fetch("http://example.com/api/ai/memories", {
      method: "PUT",
      headers: { Cookie: owner.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: "false" }),
    });
    expect(invalid.status).toBe(400);
  });

  it("deletes all and only the authenticated user's memories", async () => {
    const owner = await createFixture("一括削除所有者");
    const other = await createFixture("一括削除対象外");
    const createMemory = (user: typeof owner, content: string) => SELF.fetch("http://example.com/api/ai/memories", {
      method: "POST",
      headers: { Cookie: user.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ content, category: "other" }),
    });
    const first = await createMemory(owner, "自分の記憶1");
    const second = await createMemory(owner, "自分の記憶2");
    const foreign = await createMemory(other, "他人の記憶");
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(foreign.status).toBe(201);

    const deleted = await SELF.fetch("http://example.com/api/ai/memories", {
      method: "DELETE",
      headers: { Cookie: owner.cookie },
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ success: true });

    const ownerList = await SELF.fetch("http://example.com/api/ai/memories", { headers: { Cookie: owner.cookie } });
    const otherList = await SELF.fetch("http://example.com/api/ai/memories", { headers: { Cookie: other.cookie } });
    expect((await ownerList.json() as { memories: unknown[] }).memories).toHaveLength(0);
    expect((await otherList.json() as { memories: Array<{ content: string }> }).memories.map(item => item.content)).toEqual(["他人の記憶"]);
  });

  it("detaches source references when the source conversation is deleted", async () => {
    const owner = await createFixture("記憶出典");
    const saved = await SELF.fetch("http://example.com/api/ai/memories", {
      method: "POST",
      headers: { Cookie: owner.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ content: "会話から明示保存した情報", category: "project_context", source_conversation_id: owner.conversationId, source_message_id: owner.messageId }),
    });
    const memoryId = (await saved.json() as { memory: { id: string } }).memory.id;
    const deleted = await SELF.fetch("http://example.com/api/ai/conversations/" + owner.conversationId, { method: "DELETE", headers: { Cookie: owner.cookie } });
    expect(deleted.status).toBe(200);
    expect(await env.DB.prepare("SELECT source_conversation_id, source_message_id FROM ai_user_memories WHERE id = ?").bind(memoryId).first()).toEqual({ source_conversation_id: null, source_message_id: null });
  });
});
