# AI Usage Disclosure

> [README](../README.md) · [Architecture](../ARCHITECTURE.md)

Tomato Live used AI-assisted tooling during architecture, implementation, debugging, and verification. Engineering ownership, security boundaries, and release validation remained human-driven.

## Tools Used

| Tool | Used for |
| --- | --- |
| **Google Antigravity** | Agentic IDE workflow: modular TypeScript implementation, test authoring, live verification scripting (`scripts/verify-live.ts`), pre-deploy hardening, documentation drafting |
| **Gemini** | System architecture review, concurrency and failure-mode analysis (lock ordering, transactional outbox recovery, `clock_timestamp()` serialization), deployment topology trade-offs, live debugging |
| **Claude** | Requirements analysis, build planning, documentation editing and diagrams |
| **ChatGPT** | Early design exploration, API contract structuring, reference research |

## Review & Verification

All generated code, SQL migrations, Lua scripts, and configuration changes were manually reviewed.

| Check | How |
| --- | --- |
| Type safety | `npm run build` under strict TypeScript, with no `any` types |
| Behaviour | `npm test`: automated unit and concurrency tests |
| Deployment | End-to-end verification against live PostgreSQL (Supabase) and Redis (Render) |

## AI Inside the Product

`POST /api/support/ask` can call a language model when a key is configured. The server checks order ownership first and binds every tool to that order. Without a key, or if the model fails, a deterministic template answers from database and Redis facts.
