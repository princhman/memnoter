export const LEASE_MS = 90_000;

export interface Claim {
  done: boolean;
  holder: string;
  until: number;
  at: number;
}

export type Step = "claim" | "renew" | "release" | "finish";

export function step(current: Claim | null, action: Step, holder: string, now: number) {
  if (action === "finish") {
    return { next: { done: true, holder, until: 0, at: now } as Claim, result: "done" as const };
  }
  if (current?.done) return { next: current, result: "done" as const };
  if (action === "claim") {
    if (current && current.until > now) return { next: current, result: "busy" as const };
    return { next: { done: false, holder, until: now + LEASE_MS, at: now }, result: "claimed" as const };
  }
  // Only the holder may renew or free its claim.
  if (current?.holder !== holder) return { next: current, result: "busy" as const };
  if (action === "release") return { next: null, result: "claimed" as const };
  return { next: { ...current, until: now + LEASE_MS }, result: "claimed" as const };
}
