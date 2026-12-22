import { randomBytes } from "node:crypto";
import { fingerprint } from "./pickup.ts";

const cookieName = "__Host-parcel-sender";

// A random key gives one browser control over its own uploads only. Pickup
// PINs are never used to list or delete files.
export function senderFor(request: Request, secret: string, creating: boolean) {
  const account = request.headers.get("oai-authenticated-user-id");
  if (account) return { owner: account, cookie: null };

  const cookies = request.headers.get("cookie") || "";
  const saved = cookies.split(";").map(c => c.trim()).find(c => c.startsWith(cookieName + "="));
  const fromCookie = saved?.slice(cookieName.length + 1);
  const fallback = request.headers.get("x-parcel-client");
  const valid = (key?: string | null): key is string => !!key && /^[0-9a-f]{64}$/.test(key);
  const key = valid(fromCookie) ? fromCookie : valid(fallback) ? fallback :
    creating ? randomBytes(32).toString("hex") : null;
  if (!key) return {owner: null, cookie: null};

  const owner = "guest:" + fingerprint(secret, "sender:" + key);
  const cookie = cookieName + "=" + key + "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=518400";
  return {owner, cookie};
}

export async function allowUpload(request: Request, env: Pick<Cloudflare.Env, "DB" | "PICKUP_SECRET">) {
  const address = request.headers.get("cf-connecting-ip");
  const source = fingerprint(env.PICKUP_SECRET, "upload:" + (address || "shared"));
  const now = Date.now();
  const result = await env.DB.prepare(`
    INSERT INTO pickup_limits(source,attempts,reset_at) VALUES (?,1,?)
    ON CONFLICT(source) DO UPDATE SET
      attempts=CASE WHEN reset_at<=? THEN 1 ELSE attempts+1 END,
      reset_at=CASE WHEN reset_at<=? THEN excluded.reset_at ELSE reset_at END
    WHERE reset_at<=? OR attempts<?
  `).bind(source, now + 3600000, now, now, now, address ? 30 : 300).run();
  return result.meta.changes > 0;
}
