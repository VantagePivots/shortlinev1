# Shortline

A hosted app builder: Fastify and Postgres API, React web app, TypeScript throughout.

## Development

    docker compose up -d db
    npm install
    npm test -w server

The server reads `DATABASE_URL`, `PORT` (default 3000) and `PUBLIC_URL` (default `http://localhost:5173`).
Tests read `TEST_DATABASE_URL` (default `postgres://shortline:shortline@localhost:5432/shortline`) and create a throwaway database per test.
