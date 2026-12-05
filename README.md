# Shortline

Shortline is a hosted app builder for farms and small businesses that want to track their own work in tables, fields and records instead of paying for a big database product. It is built to be used from a phone as easily as from a desktop.

The API is Fastify on Postgres, the web app is React with Vite, and everything is TypeScript.

## Prerequisites

- Node 24 or newer
- Docker, for the local Postgres 16 database (or your own Postgres 16+, see below)

## Run it

    npm install
    npm run dev

`npm run dev` starts Postgres with Docker Compose and waits until it accepts connections, then runs the API on http://localhost:3000 and the web app on http://localhost:5173. The API runs its database migrations each time it starts. Open http://localhost:5173 and sign up. In development the verification email is printed in the API's console output. The dev scripts set `SHORTLINE_DEV=1`, which turns on a development-only email route and allows cookies without `Secure`; never set it on a real server.

Without Docker, point the dev servers at a Postgres you already have:

    npm run dev:local

Settings come from the environment, or from a `.env` file in the repository root (copy `.env.example`):

| Variable | Default |
| --- | --- |
| `DATABASE_URL` | `postgres://shortline:shortline@localhost:5432/shortline` |
| `PORT` | `3000` |
| `PUBLIC_URL` | `http://localhost:5173` with `SHORTLINE_DEV=1`; required otherwise |
| `SHORTLINE_DEV` | `1` in the dev scripts; unset everywhere else |

`PUBLIC_URL` is where people reach the web app, and emailed links start with it. Without `SHORTLINE_DEV=1` the API refuses to start unless `PUBLIC_URL` is set.

## Test

Start Postgres first, unless you already have one at the default URL:

    npm run db
    npm test

runs the server and web test suites. The server tests need Postgres running. They read `TEST_DATABASE_URL` (default `postgres://shortline:shortline@localhost:5432/shortline`) and create a throwaway database for each test.

    npm run e2e

runs the Playwright smoke test in a desktop browser and in a 360 x 740 phone-sized one. It drops and recreates a database named `shortline_e2e` on the same server as `TEST_DATABASE_URL`, then starts the API on port 3000 and the web app on port 5173, so stop `npm run dev` first. Full-page screenshots are written to `e2e/screenshots/`.

The first time, install the browsers Playwright uses:

    npx playwright install chromium webkit

The phone-sized run happens twice, once in Chromium and once in WebKit (Safari's engine).

To use an installed Google Chrome instead of the bundled Chromium, set `E2E_BROWSER_CHANNEL`:

    E2E_BROWSER_CHANNEL=chrome npm run e2e

## Where things are

- `shared/` types and rules used by both sides
- `server/` the API
- `web/` the web app
- `e2e/` the browser smoke test
- `docs/specs/` the design
- `docs/plans/` the implementation plans
