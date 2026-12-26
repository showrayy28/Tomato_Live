-- Tomato Live Initial Schema
-- Migration: 001_init
-- Description: Create all core tables with constraints

-- ============================================
-- USERS AND ACTORS
-- ============================================

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('customer', 'restaurant', 'rider', 'admin')),
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_users_email ON users(email);
CREATE INDEX idx_users_role ON users(role);

-- ============================================
-- RIDERS
-- ============================================

CREATE TABLE IF NOT EXISTS riders (
  id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  capacity INT NOT NULL CHECK (capacity >= 1),
  active_orders INT NOT NULL DEFAULT 0,
  reserved_offers INT NOT NULL DEFAULT 0,
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  
  -- CRITICAL: Capacity constraint (last line of defense)
  CONSTRAINT capacity_check CHECK (active_orders + reserved_offers <= capacity)
);

CREATE INDEX idx_riders_enabled ON riders(is_enabled) WHERE is_enabled = true;

-- ============================================
-- RESTAURANTS
-- ============================================

CREATE TABLE IF NOT EXISTS restaurants (
  id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  lat DECIMAL(10, 8) NOT NULL CHECK (lat >= -90 AND lat <= 90),
  lng DECIMAL(11, 8) NOT NULL CHECK (lng >= -180 AND lng <= 180),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_restaurants_location ON restaurants(lat, lng);

-- ============================================
-- ORDERS
-- ============================================

CREATE TABLE IF NOT EXISTS orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES users(id),
  restaurant_id UUID NOT NULL REFERENCES restaurants(id),
  status TEXT NOT NULL CHECK (status IN ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED')),
  payment_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (payment_status IN ('PENDING', 'SUCCEEDED', 'FAILED')),
  total_amount_paise INT NOT NULL CHECK (total_amount_paise > 0),
  items JSONB,
  delivery_lat DECIMAL(10, 8) NOT NULL CHECK (delivery_lat >= -90 AND delivery_lat <= 90),
  delivery_lng DECIMAL(11, 8) NOT NULL CHECK (delivery_lng >= -180 AND delivery_lng <= 180),
  assigned_rider_id UUID REFERENCES riders(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_orders_customer ON orders(customer_id);
CREATE INDEX idx_orders_restaurant ON orders(restaurant_id);
CREATE INDEX idx_orders_assigned_rider ON orders(assigned_rider_id);
CREATE INDEX idx_orders_status ON orders(status);
CREATE INDEX idx_orders_unassigned_ready ON orders(status, assigned_rider_id) 
  WHERE status = 'READY' AND assigned_rider_id IS NULL;

-- ============================================
-- PAYMENTS
-- ============================================

CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount_paise INT NOT NULL CHECK (amount_paise > 0),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_payments_order ON payments(order_id);
CREATE INDEX idx_payments_status ON payments(status);

-- ============================================
-- OFFERS
-- ============================================

CREATE TABLE IF NOT EXISTS offers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  rider_id UUID NOT NULL REFERENCES riders(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'DECLINED', 'EXPIRED')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- CRITICAL: Only one PENDING offer per order (prevents duplicate dispatch)
CREATE UNIQUE INDEX offers_pending_unique ON offers(order_id) WHERE status = 'PENDING';

CREATE INDEX idx_offers_rider_pending ON offers(rider_id, expires_at) 
  WHERE status = 'PENDING';
CREATE INDEX idx_offers_order ON offers(order_id);

-- ============================================
-- ASSIGNMENTS
-- ============================================

CREATE TABLE IF NOT EXISTS assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID UNIQUE NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  rider_id UUID NOT NULL REFERENCES riders(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'COMPLETED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- CRITICAL: One assignment per order (prevents duplicate assignments)
-- The UNIQUE constraint on order_id enforces this

CREATE INDEX idx_assignments_rider ON assignments(rider_id);
CREATE INDEX idx_assignments_status ON assignments(status);

-- ============================================
-- IDEMPOTENCY KEYS
-- ============================================

CREATE TABLE IF NOT EXISTS idempotency_keys (
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  request_sha256 TEXT NOT NULL,
  response_status INT,
  response_body JSONB,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  
  PRIMARY KEY (scope, key)
);

CREATE INDEX idx_idempotency_expires ON idempotency_keys(expires_at);

-- ============================================
-- ORDER EVENTS (Audit Trail)
-- ============================================

CREATE TABLE IF NOT EXISTS order_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  actor_id UUID REFERENCES users(id),
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_order_events_order_time ON order_events(order_id, created_at DESC);

-- ============================================
-- PAYMENT EVENTS (Webhook Idempotency)
-- ============================================

CREATE TABLE IF NOT EXISTS payment_events (
  event_id TEXT PRIMARY KEY,
  payment_id UUID REFERENCES payments(id),
  raw_payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================
-- DISPATCH OUTBOX (Reliable Job Queue)
-- ============================================

CREATE TABLE IF NOT EXISTS dispatch_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_outbox_unpublished ON dispatch_outbox(created_at) 
  WHERE published_at IS NULL;

-- ============================================
-- ROUTE STOPS (For Batching - Bonus Feature)
-- ============================================

CREATE TABLE IF NOT EXISTS route_stops (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL,
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('PICKUP', 'DROP')),
  seq INT NOT NULL,
  completed BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  
  UNIQUE(batch_id, order_id, kind)
);

CREATE INDEX idx_route_stops_batch ON route_stops(batch_id, seq);

-- ============================================
-- SCHEMA MIGRATIONS TRACKING
-- ============================================

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Record this migration
INSERT INTO schema_migrations (version) VALUES ('001_init')
  ON CONFLICT (version) DO NOTHING;
