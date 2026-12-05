# Stage 1 carryover

Items deliberately left for later stages.

## Stage 5 (permission rules)

- `GET /api/tables/:tableId` and `GET /api/apps/:appId/tables` return every field definition without consulting hidden fields.
- `RecordStore.create` does not apply the record filter.
- A required read-only field missing on create reports "This field is required".
- `listTables` should take an access context.
- `?` is reserved as the placeholder in `SqlFragment`.
- Writing a link to a target record outside the target's record filter is accepted.
- The "linked from <n> records" count includes child records outside the caller's record filter.
- Dependents messages name tables and fields whatever the caller's hidden fields.
- `GET /api/apps/:appId/tables` shows link settings and tables the caller may not view, and the linked-records sections are built from it.
- A hidden first plain field turns labels into `Record <id>` instead of moving to the next field.

## Before real users

- Tenant table base-shape migrations.
- A mail provider implementing `Mailer` (links currently go to the server log).
- Resend verification email.
- Resend and revoke invitations.
- Password reset and change.
- Purge old `login_failures` rows.
- Throttle sign-up and invitations.
- Graceful shutdown.
- An advisory lock around migrations.
- CI running the tests and type checks.

## Known limits

- Dropped fields still count toward Postgres's 1,600-column limit per table.
- Numbers beyond about 15 significant digits display rounded.
- Deleting a record does not check its version.
- A record write racing an app deletion can fail with a deadlock and answer 500.
