# Stage 1 carryover

Items deliberately left for later stages.

## Stage 2, before link fields

- Session expiry while the app is open should send the person to sign-in: `AuthProvider` should treat only 401 as signed-out and clear `me` on any 401.
- Move `validateName` and `isUuid` into a shared module, and remove the duplicated UUID check, number pattern, field-row mapping, `notFound` and unique-violation helpers.
- Refetch a record when its page opens.
- Tenant table base-shape migrations.

## Stage 5 (permission rules)

- `GET /api/tables/:tableId` and `GET /api/apps/:appId/tables` return every field definition without consulting hidden fields.
- `RecordStore.create` does not apply the record filter.
- A required read-only field missing on create reports "This field is required".
- `listTables` should take an access context.
- `?` is reserved as the placeholder in `SqlFragment`.

## Before real users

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
