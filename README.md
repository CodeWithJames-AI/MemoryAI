# MemoryAI

AI-powered memory and context management system.

## Description

MemoryAI is an intelligent orchestration layer for managing AI agent memory, business context, and task history. It provides a REST API for storing, retrieving, and querying contextual information that helps AI agents make better decisions.

## Tech Stack

- **Runtime**: Node.js 20+
- **Language**: TypeScript 5.4
- **Framework**: Express 4
- **Testing**: Jest + Supertest
- **Linting**: ESLint + TypeScript ESLint
- **CI/CD**: GitHub Actions
- **Error Tracking**: Sentry (optional)

## Quick Start

```bash
# Install dependencies
npm install

# Run in development mode
npm run dev

# Run tests
npm test

# Build for production
npm run build
npm start
```

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/` | App info |
| GET | `/health` | Health check |

## Scripts

| Script | Description |
|--------|-------------|
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run compiled app |
| `npm run dev` | Run with ts-node (development) |
| `npm test` | Run Jest test suite |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | Run TypeScript without emitting |

## Configuration

### Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `PORT` | No | Server port (default: 3000) |
| `SENTRY_DSN` | No | Sentry error tracking DSN |
| `NODE_ENV` | No | Environment: development, production, test |

### Sentry Setup

To enable error tracking:

1. Create a project in Sentry
2. Copy the DSN
3. Set environment variable: `SENTRY_DSN=https://...`

## CI/CD

GitHub Actions runs on every push and PR:

1. Install dependencies
2. Run linter
3. Run type check
4. Run tests
5. Build project

All checks must pass before merging.

## Architecture

```
src/
├── index.ts          # Entry point / server bootstrap
├── app.ts            # Express app configuration
├── config/
│   └── sentry.ts     # Sentry error tracking setup
└── routes/
    └── health.ts     # Health check endpoint

tests/
└── health.test.ts    # API endpoint tests
```

## Project Status

This project is bootstrapped for autonomous agent development. The OpenClaw swarm can:

- Spawn agents to add features
- Run tests and CI checks automatically
- Post AI code reviews on PRs
- Monitor production errors via Sentry
- Update changelog and docs automatically

## License

MIT
