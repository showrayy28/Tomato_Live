-- Atomic sliding-window rate limiter using Redis server TIME.
-- KEYS[1] = ratelimit:{scope}:{identity}
-- ARGV[1] = window size in milliseconds
-- ARGV[2] = maximum requests allowed in window
-- ARGV[3] = unique request member ID (e.g., UUID request_id)
-- Returns: { allowed (1 or 0), retry_after_seconds }

local time_parts = redis.call('TIME')
local now_ms = tonumber(time_parts[1]) * 1000 + math.floor(tonumber(time_parts[2]) / 1000)
local window_ms = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local member = ARGV[3]

redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, now_ms - window_ms)
local count = redis.call('ZCARD', KEYS[1])

if count >= limit then
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  local retry_after_sec = 1
  if oldest[2] then
    local expires_at_ms = tonumber(oldest[2]) + window_ms
    local remaining_ms = expires_at_ms - now_ms
    retry_after_sec = math.max(1, math.ceil(remaining_ms / 1000))
  end
  return {0, retry_after_sec}
end

redis.call('ZADD', KEYS[1], now_ms, member)
redis.call('PEXPIRE', KEYS[1], window_ms)
return {1, 0}
