export const RIDERS_GEO_KEY = 'city:1:riders:geo';
export const HEARTBEAT_TTL_SECONDS = 60;
export const LOCATION_TTL_SECONDS = 90;
export const LOCATION_MAX_AGE_MS = LOCATION_TTL_SECONDS * 1000;
export const OFFERED_MARKER_TTL_SECONDS = 86_400; // 24 hours

export function riderHeartbeatKey(riderId: string): string {
  return `rider:${riderId}:heartbeat`;
}

export function riderLocationKey(riderId: string): string {
  return `rider:${riderId}:location`;
}

export function riderActiveOrdersKey(riderId: string): string {
  return `rider:${riderId}:active_orders`;
}

export function orderEventsChannel(orderId: string): string {
  return `order:${orderId}:events`;
}

export function offeredRiderKey(orderId: string, riderId: string): string {
  return `dispatch:offered:${orderId}:${riderId}`;
}

export function rateLimitKey(scope: string, identity: string): string {
  return `ratelimit:${scope}:${identity}`;
}
