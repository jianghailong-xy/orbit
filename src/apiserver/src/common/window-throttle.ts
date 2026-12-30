import { HttpException, HttpStatus } from '@nestjs/common';

/** Refuse 429 once `key` was seen `max` times within `windowMs`. In this process's memory only, in the caller's `buckets`. */
export function windowThrottle(buckets: Map<string, number[]>, key: string, windowMs: number, max: number, message: string): void {
  const now = Date.now();
  const cutoff = now - windowMs;
  const recent = (buckets.get(key) ?? []).filter((t) => t > cutoff);
  if (recent.length >= max) {
    buckets.set(key, recent);
    throw new HttpException(message, HttpStatus.TOO_MANY_REQUESTS);
  }
  recent.push(now);
  buckets.set(key, recent);
  // Keep in-memory maps bounded.
  if (buckets.size > 5000) {
    for (const [k, times] of buckets) {
      if (times.every((t) => t <= cutoff)) buckets.delete(k);
    }
  }
}
