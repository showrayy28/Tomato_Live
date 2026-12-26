import swaggerUi from 'swagger-ui-express';

// OpenAPI 3.0 specification
export const openApiSpec = {
  openapi: '3.0.0',
  info: {
    title: 'Tomato Live API',
    version: '1.0.0',
    description: 'Food delivery dispatch system with real-time tracking and AI support',
    contact: {
      name: 'API Support',
      url: 'https://github.com/showrayy28/Tomato_Live'
    }
  },
  servers: [
    {
      url: 'http://localhost:3000',
      description: 'Local development server'
    },
    {
      url: 'https://tomato-live-api.onrender.com',
      description: 'Production server'
    }
  ],
  tags: [
    { name: 'Health', description: 'Health check endpoints' },
    { name: 'Auth', description: 'Authentication endpoints' },
    { name: 'Orders', description: 'Order management' },
    { name: 'Riders', description: 'Rider operations' },
    { name: 'Payments', description: 'Payment webhooks' },
    { name: 'Support', description: 'AI-powered customer support' },
    { name: 'Evaluator', description: 'Contest evaluation endpoints' }
  ],
  paths: {
    '/health': {
      get: {
        tags: ['Health'],
        summary: 'Liveness check',
        description: 'Returns OK if the server is running',
        responses: {
          '200': {
            description: 'Server is alive',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', example: 'ok' }
                  }
                }
              }
            }
          }
        }
      }
    },
    '/ready': {
      get: {
        tags: ['Health'],
        summary: 'Readiness check',
        description: 'Verifies database and Redis connectivity',
        responses: {
          '200': {
            description: 'All dependencies are ready',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', example: 'ready' },
                    postgres: { type: 'string', example: 'connected' },
                    redis: { type: 'string', example: 'connected' }
                  }
                }
              }
            }
          },
          '503': {
            description: 'One or more dependencies unavailable',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', example: 'not_ready' },
                    postgres: { type: 'string', example: 'disconnected' },
                    redis: { type: 'string', example: 'connected' }
                  }
                }
              }
            }
          }
        }
      }
    },
    '/api/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Register a new user',
        description: 'Creates a user with a bcrypt-hashed password and returns a signed JWT token.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/RegisterRequest'
              }
            }
          }
        },
        responses: {
          '201': {
            description: 'User registered successfully',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/AuthResponse'
                }
              }
            }
          },
          '400': {
            description: 'Validation failed',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '409': {
            description: 'Email already exists',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '429': {
            description: 'Rate limit exceeded (when RATE_LIMITING_ENABLED=true)',
            headers: {
              'Retry-After': { schema: { type: 'integer', example: 12 }, description: 'Seconds until retry' }
            },
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          }
        }
      }
    },
    '/api/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Authenticate user and issue JWT',
        description: 'Verifies email and password and returns a JWT token valid for 2 hours.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/LoginRequest'
              }
            }
          }
        },
        responses: {
          '200': {
            description: 'Login succeeded',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/AuthResponse'
                }
              }
            }
          },
          '400': {
            description: 'Validation failed',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '401': {
            description: 'Invalid credentials',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '429': {
            description: 'Rate limit exceeded (when RATE_LIMITING_ENABLED=true)',
            headers: {
              'Retry-After': { schema: { type: 'integer', example: 12 }, description: 'Seconds until retry' }
            },
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          }
        }
      }
    },
    '/api/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'Get authenticated user profile',
        description: 'Returns the currently authenticated user without sensitive fields.',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': {
            description: 'Authenticated user profile',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    user: { $ref: '#/components/schemas/User' }
                  },
                  required: ['user']
                }
              }
            }
          },
          '401': {
            description: 'Missing, invalid, or expired token',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '403': {
            description: 'Insufficient permissions',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '404': {
            description: 'User not found',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          }
        }
      }
    },
    '/api/eval/actors': {
      post: {
        tags: ['Evaluator'],
        summary: 'Seed evaluator test actors (flag-gated)',
        description:
          'Idempotently seeds customers, restaurants, and riders in one SQL transaction and writes rider GEO/heartbeat keys to Redis. Supports both the official count format ({ riders: 100, restaurants: 10, customers: 100, near, rider_capacity: 2 } -> returns JWT tokens & capacity) and the legacy array format. Returns 404 when ENABLE_EVAL_HOOKS is false.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/SeedActorsRequest'
              }
            }
          }
        },
        responses: {
          '201': {
            description: 'Actors seeded or returned idempotently',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/SeedActorsResponse'
                }
              }
            }
          },
          '400': {
            description: 'Validation failed',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '404': {
            description: 'Evaluator hooks disabled',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '409': {
            description: 'Email already registered with a different role',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          }
        }
      }
    },
    '/api/orders': {
      post: {
        tags: ['Orders'],
        summary: 'Create an order idempotently',
        description:
          'Creates a PLACED order, a PENDING payment record, and a PLACED audit event atomically inside one SQL transaction scoped by (customer_id, Idempotency-Key). Repeating with the same key and canonical payload returns the stored 201 response; changing the payload returns 409 IDEMPOTENCY_CONFLICT.',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: 'header',
            name: 'Idempotency-Key',
            required: true,
            schema: { type: 'string', minLength: 1, maxLength: 255 },
            description: 'Client-generated unique key preventing duplicate order creation'
          }
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/CreateOrderRequest'
              }
            }
          }
        },
        responses: {
          '201': {
            description: 'Order created (or replayed from stored idempotency response)',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/OrderSummary'
                }
              }
            }
          },
          '400': {
            description: 'Missing Idempotency-Key or validation failed',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '401': {
            description: 'Missing, invalid, or expired token',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '403': {
            description: 'Only customers may create orders',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '404': {
            description: 'Restaurant not found',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '409': {
            description: 'Idempotency-Key reused with different request payload',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '429': {
            description: 'Rate limit exceeded (when RATE_LIMITING_ENABLED=true)',
            headers: {
              'Retry-After': { schema: { type: 'integer', example: 12 }, description: 'Seconds until retry' }
            },
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          }
        }
      }
    },
    '/api/orders/{id}': {
      get: {
        tags: ['Orders'],
        summary: 'Retrieve an order by ID',
        description:
          'Returns order details to participants (customer, restaurant, assigned rider) or admin. Returns 404 for non-participants to prevent ID enumeration.',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string', format: 'uuid' }
          }
        ],
        responses: {
          '200': {
            description: 'Order details',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/OrderDetail' }
              }
            }
          },
          '400': {
            description: 'Invalid order UUID',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '401': {
            description: 'Missing, invalid, or expired token',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '404': {
            description: 'Order not found or not accessible',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          }
        }
      }
    },
    '/api/orders/{id}/status': {
      post: {
        tags: ['Orders'],
        summary: 'Transition order status',
        description:
          'Transitions an order through the state machine under a SELECT ... FOR UPDATE row lock. ACCEPTED and READY require SUCCEEDED payment; READY atomically writes a dispatch_outbox row; DELIVERED marks the ACTIVE assignment COMPLETED and decrements rider.active_orders strictly once (orders -> assignments -> riders); CANCELLED releases pending offers and active assignment capacity.',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string', format: 'uuid' }
          }
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/TransitionOrderStatusRequest' }
            }
          }
        },
        responses: {
          '200': {
            description: 'Status updated',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    id: { type: 'string', format: 'uuid' },
                    status: { $ref: '#/components/schemas/OrderStatus' }
                  },
                  required: ['id', 'status']
                }
              }
            }
          },
          '400': {
            description: 'Invalid UUID or request body',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '401': {
            description: 'Missing, invalid, or expired token',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '403': {
            description: 'Authenticated participant is not permitted to make this transition',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '404': {
            description: 'Order not found or not accessible',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '409': {
            description: 'Illegal transition or payment required',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          }
        }
      }
    },
    '/api/orders/{id}/track': {
      get: {
        tags: ['Orders'],
        summary: 'Stream live order tracking updates (SSE)',
        description:
          'Opens a Server-Sent Events (text/event-stream) connection for order participants (customer, restaurant, assigned rider) or admin. Immediately sends a snapshot event, forwards Redis Pub/Sub status/location/eta events, emits ": keepalive" every 15 seconds, and cleans up the dedicated subscriber on disconnect.',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string', format: 'uuid' }
          }
        ],
        responses: {
          '200': {
            description: 'SSE stream (events: snapshot, status, location, eta)',
            content: {
              'text/event-stream': {
                schema: { $ref: '#/components/schemas/TrackingSnapshotEvent' }
              }
            }
          },
          '400': {
            description: 'Invalid order UUID',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          },
          '401': {
            description: 'Missing, invalid, or expired token',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          },
          '404': {
            description: 'Order not found or not accessible',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          }
        }
      }
    },
    '/api/payments/webhook': {
      post: {
        tags: ['Payments'],
        summary: 'Verify and process signed payment webhook',
        description:
          'Verifies HMAC-SHA256 signature over raw UTF-8 bytes formatted as "<t>.<rawBody>" using X-Signature: t=<unix_seconds>,v1=<hex_hmac> with a 5-minute replay window and crypto.timingSafeEqual. Rejections roll back atomically leaving no database trace.',
        parameters: [
          {
            in: 'header',
            name: 'X-Signature',
            required: true,
            schema: { type: 'string', example: 't=1700000000,v1=<64-hex-chars>' },
            description: 'HMAC-SHA256 signature header with Unix timestamp'
          }
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/PaymentWebhookRequest' }
            }
          }
        },
        responses: {
          '200': {
            description: 'Webhook verified and applied',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/PaymentWebhookResponse' }
              }
            }
          },
          '400': {
            description: 'Invalid JSON or validation error',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '401': {
            description: 'Missing, invalid, or stale signature',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '409': {
            description: 'Duplicate webhook event_id',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '422': {
            description: 'Order missing/cancelled, payment missing, or amount mismatch',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          }
        }
      }
    },
    '/api/riders/{id}/location': {
      post: {
        tags: ['Riders'],
        summary: 'Ingest rider GPS ping (Redis hot path)',
        description:
          'Writes rider coordinates atomically to Redis GEO (longitude first), sets a 60s heartbeat TTL key, and caches latest location with a 90s TTL. Performs zero PostgreSQL writes.',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string', format: 'uuid' },
            description: 'Must match the authenticated rider JWT sub claim'
          }
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/LocationPingRequest' }
            }
          }
        },
        responses: {
          '202': {
            description: 'Location ping accepted',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    accepted: { type: 'boolean', example: true },
                    rider_id: { type: 'string', format: 'uuid' },
                    timestamp: { type: 'integer', example: 1700000000000 }
                  },
                  required: ['accepted', 'rider_id', 'timestamp']
                }
              }
            }
          },
          '400': {
            description: 'Invalid rider UUID or coordinates',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '401': {
            description: 'Missing, invalid, or expired token',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '403': {
            description: 'Caller is not the specified rider',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '429': {
            description: 'Rate limit exceeded (when RATE_LIMITING_ENABLED=true)',
            headers: {
              'Retry-After': { schema: { type: 'integer', example: 12 }, description: 'Seconds until retry' }
            },
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          }
        }
      }
    },
    '/api/riders/{id}/offers': {
      get: {
        tags: ['Riders'],
        summary: 'List active pending offers for a rider',
        description:
          'Returns only PENDING offers where expires_at > clock_timestamp() for the authenticated rider.',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string', format: 'uuid' },
            description: 'Must match the authenticated rider JWT sub claim'
          }
        ],
        responses: {
          '200': {
            description: 'Active offers',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/RiderOffersResponse' }
              }
            }
          },
          '400': {
            description: 'Invalid rider UUID',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          },
          '401': {
            description: 'Missing, invalid, or expired token',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          },
          '403': {
            description: 'Caller is not the specified rider',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          }
        }
      }
    },
    '/api/riders/{id}/offers/{offerId}/accept': {
      post: {
        tags: ['Riders'],
        summary: 'Accept a pending offer atomically',
        description:
          'Locks rows in strict order (orders -> offers -> riders), evaluates clock_timestamp() under lock, shifts capacity from reserved_offers to active_orders, and creates an ACTIVE assignment.',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string', format: 'uuid' }
          },
          {
            in: 'path',
            name: 'offerId',
            required: true,
            schema: { type: 'string', format: 'uuid' }
          }
        ],
        responses: {
          '200': {
            description: 'Offer accepted and order assigned',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/AcceptOfferResponse' }
              }
            }
          },
          '400': {
            description: 'Invalid rider or offer UUID',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          },
          '401': {
            description: 'Missing, invalid, or expired token',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          },
          '403': {
            description: 'Caller does not own the rider resource or offer',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          },
          '404': {
            description: 'Offer, order, or rider not found',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          },
          '409': {
            description: 'Offer expired, already closed, order not ready, or already assigned',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          }
        }
      }
    },
    '/api/riders/{id}/offers/{offerId}/decline': {
      post: {
        tags: ['Riders'],
        summary: 'Decline a pending offer',
        description:
          'Marks the offer DECLINED, decrements rider.reserved_offers, and inserts a dispatch_outbox row if the order is still READY and unassigned.',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string', format: 'uuid' }
          },
          {
            in: 'path',
            name: 'offerId',
            required: true,
            schema: { type: 'string', format: 'uuid' }
          }
        ],
        responses: {
          '200': {
            description: 'Offer declined and order re-queued if eligible',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/DeclineOfferResponse' }
              }
            }
          },
          '400': {
            description: 'Invalid rider or offer UUID',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          },
          '401': {
            description: 'Missing, invalid, or expired token',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          },
          '403': {
            description: 'Caller does not own the rider resource or offer',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          },
          '404': {
            description: 'Offer not found',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          },
          '409': {
            description: 'Offer is already closed',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          }
        }
      }
    },
    '/api/support/ask': {
      post: {
        tags: ['Support'],
        summary: 'Ask grounded AI customer support about an order',
        description:
          'Verifies order ownership (404 for non-owners), binds order_id server-side into real DB/Redis tool calls (ignoring any LLM-supplied IDs), caps LLM tool calling at 3 rounds with timeout, and falls back deterministically to a template answer when OPENAI_API_KEY is unset or the LLM fails.',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/SupportAskRequest' }
            }
          }
        },
        responses: {
          '200': {
            description: 'Grounded support response',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/SupportAskResponse' }
              }
            }
          },
          '400': {
            description: 'Invalid order_id or empty question',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          },
          '401': {
            description: 'Missing, invalid, or expired token',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          },
          '403': {
            description: 'Only customers and admins may use support ask',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          },
          '404': {
            description: 'Order not found or not owned by caller',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          },
          '429': {
            description: 'Rate limit exceeded (when RATE_LIMITING_ENABLED=true)',
            headers: {
              'Retry-After': { schema: { type: 'integer', example: 12 }, description: 'Seconds until retry' }
            },
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          }
        }
      }
    },
    '/api/ops/delays': {
      get: {
        tags: ['Support'],
        summary: 'List active orders with deterministic delay classification (admin only)',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': {
            description: 'Active order delay classifications',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/OpsDelaysResponse' }
              }
            }
          },
          '401': {
            description: 'Missing, invalid, or expired token',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          },
          '403': {
            description: 'Admin role required',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } }
          }
        }
      }
    }
  },
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'JWT token obtained from /api/auth/login'
      }
    },
    schemas: {
      UserRole: {
        type: 'string',
        enum: ['customer', 'restaurant', 'rider', 'admin']
      },
      User: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          email: { type: 'string', format: 'email' },
          role: { $ref: '#/components/schemas/UserRole' },
          name: { type: 'string', example: 'Aarav Sharma' },
          created_at: { type: 'string', format: 'date-time' }
        },
        required: ['id', 'email', 'role', 'name', 'created_at']
      },
      RegisterRequest: {
        type: 'object',
        properties: {
          email: { type: 'string', format: 'email', example: 'customer@example.com' },
          password: { type: 'string', minLength: 8, maxLength: 72, example: 'StrongPass123!' },
          name: { type: 'string', example: 'Aarav Sharma' },
          role: { $ref: '#/components/schemas/UserRole', default: 'customer' }
        },
        required: ['email', 'password', 'name']
      },
      LoginRequest: {
        type: 'object',
        properties: {
          email: { type: 'string', format: 'email', example: 'customer@example.com' },
          password: { type: 'string', example: 'StrongPass123!' }
        },
        required: ['email', 'password']
      },
      AuthResponse: {
        type: 'object',
        properties: {
          token: { type: 'string', description: 'Signed HS256 JWT (2h expiry)' },
          user: { $ref: '#/components/schemas/User' }
        },
        required: ['token', 'user']
      },
      SeededActor: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          email: { type: 'string', format: 'email' }
        },
        required: ['id', 'email']
      },
      SeedActorsRequest: {
        type: 'object',
        properties: {
          near: {
            type: 'object',
            properties: {
              lat: { type: 'number', minimum: -90, maximum: 90, example: 12.9716 },
              lng: { type: 'number', minimum: -180, maximum: 180, example: 77.5946 }
            },
            required: ['lat', 'lng']
          },
          customers: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                email: { type: 'string', format: 'email' },
                password: { type: 'string', minLength: 1, maxLength: 72 },
                name: { type: 'string' }
              },
              required: ['email']
            }
          },
          restaurants: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                email: { type: 'string', format: 'email' },
                password: { type: 'string', minLength: 1, maxLength: 72 },
                name: { type: 'string' },
                lat: { type: 'number', minimum: -90, maximum: 90 },
                lng: { type: 'number', minimum: -180, maximum: 180 }
              },
              required: ['email']
            }
          },
          riders: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                email: { type: 'string', format: 'email' },
                password: { type: 'string', minLength: 1, maxLength: 72 },
                name: { type: 'string' },
                lat: { type: 'number', minimum: -90, maximum: 90 },
                lng: { type: 'number', minimum: -180, maximum: 180 },
                capacity: { type: 'integer', minimum: 1, maximum: 10, default: 1 }
              },
              required: ['email']
            }
          }
        }
      },
      SeedActorsResponse: {
        type: 'object',
        properties: {
          customers: {
            type: 'array',
            items: { $ref: '#/components/schemas/SeededActor' }
          },
          restaurants: {
            type: 'array',
            items: { $ref: '#/components/schemas/SeededActor' }
          },
          riders: {
            type: 'array',
            items: { $ref: '#/components/schemas/SeededActor' }
          }
        },
        required: ['customers', 'restaurants', 'riders']
      },
      CreateOrderRequest: {
        type: 'object',
        properties: {
          restaurant_id: {
            type: 'string',
            format: 'uuid',
            description: 'Also accepts alias restaurantId'
          },
          total: {
            type: 'number',
            exclusiveMinimum: 0,
            example: 249.5,
            description: 'Order total in rupees (also accepts alias amount or computed from items)'
          },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', example: 'Margherita Pizza' },
                quantity: { type: 'integer', minimum: 1, example: 2 },
                price: { type: 'number', exclusiveMinimum: 0, example: 124.75 }
              },
              required: ['name', 'quantity', 'price']
            }
          },
          delivery: {
            type: 'object',
            description: 'Optional delivery coordinates (defaults to restaurant location; also accepts latitude/longitude)',
            properties: {
              lat: { type: 'number', minimum: -90, maximum: 90, example: 12.9716 },
              lng: { type: 'number', minimum: -180, maximum: 180, example: 77.5946 }
            },
            required: ['lat', 'lng']
          }
        }
      },
      OrderStatus: {
        type: 'string',
        enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED']
      },
      OrderSummary: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          status: {
            $ref: '#/components/schemas/OrderStatus',
            example: 'PLACED'
          },
          total: { type: 'number', example: 249.5, description: 'Order total in rupees' }
        },
        required: ['id', 'status', 'total']
      },
      OrderDetail: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          status: { $ref: '#/components/schemas/OrderStatus' },
          total: { type: 'number', example: 249.5 },
          payment_status: { type: 'string', enum: ['PENDING', 'SUCCEEDED', 'FAILED'] },
          assigned_rider_id: { type: 'string', format: 'uuid', nullable: true },
          restaurant_id: { type: 'string', format: 'uuid' },
          customer_id: { type: 'string', format: 'uuid' },
          delivery: {
            type: 'object',
            properties: {
              lat: { type: 'number' },
              lng: { type: 'number' }
            },
            required: ['lat', 'lng']
          },
          items: { type: 'array', nullable: true, items: { type: 'object' } },
          created_at: { type: 'string', format: 'date-time' },
          updated_at: { type: 'string', format: 'date-time' }
        },
        required: ['id', 'status', 'total', 'payment_status', 'restaurant_id', 'customer_id', 'delivery', 'created_at', 'updated_at']
      },
      TransitionOrderStatusRequest: {
        type: 'object',
        properties: {
          status: { $ref: '#/components/schemas/OrderStatus' },
          reason: { type: 'string', maxLength: 300, example: 'Restaurant ran out of stock' }
        },
        required: ['status']
      },
      PaymentWebhookRequest: {
        type: 'object',
        description:
          'Supports both the official nested format ({ id, type: "payment.succeeded" | "payment.failed", data: { order_id, amount } }) and the flat format ({ event_id, order_id, amount_paise | amount, status }).',
        properties: {
          id: { type: 'string', example: 'evt_123' },
          type: { type: 'string', enum: ['payment.succeeded', 'payment.failed'] },
          data: {
            type: 'object',
            properties: {
              order_id: { type: 'string', format: 'uuid' },
              amount: { type: 'number', exclusiveMinimum: 0, example: 499 },
              amount_paise: { type: 'integer', minimum: 1, example: 49900 }
            }
          },
          event_id: { type: 'string', example: 'evt_01JXYZ123' },
          order_id: { type: 'string', format: 'uuid' },
          amount_paise: { type: 'integer', minimum: 1, example: 24950 },
          amount: { type: 'number', exclusiveMinimum: 0, example: 249.5, description: 'Alternative to amount_paise (in rupees)' },
          status: { type: 'string', enum: ['SUCCEEDED', 'FAILED'], default: 'SUCCEEDED' }
        }
      },
      PaymentWebhookResponse: {
        type: 'object',
        properties: {
          received: { type: 'boolean', example: true },
          event_id: { type: 'string' },
          order_id: { type: 'string', format: 'uuid' },
          payment_status: { type: 'string', enum: ['SUCCEEDED', 'FAILED'] }
        },
        required: ['received', 'event_id', 'order_id', 'payment_status']
      },
      LocationPingRequest: {
        type: 'object',
        description: 'Accepts {lat, lng} or {latitude, longitude} with optional integer timestamp',
        properties: {
          lat: { type: 'number', minimum: -90, maximum: 90, example: 12.9716 },
          lng: { type: 'number', minimum: -180, maximum: 180, example: 77.5946 },
          timestamp: { type: 'integer', example: 1700000000000 }
        },
        required: ['lat', 'lng']
      },
      OfferItem: {
        type: 'object',
        properties: {
          offer_id: { type: 'string', format: 'uuid' },
          order_id: { type: 'string', format: 'uuid' }
        },
        required: ['offer_id', 'order_id']
      },
      RiderOffersResponse: {
        type: 'object',
        properties: {
          offers: {
            type: 'array',
            items: { $ref: '#/components/schemas/OfferItem' }
          }
        },
        required: ['offers']
      },
      AcceptOfferResponse: {
        type: 'object',
        properties: {
          assignment_id: { type: 'string', format: 'uuid' },
          order_id: { type: 'string', format: 'uuid' }
        },
        required: ['assignment_id', 'order_id']
      },
      DeclineOfferResponse: {
        type: 'object',
        properties: {
          declined: { type: 'boolean', example: true },
          offer_id: { type: 'string', format: 'uuid' }
        },
        required: ['declined', 'offer_id']
      },
      TrackingEta: {
        type: 'object',
        properties: {
          minutes: { type: 'integer', minimum: 1, example: 14 },
          is_approximate: { type: 'boolean', example: true }
        },
        required: ['minutes', 'is_approximate']
      },
      TrackingSnapshotEvent: {
        type: 'object',
        properties: {
          order_id: { type: 'string', format: 'uuid' },
          status: { $ref: '#/components/schemas/OrderStatus' },
          payment_status: { type: 'string', enum: ['PENDING', 'SUCCEEDED', 'FAILED'] },
          assigned_rider_id: { type: 'string', format: 'uuid', nullable: true },
          location: {
            type: 'object',
            nullable: true,
            properties: {
              lat: { type: 'number', example: 12.9716 },
              lng: { type: 'number', example: 77.5946 },
              timestamp: { type: 'integer', example: 1700000000000 }
            }
          },
          eta: {
            nullable: true,
            allOf: [{ $ref: '#/components/schemas/TrackingEta' }]
          }
        },
        required: ['order_id', 'status', 'payment_status']
      },
      DelayCategory: {
        type: 'string',
        enum: [
          'PAYMENT_PENDING',
          'RIDER_NOT_ASSIGNED',
          'RESTAURANT_PREPARATION_DELAY',
          'RIDER_LOCATION_STALE',
          'TRAVEL_ETA_EXCEEDED',
          'UNKNOWN'
        ]
      },
      SupportAskRequest: {
        type: 'object',
        properties: {
          order_id: { type: 'string', format: 'uuid' },
          question: { type: 'string', minLength: 1, maxLength: 1000, example: 'Where is my order?' }
        },
        required: ['order_id', 'question']
      },
      SupportAskResponse: {
        type: 'object',
        properties: {
          answer: { type: 'string' },
          category: { $ref: '#/components/schemas/DelayCategory' },
          evidence: { type: 'array', items: { type: 'string' } }
        },
        required: ['answer', 'category', 'evidence']
      },
      OpsDelayItem: {
        type: 'object',
        properties: {
          order_id: { type: 'string', format: 'uuid' },
          status: { $ref: '#/components/schemas/OrderStatus' },
          category: { $ref: '#/components/schemas/DelayCategory' },
          created_at: { type: 'string', format: 'date-time' }
        },
        required: ['order_id', 'status', 'category', 'created_at']
      },
      OpsDelaysResponse: {
        type: 'object',
        properties: {
          delays: {
            type: 'array',
            items: { $ref: '#/components/schemas/OpsDelayItem' }
          }
        },
        required: ['delays']
      },
      Error: {
        type: 'object',
        properties: {
          error: {
            type: 'object',
            properties: {
              code: { type: 'string', example: 'VALIDATION_ERROR' },
              message: { type: 'string', example: 'Request validation failed' },
              request_id: { type: 'string', format: 'uuid' },
              details: { type: 'object' }
            },
            required: ['code', 'message']
          }
        }
      }
    }
  }
};

export const swaggerUiOptions = {
  explorer: true,
  customCss: '.swagger-ui .topbar { display: none }',
  customSiteTitle: 'Tomato Live API Documentation'
};

export { swaggerUi };
