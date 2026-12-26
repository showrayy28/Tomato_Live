import { z } from 'zod';

export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_STATUSES = ['PENDING', 'SUCCEEDED', 'FAILED'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export interface OrderItem {
  name: string;
  quantity: number;
  price: number;
}

export interface Coordinates {
  lat: number;
  lng: number;
}

export interface NormalizedCreateOrderInput {
  restaurant_id: string;
  total: number;
  total_amount_paise: number;
  items?: OrderItem[];
  delivery?: Coordinates;
}

export interface OrderSummaryResponse {
  id: string;
  status: OrderStatus;
  total: number;
}

export interface OrderDetailResponse extends OrderSummaryResponse {
  payment_status: PaymentStatus;
  assigned_rider_id: string | null;
  restaurant_id: string;
  customer_id: string;
  delivery: Coordinates;
  items: OrderItem[] | null;
  created_at: string;
  updated_at: string;
}

export const OrderIdParamSchema = z.string().uuid('Order id must be a valid UUID');

export const TransitionOrderStatusSchema = z.object({
  status: z.enum(ORDER_STATUSES),
  reason: z.string().trim().min(1).max(300).optional(),
});
export type TransitionOrderStatusInput = z.infer<typeof TransitionOrderStatusSchema>;

const OrderItemSchema = z.object({
  name: z.string().trim().min(1, 'Item name is required').max(120),
  quantity: z.number().int('Item quantity must be an integer').positive('Item quantity must be > 0'),
  price: z.number().finite().positive('Item price must be > 0'),
});

const DeliveryLatLngSchema = z.object({
  lat: z.number().finite().min(-90, 'lat must be >= -90').max(90, 'lat must be <= 90'),
  lng: z.number().finite().min(-180, 'lng must be >= -180').max(180, 'lng must be <= 180'),
});

const DeliveryLatitudeLongitudeSchema = z
  .object({
    latitude: z.number().finite().min(-90, 'latitude must be >= -90').max(90, 'latitude must be <= 90'),
    longitude: z.number().finite().min(-180, 'longitude must be >= -180').max(180, 'longitude must be <= 180'),
  })
  .transform(({ latitude, longitude }): Coordinates => ({
    lat: latitude,
    lng: longitude,
  }));

const DeliverySchema = z.union([DeliveryLatLngSchema, DeliveryLatitudeLongitudeSchema]);

const RawCreateOrderSchema = z
  .object({
    restaurant_id: z.string().uuid('restaurant_id must be a valid UUID').optional(),
    restaurantId: z.string().uuid('restaurantId must be a valid UUID').optional(),
    total: z.number().finite().positive('total must be > 0').optional(),
    amount: z.number().finite().positive('amount must be > 0').optional(),
    items: z.array(OrderItemSchema).min(1, 'items cannot be empty when provided').optional(),
    delivery: DeliverySchema.optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.restaurant_id && !data.restaurantId) {
      ctx.addIssue({
        code: 'custom',
        path: ['restaurant_id'],
        message: 'restaurant_id (or restaurantId) is required',
      });
    }

    if (
      data.restaurant_id &&
      data.restaurantId &&
      data.restaurant_id !== data.restaurantId
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['restaurantId'],
        message: 'restaurant_id and restaurantId must match when both are provided',
      });
    }

    if (data.total !== undefined && data.amount !== undefined && data.total !== data.amount) {
      ctx.addIssue({
        code: 'custom',
        path: ['amount'],
        message: 'total and amount must match when both are provided',
      });
    }

    if (data.total === undefined && data.amount === undefined && !data.items) {
      ctx.addIssue({
        code: 'custom',
        path: ['total'],
        message: 'Provide total (or amount) or items with price and quantity',
      });
    }
  });

/**
 * Accepts tolerant brief-compatible payloads (restaurant_id/restaurantId,
 * total/amount/items sum, lat/lng or latitude/longitude) and normalizes them
 * into a canonical representation with integer paise.
 */
export function parseCreateOrderInput(rawBody: unknown): NormalizedCreateOrderInput {
  const parsed = RawCreateOrderSchema.parse(rawBody);
  const restaurantId = parsed.restaurant_id ?? parsed.restaurantId!;

  const computedTotal =
    parsed.total ??
    parsed.amount ??
    parsed.items!.reduce((sum, item) => sum + item.price * item.quantity, 0);

  const totalAmountPaise = Math.round(computedTotal * 100);
  if (!Number.isSafeInteger(totalAmountPaise) || totalAmountPaise <= 0) {
    throw new z.ZodError([
      {
        code: 'custom',
        path: ['total'],
        message: 'Order total must convert to a positive integer number of paise',
      },
    ]);
  }

  return {
    restaurant_id: restaurantId,
    total: Number((totalAmountPaise / 100).toFixed(2)),
    total_amount_paise: totalAmountPaise,
    items: parsed.items,
    delivery: parsed.delivery,
  };
}

export const IdempotencyKeyHeaderSchema = z
  .string()
  .trim()
  .min(1, 'Idempotency-Key header is required')
  .max(255, 'Idempotency-Key header must not exceed 255 characters');
