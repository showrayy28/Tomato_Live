import { z } from 'zod';
import { logger } from '../../api/middleware/logging.js';
import { config } from '../../config.js';
import { TokenPayload } from '../../utils/jwt.js';
import { RiderLocationPoint } from '../riders/location.js';
import {
  DelayCategory,
  OrderStatusToolResult,
  OrderTimelineEvent,
  assertOrderSupportAccess,
  classifyDelay,
  getLatestRiderLocation,
  getOrderStatus,
  getOrderTimeline,
} from './tools.js';

export const MAX_TOOL_ROUNDS = 3;

export const SupportAskSchema = z.object({
  order_id: z.string().uuid('order_id must be a valid UUID'),
  question: z
    .string()
    .trim()
    .min(1, 'question is required')
    .max(1000, 'question must not exceed 1000 characters'),
});

export interface SupportAskResponse {
  answer: string;
  category: DelayCategory;
  evidence: string[];
}

interface LlmToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: LlmToolCall[];
  tool_call_id?: string;
}

interface LlmChatCompletionResponse {
  choices?: Array<{
    message?: {
      role?: string;
      content?: string | null;
      tool_calls?: LlmToolCall[];
    };
  }>;
}

export interface SupportDeps {
  fetchImpl?: typeof fetch;
  nowImpl?: () => number;
}

const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'get_order_status',
      description: 'Fetch current status, payment status, and assigned rider for the bound order.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_order_timeline',
      description: 'Fetch chronological audit events for the bound order.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_latest_rider_location',
      description: 'Fetch latest rider GPS location from Redis if fresh (<= 90s old).',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'classify_delay',
      description: 'Deterministically classify why the bound order may be delayed.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
] as const;

const DELAY_EXPLANATIONS: Readonly<Record<DelayCategory, string>> = {
  PAYMENT_PENDING: 'Payment has not been confirmed yet.',
  RIDER_NOT_ASSIGNED: 'Your order is ready and waiting for a nearby rider assignment.',
  RESTAURANT_PREPARATION_DELAY: 'The restaurant is taking longer than usual to prepare your order.',
  RIDER_LOCATION_STALE: 'A rider is assigned, but we have not received a recent GPS update.',
  TRAVEL_ETA_EXCEEDED: 'Your order has been picked up and delivery is taking longer than expected.',
  UNKNOWN: 'Your order is progressing without a detected delay condition.',
};

function buildEvidenceList(
  status: OrderStatusToolResult | null,
  category: DelayCategory,
  timeline: OrderTimelineEvent[],
  location: RiderLocationPoint | null,
  nowMs: number
): string[] {
  const evidence: string[] = [];
  if (status) {
    evidence.push(`status=${status.status}`);
    evidence.push(`payment_status=${status.payment_status}`);
    if (status.assigned_rider_id) {
      evidence.push(`assigned_rider_id=${status.assigned_rider_id}`);
    }
  }
  evidence.push(`category=${category}`);
  evidence.push(`timeline_events=${timeline.length}`);
  if (location) {
    const ageSeconds = Math.max(0, Math.round((nowMs - location.timestamp) / 1000));
    evidence.push(`last_ping=${ageSeconds}s ago`);
  } else {
    evidence.push('last_ping=unavailable');
  }
  return evidence;
}

function buildTemplateResponse(
  status: OrderStatusToolResult | null,
  category: DelayCategory,
  timeline: OrderTimelineEvent[],
  location: RiderLocationPoint | null,
  nowMs: number
): SupportAskResponse {
  const statusLabel = status ? status.status : 'UNKNOWN';
  const explanation = DELAY_EXPLANATIONS[category];
  const locationText = location
    ? `Last rider location update was ${Math.max(0, Math.round((nowMs - location.timestamp) / 1000))} seconds ago.`
    : 'Rider location is currently unavailable.';

  return {
    answer: `Your order status is ${statusLabel}. ${explanation} ${locationText}`,
    category,
    evidence: buildEvidenceList(status, category, timeline, location, nowMs),
  };
}

/**
 * Executes a whitelisted support tool strictly against the SERVER-BOUND orderId.
 * Any order_id supplied by the LLM inside tool arguments is completely ignored.
 */
async function executeBoundTool(
  toolName: string,
  boundOrderId: string,
  nowMs: number
): Promise<unknown> {
  switch (toolName) {
    case 'get_order_status':
      return getOrderStatus(boundOrderId);
    case 'get_order_timeline':
      return getOrderTimeline(boundOrderId);
    case 'get_latest_rider_location':
      return getLatestRiderLocation(boundOrderId, nowMs);
    case 'classify_delay':
      return { category: await classifyDelay(boundOrderId, nowMs) };
    default:
      return { error: `Unknown tool: ${toolName}` };
  }
}

/**
 * Answers customer support questions grounded strictly in real Postgres/Redis facts.
 * - Verifies caller ownership before any LLM interaction (404 ORDER_NOT_FOUND).
 * - Server-binds order_id into every tool call (immune to cross-order prompt injection).
 * - Caps tool-calling loop at 3 rounds with AbortSignal timeout.
 * - Falls back deterministically to template response when API key missing or LLM fails.
 */
export async function answerSupportQuestion(
  rawBody: unknown,
  actor: TokenPayload,
  deps: SupportDeps = {}
): Promise<SupportAskResponse> {
  const input = SupportAskSchema.parse(rawBody);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const nowMs = (deps.nowImpl ?? Date.now)();

  await assertOrderSupportAccess(input.order_id, actor);

  // Gather authoritative ground-truth facts once for deterministic fallback + response metadata
  const [status, timeline, location, category] = await Promise.all([
    getOrderStatus(input.order_id),
    getOrderTimeline(input.order_id),
    getLatestRiderLocation(input.order_id, nowMs),
    classifyDelay(input.order_id, nowMs),
  ]);

  const apiKey = config.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    return buildTemplateResponse(status, category, timeline, location, nowMs);
  }

  const messages: LlmMessage[] = [
    {
      role: 'system',
      content:
        'You are Tomato Live support. Answer briefly and accurately using ONLY facts returned by the provided tools. Never invent times, locations, or order IDs.',
    },
    {
      role: 'user',
      content: input.question,
    },
  ];

  const completionsUrl = `${config.LLM_BASE_URL.replace(/\/+$/, '')}/chat/completions`;

  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      const response = await fetchImpl(completionsUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: config.LLM_MODEL,
          messages,
          tools: TOOL_DEFINITIONS,
          tool_choice: 'auto',
        }),
        signal: AbortSignal.timeout(config.LLM_TIMEOUT_MS),
      });

      if (!response.ok) {
        logger.warn({ status: response.status }, 'LLM support call returned non-OK status');
        return buildTemplateResponse(status, category, timeline, location, nowMs);
      }

      const completion = (await response.json()) as LlmChatCompletionResponse;
      const assistantMessage = completion.choices?.[0]?.message;
      if (!assistantMessage) {
        return buildTemplateResponse(status, category, timeline, location, nowMs);
      }

      const toolCalls = assistantMessage.tool_calls ?? [];
      if (toolCalls.length === 0) {
        const answerText = assistantMessage.content?.trim();
        if (!answerText) {
          return buildTemplateResponse(status, category, timeline, location, nowMs);
        }

        return {
          answer: answerText,
          category,
          evidence: buildEvidenceList(status, category, timeline, location, nowMs),
        };
      }

      messages.push({
        role: 'assistant',
        content: assistantMessage.content ?? null,
        tool_calls: toolCalls,
      });

      for (const toolCall of toolCalls) {
        // Security invariant: IGNORE toolCall.function.arguments — always bind input.order_id
        const toolResult = await executeBoundTool(
          toolCall.function.name,
          input.order_id,
          nowMs
        );
        messages.push({
          role: 'tool',
          tool_call_id: toolCall.id,
          content: JSON.stringify(toolResult),
        });
      }
    }

    // Max 3 tool rounds exhausted without final text answer -> deterministic fallback
    return buildTemplateResponse(status, category, timeline, location, nowMs);
  } catch (err: unknown) {
    logger.warn({ err, order_id: input.order_id }, 'LLM support call failed; using fallback');
    return buildTemplateResponse(status, category, timeline, location, nowMs);
  }
}
