/**
 * Login codes: made, sent and checked here; the Saleor plugin only passes them on.
 * Codes are kept as a keyed hash, compared in constant time and never written anywhere.
 * Everything is in memory: after a restart, codes already sent stop working and the counters start again.
 */
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { latinDigits } from "./digits.ts";
import type { LoginLimits } from "./settings.ts";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** Beyond this many numbers or addresses, old records are swept. */
const SWEEP_AT = 50_000;

interface Pending {
  hash: Buffer;
  sentAt: number;
  expiresAt: number;
  triesLeft: number;
}

export type RequestResult = { status: "ok"; code: string } | { status: "wait"; seconds: number } | { status: "limited" };
export type CheckResult = { status: "ok" } | { status: "wrong"; triesLeft: number } | { status: "expired" };

/**
 * The key the per-IP limit counts by. One IPv6 client usually holds a whole /64, so it counts as one;
 * IPv4 written as IPv6 (::ffff:1.2.3.4) counts as the IPv4 address.
 */
export function addressKey(ip: string): string {
  const address = ip.trim().toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address);
  if (mapped) return mapped[1]!;
  if (!address.includes(":")) return address;
  const [head = "", tail = ""] = address.split("::");
  const front = head ? head.split(":") : [];
  const back = address.includes("::") && tail ? tail.split(":") : [];
  const groups = address.includes("::") ? [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back] : front;
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

export function createLoginCodes({ secretKey, now = Date.now }: { secretKey: string; now?: () => number }) {
  const pending = new Map<string, Pending>();
  const sendsByNumber = new Map<string, number[]>();
  const requestsByAddress = new Map<string, number[]>();
  let shopSends: number[] = [];
  const hashOf = (mobile: string, code: string) => createHmac("sha256", secretKey).update(`${mobile}:${code}`).digest();

  /** Keeps the times within the window and returns them. */
  const recent = (map: Map<string, number[]>, key: string, window: number) => {
    const times = (map.get(key) ?? []).filter((time) => time > now() - window);
    if (times.length) map.set(key, times);
    else map.delete(key);
    return times;
  };
  const sweep = () => {
    if (pending.size > SWEEP_AT) for (const [key, entry] of pending) if (entry.expiresAt < now()) pending.delete(key);
    if (sendsByNumber.size > SWEEP_AT) for (const key of [...sendsByNumber.keys()]) recent(sendsByNumber, key, DAY);
    if (requestsByAddress.size > SWEEP_AT) for (const key of [...requestsByAddress.keys()]) recent(requestsByAddress, key, HOUR);
  };

  return {
    request(mobile: string, ip: string, limits: LoginLimits): RequestResult {
      sweep();
      const current = pending.get(mobile);
      const waitUntil = current ? current.sentAt + limits.resendSeconds * 1000 : 0;
      if (waitUntil > now()) return { status: "wait", seconds: Math.ceil((waitUntil - now()) / 1000) };
      const address = addressKey(ip);
      const fromAddress = recent(requestsByAddress, address, HOUR);
      fromAddress.push(now());
      requestsByAddress.set(address, fromAddress);
      if (fromAddress.length > limits.perIpHour) return { status: "limited" };
      const daily = recent(sendsByNumber, mobile, DAY);
      if (daily.length >= limits.perDay || daily.filter((time) => time > now() - HOUR).length >= limits.perHour) {
        return { status: "limited" };
      }
      shopSends = shopSends.filter((time) => time > now() - HOUR);
      if (shopSends.length >= limits.perShopHour) return { status: "limited" };
      shopSends.push(now());
      daily.push(now());
      sendsByNumber.set(mobile, daily);
      const code = String(randomInt(0, 100_000)).padStart(5, "0");
      pending.set(mobile, {
        hash: hashOf(mobile, code),
        sentAt: now(),
        expiresAt: now() + limits.codeSeconds * 1000,
        triesLeft: limits.maxTries,
      });
      return { status: "ok", code };
    },

    /** The code could not be sent: the shopper may ask again at once. The counters stay. */
    forget(mobile: string) {
      pending.delete(mobile);
    },

    check(mobile: string, typed: string, _limits: LoginLimits): CheckResult {
      const entry = pending.get(mobile);
      if (!entry || entry.expiresAt <= now()) {
        pending.delete(mobile);
        return { status: "expired" };
      }
      const code = latinDigits(String(typed)).replace(/\s/g, "");
      if (/^\d{5}$/.test(code) && timingSafeEqual(hashOf(mobile, code), entry.hash)) {
        pending.delete(mobile);
        return { status: "ok" };
      }
      entry.triesLeft -= 1;
      if (entry.triesLeft <= 0) {
        pending.delete(mobile);
        return { status: "expired" };
      }
      return { status: "wrong", triesLeft: entry.triesLeft };
    },
  };
}

export type LoginCodes = ReturnType<typeof createLoginCodes>;

/* ---------- requests from the Saleor plugin ---------- */

export const SIGNATURE_HEADER = "x-sms-login-signature";
const MAX_SKEW_SECONDS = 60;
export type LoginRoute = "send" | "check";

const hmac = (secret: string, text: string) => createHmac("sha256", secret).update(text).digest("hex");

/**
 * t=<unix seconds>,v2=<hex HMAC-SHA256(secret, "<t>.<route>.<body>")> — what the plugin sends.
 * The route is in it, so a body signed for /send is refused at /check.
 */
export const signatureHeader = (secret: string, route: LoginRoute, body: string, atMs: number) => {
  const seconds = Math.floor(atMs / 1000);
  return `t=${seconds},v2=${hmac(secret, `${seconds}.${route}.${body}`)}`;
};

/** The request's MAC when the plugin signed it, fresh, for this route; otherwise null. */
export function pluginSignature(secret: string, route: LoginRoute, body: string, header: string | undefined, nowMs: number) {
  if (!secret || !header) return null;
  const match = /^t=(\d{1,12}),v2=([0-9a-f]{64})$/.exec(header.trim());
  if (!match) return null;
  const seconds = Number(match[1]);
  if (Math.abs(nowMs / 1000 - seconds) > MAX_SKEW_SECONDS) return null;
  const expected = Buffer.from(hmac(secret, `${seconds}.${route}.${body}`), "hex");
  return timingSafeEqual(expected, Buffer.from(match[2]!, "hex")) ? match[2]! : null;
}

/**
 * v2=<hex HMAC-SHA256(secret, "answer.<request MAC>.<answer body>")> — what the app sends back. Bound to the
 * request, so an answer cannot be replayed to another request, and checked by the plugin before it trusts "ok".
 */
export const answerSignature = (secret: string, requestMac: string, body: string) =>
  `v2=${hmac(secret, `answer.${requestMac}.${body}`)}`;
