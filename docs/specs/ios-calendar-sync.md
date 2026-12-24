# iPhone Calendar Sync

## Overview

38R publishes a per-user iCalendar (ICS) subscription feed. Synchronization is one-way: 38R is the source of truth and Apple Calendar consumes the feed.

## User controls

The signed-in user can independently control:

- Overall feed enabled/disabled state
- Shared 38R calendar events
- Task synchronization scope: all viewable tasks, or only tasks assigned directly to the user or to one of the user's roles
- Submission synchronization scope: all viewable submissions, or only submissions assigned to one of the user's roles
- Whether completed tasks are included

The settings page is available at `/me/calendar-sync`.

## API

- `GET /api/calendar-sync/settings`: read the current user's preferences and whether a feed token exists.
- `PUT /api/calendar-sync/settings`: update preferences.
- `POST /api/calendar-sync/token`: issue or rotate the subscription token. The raw token is returned only once.
- `DELETE /api/calendar-sync/token`: revoke the token and disable the feed.
- `GET /api/calendar-sync/feed/:token.ics`: public bearer-token feed consumed by calendar clients.

The database stores only a SHA-256 hash of the random 256-bit token. The token URL is a bearer credential and must not be shared.

## Feed behavior

- Calendar events are included only when the user has `schedule.view`.
- Tasks are included only when the user has `tasks.view`. The personal scope setting determines whether all viewable tasks or only directly/role-assigned tasks are included.
- Submissions are included only when the user has `submissions.view`. The personal scope setting determines whether all viewable submissions or only role-assigned submissions are included.
- Both scope settings default to assigned-only, preserving the original behavior for existing users.
- Completed/cancelled submissions are excluded.
- Event UIDs are stable, and the response uses an ETag.
- All-day event dates are serialized as Japan-local dates; end dates are converted to the exclusive DTEND date required by iCalendar.
- Timed events are serialized as UTC instants, preserving the same moment when viewed in a local timezone.
- Disabling the feed publishes an empty calendar so clients can clear the subscription on their next fetch.
- Revoking the token makes the feed unavailable. The user may also need to remove the old subscription from Apple Calendar.

## Automatic and manual refresh

Apple Calendar periodically fetches subscribed calendars. The server cannot force Apple's refresh schedule or guarantee immediate updates. Manual refresh is performed from the calendar app's subscribed-calendar controls; the website can only serve the latest feed when the client requests it.

## Local verification

Apply migrations to the isolated local D1 database and run the Worker test suite:

```sh
cd worker
npm test
```

Do not apply the migration to production until the branch has passed local tests and review.
