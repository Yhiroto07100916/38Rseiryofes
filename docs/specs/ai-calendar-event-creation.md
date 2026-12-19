# AI Calendar Event Creation Operation

## Status

- Parent work: PR #171 (`feature/38r-ai-assistant` -> `develop`)
- Scope: create a calendar event only
- This document is an implementation contract; it does not apply migrations or deploy anything.

## User flow

1. The assistant may return a structured `calendar.event.create` proposal after the user explicitly asks to create or schedule an event and the required details are clear.
2. The chat renders the proposal as a preview. No calendar row is written at this stage.
3. The user selects 「この内容で操作提案を作成」. The API validates and stores a pending operation.
4. The approval UI shows the exact title, start/end, all-day flag, location, description, and category.
5. An eligible operator explicitly approves. Only then is the calendar event inserted.
6. The operation and audit timeline become executed. The calendar's normal creation notification is sent.

## Operation contract

- Type: `calendar.event.create`
- Permission required to propose and execute: `schedule.create`
- Category policy: resolve through the existing `calendar` entry in `ai_approval_settings`; unknown/malformed policy remains important.
- Important operation: a different eligible operator must approve; proposer self-approval is forbidden.
- Ordinary operation: only its proposer may approve, consistent with existing policy.
- Expiry: 15 minutes from proposal creation.
- Source message: when supplied, it must be an assistant message owned by the proposer; one source message may create only one operation.
- No arbitrary SQL, arbitrary API paths, event deletion, event edits, attendance changes, or implicit approval.

## Stored data

Reuse `ai_operations` and `ai_operation_events`; no new migration should be needed if their current generic columns remain unchanged.

- `resource_id`: pre-generated calendar event ID. This makes the intended target stable and supports duplicate-insert protection.
- `payload_json`: normalized event fields: `title`, `description`, `starts_at`, `ends_at`, `is_all_day`, `location`, `category_id`.
- `expected_state_json`: `{ "event_id_must_not_exist": true }`.
- `status`: existing pending/approved/executed/rejected/expired/failed lifecycle.

## Validation

- Title: trimmed, non-empty, bounded length (200 characters).
- Description: nullable, bounded length (2,000 characters).
- Starts at: required valid date string.
- Ends at: nullable valid date string; if present it must not precede start.
- All-day: boolean only; do not coerce arbitrary strings/numbers.
- Location: nullable, bounded length (200 characters).
- Category: nullable; when supplied, it must exist and be active using the same category rules as the calendar API.
- Do not invent a category from free text. If no matching category is clear, leave it unset and show that in the preview.

## Execution and race protection

- Recheck `schedule.create` at approval time.
- Recheck expiry and operation status; atomically claim pending -> approved.
- Before insert, verify the event ID does not already exist.
- Insert only from the validated stored payload, never from a second client-supplied body.
- Guard the insert on the operation still being approved. Finalize approved -> executed exactly once.
- A stale/duplicate/invalid stored payload fails closed and is audited.
- A retry after executed must return the existing executed result without inserting or notifying again.
- Send the same `calendar.created` notification as normal calendar creation, using the existing notification helper and a stable dedupe key based on the event ID.

## Read visibility

- The proposer can see their own operation.
- Another operator can see/approve a pending calendar operation only when the policy marks it important and they have `schedule.create`.
- Event audit history uses the same visibility rule as the operation itself.
- UI must render calendar-specific details and must not call task title/status helpers for calendar operations.

## Required tests

### Proposal validation
- Valid proposal creates pending operation and does not create a calendar event.
- Missing/blank title, invalid start/end, end-before-start, non-boolean all-day, oversized text, inactive/unknown category are rejected.
- Proposer without `schedule.create` is forbidden.
- Source message must belong to the proposer and be an assistant message.
- Duplicate source message does not create a second operation.

### Approval policy
- Ordinary calendar policy permits proposer approval only.
- Important calendar policy rejects proposer approval and permits a different operator with `schedule.create`.
- User without `schedule.create` cannot approve.
- Expired, rejected, already approved, or already executed operations cannot execute again.

### Execution integrity
- Event is absent before approval and present after approval with exact normalized fields.
- Existing event ID / duplicate insert fails closed.
- A concurrent approval can create at most one event and one notification.
- Invalid/tampered stored payload fails closed.
- Audit order is proposed -> approved -> executed (or failed/expired/rejected).
- Notification failure does not roll back a successfully created event and is logged, matching normal calendar behavior.

### UI and AI
- Assistant proposal is shown as a preview, not as a completed action.
- Create-proposal action sends only the structured proposal fields and source message ID.
- Approval dialog shows all persisted fields before confirmation.
- Operation list, status, and audit history render calendar operations without task-only assumptions.
- If the user's request lacks a date/time or title, ask a clarification instead of inventing details.

## Acceptance criteria

- No calendar event is written before explicit approval.
- Permission and approval-policy checks happen both at proposal and execution.
- The existing task-operation behavior and tests remain unchanged.
- No migration, production deployment, or production database change is performed as part of this work.
