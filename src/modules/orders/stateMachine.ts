import { AppError } from '../../errors.js';
import { OrderStatus } from './types.js';

/**
 * Single source of truth for legal order status transitions.
 * Terminal states (DELIVERED, CANCELLED) allow no further moves.
 */
export const ALLOWED_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['READY', 'CANCELLED'],
  READY: ['PICKED_UP', 'CANCELLED'],
  PICKED_UP: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};

/**
 * Transitions that require a verified SUCCEEDED payment before advancing.
 */
export const PAYMENT_REQUIRED_STATUSES: readonly OrderStatus[] = ['ACCEPTED', 'READY'];

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function validateTransition(from: OrderStatus, to: OrderStatus): void {
  if (!canTransition(from, to)) {
    throw new AppError(
      409,
      'ILLEGAL_TRANSITION',
      `Cannot transition order from ${from} to ${to}`
    );
  }
}

export function requiresSucceededPayment(status: OrderStatus): boolean {
  return PAYMENT_REQUIRED_STATUSES.includes(status);
}
