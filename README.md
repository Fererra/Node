# Cinema Booking Service

Backend for booking cinema tickets. Admins manage movies, halls and showtimes, users pick a showtime, choose seats and book tickets.

The app is a modular monolith: one application, split into modules that talk to each other only through their public interfaces.

Based on the previous version of this project ([Fererra/coursework](https://github.com/Fererra/coursework), Express + TypeORM + JS). This repo is a redesign with a new stack and structure.

## Features

- Auth: sign up, log in
- Movies: list and manage movies and genres
- Halls and seats: halls with seat layout
- Showtimes: schedule a movie in a hall at a given time
- Bookings: book seats for a showtime, cancel a booking. One seat can't be booked twice

## Scope

What's in this course:

- module structure with checked boundaries between modules
- git hooks: format, lint, type check, unit + smoke tests, build
- CI on every PR (all test levels and a check of the Docker image), required to merge into `main`
- CD: every push to `main` builds and checks a Docker image and deploys it to staging on Render; the image runs its own migrations on start
- domain logic for the features above

Not included for now:

- admin CRUD for movies, halls and showtimes (data comes from a seed)
- real authentication (users are identified by the `X-User-Id` header, a stub)
- tariffs and payments
- email/push notifications
- prod environment (only staging is deployed)

## Stack

- Node.js 26
- TypeScript
- Fastify
- PostgreSQL
- Drizzle ORM

## Docs

- [specs/](./specs): one spec per lab, with acceptance criteria
- [docs/architecture.md](./docs/architecture.md): module graph, rules, ER diagram and migrations
- [standards/](./standards): my engineering standards
- [adr/](./adr): architecture decisions

## Getting started

Requires Node 26 (see `.nvmrc`) and Docker. Older Node versions are not supported.

Node 26 was the latest major release when the project started. There is no requirement to support older versions, so the project targets only this one. Use a version manager to install it:

```bash
# nvm (macOS / Linux) or fnm read .nvmrc
nvm install && nvm use
# nvm-windows doesn't read .nvmrc
nvm install 26 && nvm use 26
```

Then:

```bash
npm ci
cp .env.example .env            # DATABASE_URL, TEST_DATABASE_URL, E2E_DATABASE_URL, STORAGE=postgres
docker compose up -d --wait     # PostgreSQL on localhost:55432
npm run db:migrate && npm run db:seed -- --yes
npm run build && npm start      # with STORAGE=postgres, start also applies pending migrations
curl localhost:3000/movies
```

Without Docker, the app also runs on in-memory data: `STORAGE=memory npm start`.

Never put the staging database URL into `.env`: `npm start` would migrate it from your machine.

### Docker image

```bash
docker build --build-arg GIT_SHA=$(git rev-parse --short=7 HEAD) -t cinema .
```

The image listens on `0.0.0.0` and the port from `PORT`, runs schema migrations before it starts listening, and data and index migrations in the background.

### Tests

One command runs every test level. It starts PostgreSQL in Docker if needed, creates the test and E2E databases, runs the checks with coverage, the integration tests on PostgreSQL, then starts the server and runs the E2E tests:

```bash
make test          # or, without make (e.g. on Windows): npm run test:all
```

Mutation testing (Stryker) runs by hand and takes a few minutes:

```bash
make mutation      # or: npm run mutation
```

The report is written to `reports/mutation/` (`mutation.html`, `mutation.json`); surviving mutants are classified in [`docs/mutation.md`](docs/mutation.md).

Separate steps:

```bash
npm run check       # format, lint, types, module boundaries, unit and in-memory tests with coverage, build
npm run test:func   # integration tests on PostgreSQL, including the migration runners
npm run test:e2e    # E2E tests against a running server
```
