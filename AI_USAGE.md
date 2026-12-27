# AI Usage Disclosure

Tomato Live used AI-assisted tooling during architecture, implementation, debugging, and verification. Engineering ownership, security boundaries, and release validation remained human-driven.

## Tools Used

- **Google Antigravity:** Agentic IDE workflow used for modular TypeScript implementation, test authoring, live verification scripting (`scripts/verify-live.ts`), pre-deploy hardening, and documentation drafting.
- **Gemini:** System architecture review, concurrency and failure-mode analysis (lock ordering, transactional outbox recovery, `clock_timestamp()` serialization), cloud deployment topology trade-offs, and live debugging.
- **ChatGPT:** Early design exploration, API contract structuring, and reference research.

## Review & Verification

All generated code, SQL migrations, Lua scripts, and configuration changes were manually reviewed, checked under strict TypeScript (`npm run build` with zero `any` types), validated through automated unit and concurrency tests (`npm test`), and verified end-to-end against live PostgreSQL (Supabase) and Redis (Render) deployments.
