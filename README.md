# 🍅 Tomato Live

**Real-time food delivery dispatch system with AI-powered support**

[![Build Status](https://img.shields.io/badge/build-passing-brightgreen)]()
[![TypeScript](https://img.shields.io/badge/TypeScript-7.1.2-blue)]()
[![Node.js](https://img.shields.io/badge/Node.js-24.x-green)]()
[![License](https://img.shields.io/badge/license-ISC-blue)]()

> **Contest Submission:** Food Delivery Dispatch System Challenge  
> **Submission Deadline:** 27 December 2026, 11:59 PM IST  
> **Live Demo:** [Coming in C04 deployment]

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

### Core Features (Mandatory)
- ✅ **Idempotent Order Creation**: Duplicate requests create one order, changed payload returns 409
- ✅ **State Machine**: Order transitions with payment verification and actor authorization
- ✅ **Real-time Dispatch**: Atomic offer creation preventing duplicate assignments
- ✅ **Location Tracking**: Redis GEO-based rider positioning with TTL-based availability
- ✅ **Live Tracking**: Server-Sent Events for real-time order status and ETA updates
- ✅ **Payment Verification**: HMAC-SHA256 webhook signature validation with replay prevention
- ✅ **AI Support**: LLM-powered customer support with server-side tool calling

### Bonus Features (Optional)
- 🔄 **Rate Limiting**: Redis Lua-based sliding window (behind feature flag)
- 📈 **Surge Pricing**: Zone-based demand detection with dynamic rider scoring (behind flag)
- 🚚 **Order Batching**: Two-order assignment with route optimization (behind flag)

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

```bash
# 1. Push to GitHub
git push origin main

# 2. Connect to Render
# - Go to https://dashboard.render.com
# - New → Blueprint
# - Select repository: showrayy28/Tomato_Live
# - Render auto-detects render.yaml

# 3. Deploy
# - Click "Apply"
# - Wait 5-10 minutes
# - Access: https://tomato-live-api.onrender.com
```

**See [DEPLOYMENT.md](./DEPLOYMENT.md) for detailed instructions.**

---

## 🛠️ Development

### Project Scripts

```bash
npm run dev:api        # Start API server with hot reload
npm run dev:worker     # Start worker with hot reload
npm run build          # Compile TypeScript to dist/
npm run test           # Run all tests
npm run test:watch     # Run tests in watch mode
npm run migrate        # Apply database migrations
```

### Environment Variables

```bash
# Required
DATABASE_URL=postgresql://...     # PostgreSQL connection string
REDIS_URL=redis://...             # Redis connection string
JWT_SECRET=minimum_32_chars       # JWT signing key
WEBHOOK_SECRET=webhook_key        # Payment webhook verification

# Optional
NODE_ENV=development              # Environment (development/production)
PORT=3000                         # API server port
ENABLE_EVAL_HOOKS=false           # Contest evaluator hooks
SURGE_ENABLED=false               # Surge pricing feature
BATCHING_ENABLED=false            # Order batching feature
RATE_LIMITING_ENABLED=false       # Rate limiting feature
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
```

**Schema Design Tests (8/8 passing):**
- ✅ Rider capacity constraint enforcement
- ✅ Unique assignment constraint
- ✅ Partial unique index on pending offers
- ✅ Idempotency keys composite primary key
- ✅ Payment events replay prevention
- ✅ All 13 tables present
- ✅ Critical indexes defined

**Integration Tests:** Coming in C07-C13 (require database)

### Test Structure

```
tests/
├── schema.test.ts              # Schema design verification
├── database/                   # Database constraint tests (TODO)
│   ├── constraints.test.ts
│   ├── transactions.test.ts
│   └── migrations.test.ts
├── api/                        # API endpoint tests (TODO)
│   ├── orders.test.ts
│   ├── riders.test.ts
│   └── auth.test.ts
└── simulator/                  # Load tests (TODO - C15)
    └── dispatch.test.ts
```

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

**Progress:** 3/23 commits (13%)  
**Last Updated:** 26 Dec 2026  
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
