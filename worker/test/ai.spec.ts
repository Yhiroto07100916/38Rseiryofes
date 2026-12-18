import { SELF } from "cloudflare:test"
import { describe, expect, it } from "vitest"

describe("AI assistant API authentication", () => {
  it("requires authentication to start a conversation", async () => {
    const response = await SELF.fetch("http://example.com/api/ai/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: "今の準備状況を教えて",
      }),
    })

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({
      error: "Unauthorized",
    })
  })

  it("requires authentication to list conversations", async () => {
    const response = await SELF.fetch(
      "http://example.com/api/ai/conversations",
    )

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({
      error: "Unauthorized",
    })
  })

  it("requires authentication to read a conversation", async () => {
    const response = await SELF.fetch(
      "http://example.com/api/ai/conversations/not-a-real-id",
    )

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({
      error: "Unauthorized",
    })
  })
})
