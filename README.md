# 🍅 Tomato Live

**Real-time food delivery dispatch system with AI-powered support**

[![Build Status](https://img.shields.io/badge/build-passing-brightgreen)]()
[![TypeScript](https://img.shields.io/badge/TypeScript-7.1.2-blue)]()
[![Node.js](https://img.shields.io/badge/Node.js-24.x-green)]()
[![License](https://img.shields.io/badge/license-ISC-blue)]()

> **Contest Submission:** Food Delivery Dispatch System Challenge  
> **Submission Deadline:** 27 December 2026, 11:59 PM IST  
> **API Docs:** `/docs` (Swagger UI, public)

---

## 📋 Table of Contents

- [Features](#-features)
- [Architecture](#-architecture)
- [Quick Start](#-quick-start)
- [API Documentation](#-api-documentation)
- [Deployment](#-deployment)
- [Development](#-development)
- [Testing](#-testing)
- [Project Structure](#-project-structure)
- [Tech Stack](#-tech-stack)
- [Contributing](#-contributing)
- [License](#-license)

---

## ✨ Features

### Core Features (Mandatory — M1–M7 Complete ✅)
- ✅ **Auth & RBAC (M1)**: JWT (`HS256`, 2h expiry), 4 roles (`customer`, `restaurant`, `rider`, `admin`), prod admin self-registration guard
- ✅ **Idempotent Orders & State Machine (M2)**: SHA-256 canonical fingerprint, `PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED` (+ `CANCELLED` resource release), single-decrement delivery release
- ✅ **Hot/Cold Location Tracking (M3)**: Redis `GEOADD` (lng-first) + `EX 60` heartbeat + `EX 90` location cache (**zero SQL reads/writes on 5s pings**)
- ✅ **Async Dispatch & Offer Lifecycle (M4)**: 3-phase outbox publisher, BullMQ `dispatch`/`timeout` queues, atomic `orders → offers → riders` locking with `clock_timestamp()`, 5s reconciler
- ✅ **Live SSE Tracking & ETA (M5)**: `GET /api/orders/:id/track` (`text/event-stream`), immediate `snapshot`, 15s `: keepalive`, 2-leg/1-leg Haversine ETA
- ✅ **Signed Payment Webhooks (M6)**: Raw UTF-8 HMAC-SHA256 + `crypto.timingSafeEqual` + 300s replay window + `event_id` dedup + terminal `SUCCEEDED` guard
- ✅ **AI Support & Ops Delays (M7)**: `POST /api/support/ask` with server-bound DB/Redis tool calling (max 3 rounds + timeout + deterministic fallback) and `GET /api/ops/delays` (admin)

### Evaluator Endpoints (Verbatim)
- `POST /api/eval/actors` (gated by `ENABLE_EVAL_HOOKS=true`)
- `GET /api/riders/:id/offers` (`{ offers: [{ offer_id, order_id }] }`)
- `POST /api/payments/webhook` (raw body `X-Signature: t=<unix>,v1=<hex>`)
- `GET /api/orders/:id/track` (`text/event-stream`)
- `POST /api/support/ask` (`{ answer, category, evidence }`)

### Bonus Features
- ✅ **Rate Limiting (B1)**: Atomic Redis Lua sliding-window (`RATE_LIMITING_ENABLED`, exempts `/api/eval/*`, `/health`, `/ready`, `/docs`, `/api/payments/webhook`)
- 🔄 **Surge Pricing**: Zone-based demand detection with dynamic rider scoring (optional C19)
- 🔄 **Order Batching**: Two-order assignment with route optimization (optional C20)

### Technical Highlights
- **Zero Duplicate Assignments**: Partial unique index + row locks
- **Capacity Enforcement**: Database CHECK constraints as last line of defense
- **Outbox Pattern**: Reliable job queue preventing dual-write problems
- **Clock Timestamp**: Accept vs timeout race resolution using `clock_timestamp()`

---

## 🏗️ Architecture

```
┌─────────────┐
│   Client    │
│ (Customer/  │
│ Restaurant/ │
│   Rider)    │
└──────┬──────┘
       │ HTTPS + JWT
       ▼
┌─────────────────────────────────┐
│      Express API Server         │
│  - REST endpoints               │
│  - SSE for tracking             │
│  - OpenAPI documentation        │
└────┬────────────────────┬───────┘
     │                    │
     │ SQL                │ Redis
     ▼                    ▼
┌─────────────┐    ┌──────────────┐
│ PostgreSQL  │    │    Redis     │
│  - Orders   │    │  - GEO data  │
│  - Riders   │    │  - Pub/Sub   │
│  - State    │    │  - BullMQ    │
└─────────────┘    └──────┬───────┘
                          │
                          │ Job Queue
                          ▼
                   ┌──────────────┐
                   │    Worker    │
                   │  - Dispatch  │
                   │  - Timeout   │
                   │  - Reconcile │
                   └──────────────┘
```

**Key Design Patterns:**
- **Outbox Pattern**: Reliable event publishing
- **Idempotency Keys**: Duplicate request handling
- **Partial Unique Indexes**: Conditional uniqueness for race prevention
- **Row-Level Locks**: Serialization for concurrent updates
- **Event Sourcing (Lite)**: Audit trail for all state changes

---

## 🚀 Quick Start

### Prerequisites
- Node.js 20+ and npm 9+
- PostgreSQL 17
- Redis 7
- Docker (optional, for local development)

### Installation

```bash
# Clone repository
git clone https://github.com/showrayy28/Tomato_Live.git
cd Tomato_Live

# Install dependencies
npm install

# Copy environment template
cp .env.example .env

# Edit .env with your database credentials
# DATABASE_URL=postgresql://postgres:postgres@localhost:5432/tomato_live
# REDIS_URL=redis://localhost:6379
# JWT_SECRET=your_secret_at_least_32_characters
# WEBHOOK_SECRET=your_webhook_secret
```

### Start Local Services (Docker)

```bash
# Start PostgreSQL and Redis
docker compose up -d

# Wait for services to be ready
docker compose ps
```

### Run Migrations

```bash
# Apply database schema
npm run migrate

# Expected output:
# ✅ Migration 001_init applied successfully
# ✅ All migrations completed successfully
```

### Start Development Servers

```bash
# Terminal 1: API Server
npm run dev:api
# 🚀 Tomato Live API server listening on port 3000

# Terminal 2: Worker Process
npm run dev:worker
# 🔧 Tomato Live Worker started
# 💓 Worker heartbeat at [timestamp]
```

### Verify Installation

```bash
# Health check
curl http://localhost:3000/health
# {"status":"ok"}

# Readiness check
curl http://localhost:3000/ready
# {"status":"ready","postgres":"connected","redis":"connected"}

# API Documentation
open http://localhost:3000/docs
```

---

## 📚 API Documentation

### Interactive Documentation
Visit `/docs` for Swagger UI with interactive API testing:
- **Local:** http://localhost:3000/docs
- **Production:** https://tomato-live-api.onrender.com/docs

### Quick API Reference

#### Authentication
```bash
# Login
POST /api/auth/login
Content-Type: application/json
{
  "email": "customer@example.com",
  "password": "password123"
}
# Returns: {"token": "...", "user": {...}}
```

#### Orders
```bash
# Create Order (Idempotent)
POST /api/orders
Authorization: Bearer <token>
Idempotency-Key: <unique-key>
{
  "restaurant_id": "uuid",
  "total": 150.00,
  "delivery": {"lat": 12.9716, "lng": 77.5946}
}
# Returns: 201 {"id": "...", "status": "PLACED"}

# Get Order
GET /api/orders/:id
Authorization: Bearer <token>

# Track Order (SSE)
GET /api/orders/:id/track
Authorization: Bearer <token>
# Streams: snapshot, status, location, eta events
```

#### Riders
```bash
# Update Location
POST /api/riders/:id/location
Authorization: Bearer <token>
{
  "lat": 12.9716,
  "lng": 77.5946
}
# Returns: 202 Accepted

# Get Pending Offers
GET /api/riders/:id/offers
Authorization: Bearer <token>
# Returns: {"offers": [{"offer_id": "...", "order_id": "..."}]}

# Accept Offer
POST /api/riders/:id/offers/:offerId/accept
Authorization: Bearer <token>
# Returns: 200 {"assignment_id": "...", "order_id": "..."}
```

---

## 🌐 Deployment

### Render.com (Recommended)

**Option A — Single-Service Free Tier (default `render.yaml`, ₹0/month, survives past 31 Jan):**
```bash
# 1. Push to GitHub
git push origin main

# 2. Render Dashboard → New → Blueprint → select showrayy28/Tomato_Live
#    - tomato-live-api (free web service, RUN_EMBEDDED_WORKER=true,
#      ENABLE_EVAL_HOOKS=true, RATE_LIMITING_ENABLED=true)
#      runs: npm run migrate && npm start
#    - tomato-redis (free Key Value, maxmemoryPolicy: noeviction, Singapore)
#    - DATABASE_URL (sync: false) → paste external Supabase Free Postgres Session Pooler URL
```

**Option B — Split API + Worker (uncomment `tomato-live-worker` in `render.yaml`):**
- Set `RUN_EMBEDDED_WORKER=false` on `tomato-live-api` and uncomment the `tomato-live-worker` service (`npm run start:worker`, copy `JWT_SECRET` & `PAYMENT_WEBHOOK_SECRET` from `tomato-live-api`).

**Production build & start commands:**
```bash
npm install && npm run build
npm run migrate && npm start          # API (set RUN_EMBEDDED_WORKER=true for single process)
npm run start:worker                  # Separate worker process (when RUN_EMBEDDED_WORKER=false)
```

**See [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md) for detailed instructions.**

---

## 🛠️ Development

### Project Scripts

```bash
npm run dev:api        # Start API server with hot reload (tsx watch)
npm run dev:worker     # Start worker with hot reload (tsx watch)
npm run build          # Compile TypeScript to dist/
npm start              # Run compiled API (node dist/api/server.js)
npm run start:worker   # Run compiled worker (node dist/worker/index.js)
npm run migrate        # Apply SQL migrations via tsx (reads src/db/migrations/*.sql)
npm run simulator      # Run dispatch load simulator against live URL
npm run test           # Run full Vitest suite (16 files, 131 tests)
npm run test:watch     # Run tests in watch mode
```

### Environment Variables

```bash
# Required
DATABASE_URL=postgresql://...        # External Supabase/Postgres URL (auto-SSL on prod or sslmode=require)
PG_POOL_MAX=10                       # Pool cap (2..50; default 10 safe for Supabase Nano Session Pooler)
REDIS_URL=redis://...                # Redis/rediss:// TLS URL (Upstash/Render supported)
JWT_SECRET=minimum_32_chars          # JWT HS256 signing key (min 32 chars)
PAYMENT_WEBHOOK_SECRET=webhook_key   # Official webhook HMAC secret (legacy WEBHOOK_SECRET also accepted)

# Runtime & Security Flags (Optional)
NODE_ENV=development                 # development | production | test
PORT=3000                            # API server port
ENABLE_EVAL_HOOKS=false              # true only on contest evaluation deployment
RUN_EMBEDDED_WORKER=false            # true to run BullMQ workers inside API process
ALLOW_ADMIN_SELF_REGISTER=false      # Keep false in production
OPENAI_API_KEY=                      # Optional; blank uses deterministic template fallback
LLM_BASE_URL=https://api.openai.com/v1 # OpenAI/Groq-compatible base URL
LLM_MODEL=gpt-4o-mini                # Model for POST /api/support/ask
LLM_TIMEOUT_MS=30000                 # Abort timeout for LLM calls
SURGE_ENABLED=false                  # Optional bonus flag (C19)
BATCHING_ENABLED=false               # Optional bonus flag (C20)
RATE_LIMITING_ENABLED=false          # Optional bonus flag (C18)
```

### Simulator Evidence Run (Live Deployment)

```bash
npm run simulator -- --base-url https://tomato-live-api.onrender.com --riders 100 --orders 300 --duration 120 > simulator-output.txt
```

### Database Management

```bash
# Connect to local database
psql postgresql://postgres:postgres@localhost:5432/tomato_live

# List tables
\dt

# Check migrations
SELECT * FROM schema_migrations;

# View schema
\d+ orders
```

### Code Quality

```bash
# TypeScript compilation
npm run build

# Tests
npm test

# Linting (TODO: Add ESLint)
# npm run lint
```

---

## 🧪 Testing

### Current Test Coverage

```bash
npm test
# Test Files  16 passed (16)
#      Tests  131 passed (131)
```

Covers schema constraints (`schema.test.ts`), JWT auth & RBAC (`auth.test.ts`), eval actor seeding (`eval.test.ts`), idempotent orders & 10x concurrency (`orders.test.ts`), order state machine & cancel release (`stateMachine.test.ts`), raw-body HMAC webhook & `ALREADY_PAID` rollback (`webhook.test.ts`), Redis-only GPS pings (`location.test.ts`), 3-phase outbox publisher (`outbox.test.ts`), 20x atomic dispatch (`dispatch.test.ts`), audit regressions (`auditFixes.test.ts`), accept-vs-timeout race & reconciler (`offerRace.test.ts`), double-delivery protection (`delivery.test.ts`), simulator contracts (`simulator.test.ts`), SSE tracking & ETA (`tracking.test.ts`), and grounded AI support & prompt-injection immunity (`support.test.ts`).

**Note:** Local machine lacks Docker/Postgres/Redis (`DEV-001`), so DB/Redis integration tests use faithful serialized rollback-capable mocks; run `npm run migrate` and `npm run simulator` against your live managed DB/Redis after deploy.

---

## 📁 Project Structure

```
tomato-live/
├── src/
│   ├── api/                    # HTTP layer
│   │   ├── app.ts              # Express app setup
│   │   ├── server.ts           # Server entry point
│   │   ├── middleware/         # Request processing
│   │   │   └── logging.ts      # Pino logger + request ID
│   │   └── routes/             # API endpoints
│   │       ├── health.ts       # Health checks
│   │       └── docs.ts         # OpenAPI spec
│   ├── db/                     # Database layer
│   │   ├── pool.ts             # Connection pool
│   │   ├── transaction.ts      # Transaction helper
│   │   └── migrations/         # Schema migrations
│   │       ├── runner.ts       # Migration runner
│   │       └── 001_init.sql    # Initial schema
│   ├── worker/                 # Background jobs
│   │   └── index.ts            # Worker entry point
│   ├── config.ts               # Environment config (Zod)
│   └── errors.ts               # Error handling
├── tests/                      # Test suite
│   └── schema.test.ts
├── docs/                       # Documentation
│   ├── BUILD_LOG.md            # Build execution log
│   ├── DESIGN.md               # Technical design
│   ├── PLAN.md                 # Build plan
│   └── REQUIREMENTS.md         # Specifications
├── docker-compose.yml          # Local dev services
├── render.yaml                 # Deployment config
├── package.json
├── tsconfig.json
└── README.md
```

---

## 🔧 Tech Stack

### Backend
- **Runtime:** Node.js 24.x
- **Language:** TypeScript 7.x
- **Framework:** Express 5.x
- **Database:** PostgreSQL 17
- **Cache/Queue:** Redis 7 + BullMQ
- **Validation:** Zod 4.x
- **Auth:** JWT (jsonwebtoken)
- **Logging:** Pino

### Infrastructure
- **Hosting:** Render.com
- **Database:** Managed PostgreSQL
- **Cache:** Managed Redis
- **CI/CD:** GitHub Actions (TODO)

### Development
- **Testing:** Vitest 5.x
- **API Testing:** Supertest
- **Build:** TypeScript Compiler
- **Hot Reload:** tsx
- **Containerization:** Docker + Docker Compose

---

## 📊 Build Status

**Progress:** 18/23 commits (78.3%) — **All Mandatory Features (M1–M7) + B1 Rate Limiting Complete ✅**  
**Tests:** 16/16 test files passing (131/131 tests)  
**Last Updated:** 27 Dec 2026  
**See:** [docs/BUILD_LOG.md](./docs/BUILD_LOG.md)

---

## 🤝 Contributing

This is a contest submission project. After the contest, contributions will be welcome!

---

## 📄 License

ISC License - See LICENSE file for details

---

## 🙏 Acknowledgments

- Contest organizers for the challenge
- Express.js and Node.js communities
- PostgreSQL and Redis teams
- All open-source contributors

---

## 📞 Contact

**GitHub:** [@showrayy28](https://github.com/showrayy28)  
**Repository:** [Tomato_Live](https://github.com/showrayy28/Tomato_Live)

---

**Built with ❤️ for the Food Delivery Dispatch Challenge**
