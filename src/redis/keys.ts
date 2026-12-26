export const RIDERS_GEO_KEY = 'city:1:riders:geo';
export const HEARTBEAT_TTL_SECONDS = 60;
export const LOCATION_TTL_SECONDS = 90;
export const OFFERED_MARKER_TTL_SECONDS = 86_400; // 24 hours

export function riderHeartbeatKey(riderId: string): string {
  return `rider:${riderId}:heartbeat`;
}

export function riderLocationKey(riderId: string): string {
  return `rider:${riderId}:location`;
}

export function offeredRiderKey(orderId: string, riderId: string): string {
  return `dispatch:offered:${orderId}:${riderId}`;
}
