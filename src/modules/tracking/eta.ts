import { LOCATION_MAX_AGE_MS } from '../../redis/keys.js';
import { haversineKm } from '../../utils/haversine.js';

export const ASSUMED_RIDER_SPEED_KMH = 20;

export interface LatLng {
  lat: number;
  lng: number;
}

export interface RiderLocationSnapshot extends LatLng {
  timestamp: number;
}

export interface EtaResult {
  minutes: number;
  is_approximate: true;
}

export interface CalculateEtaInput {
  orderStatus: string;
  restaurant: LatLng;
  delivery: LatLng;
  riderLocation: RiderLocationSnapshot | null;
  nowMs?: number;
}

/**
 * Computes approximate delivery ETA at 20 km/h using Haversine distance.
 * - Pre-pickup (PLACED / ACCEPTED / READY): 2-leg (rider -> restaurant) + (restaurant -> customer).
 * - Post-pickup (PICKED_UP): 1-leg (rider -> customer).
 * - Terminal (DELIVERED / CANCELLED) or missing/stale location (>90s): returns null.
 */
export function calculateEta(input: CalculateEtaInput): EtaResult | null {
  if (input.orderStatus === 'DELIVERED' || input.orderStatus === 'CANCELLED') {
    return null;
  }

  const location = input.riderLocation;
  if (!location) {
    return null;
  }

  const nowMs = input.nowMs ?? Date.now();
  if (nowMs - location.timestamp > LOCATION_MAX_AGE_MS) {
    return null;
  }

  const distanceKm =
    input.orderStatus === 'PICKED_UP'
      ? haversineKm(location.lat, location.lng, input.delivery.lat, input.delivery.lng)
      : haversineKm(location.lat, location.lng, input.restaurant.lat, input.restaurant.lng) +
        haversineKm(
          input.restaurant.lat,
          input.restaurant.lng,
          input.delivery.lat,
          input.delivery.lng
        );

  const minutes = Math.max(1, Math.ceil((distanceKm / ASSUMED_RIDER_SPEED_KMH) * 60));
  return {
    minutes,
    is_approximate: true,
  };
}
