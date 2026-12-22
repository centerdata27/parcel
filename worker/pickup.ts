import { createHmac } from "node:crypto";

export function generatePickupPin() {
  let pin = "";
  while (pin.length < 6) {
    const byte = crypto.getRandomValues(new Uint8Array(1))[0];
    if (byte < 250) pin += String(byte % 10);
  }
  return pin;
}

// The lookup key is separate from the salted PIN verifier. D1 never stores
// the original pickup PIN or the visitor's network address.
export function fingerprint(secret: string, value: string) {
  if (!secret) throw new Error("Pickup configuration is missing.");
  return createHmac("sha256", secret).update(value).digest("hex");
}

// Earlier twelve-digit transfers used an unprefixed key. Keep those keys
// valid until expiry, and mark new ones so invites know the PIN length.
export function pickupKey(secret: string, pin: string) {
  const key = fingerprint(secret, "pin:" + pin);
  return pin.length === 6 ? "6:" + key : key;
}

export async function findPickup(storage: Pick<Cloudflare.Env, "DB" | "PICKUP_SECRET">, request: Request, pin: string) {
  const {DB, PICKUP_SECRET} = storage;
  const address = request.headers.get("cf-connecting-ip");
  const source = fingerprint(PICKUP_SECRET, "visitor:" + (address || "shared"));
  const now = Date.now();
  const resetAt = now + (address ? 15 : 1) * 60_000;
  const maxAttempts = address ? 5 : 15;

  // Reserve a slot atomically, including when multiple requests arrive together.
  const count = await DB.prepare(`
    INSERT INTO pickup_limits(source, attempts, reset_at) VALUES (?, 1, ?)
    ON CONFLICT(source) DO UPDATE SET
      attempts=CASE WHEN reset_at<=? THEN 1 ELSE attempts+1 END,
      reset_at=CASE WHEN reset_at<=? THEN excluded.reset_at ELSE reset_at END
    WHERE reset_at<=? OR attempts<?
    RETURNING reset_at AS resetAt
  `).bind(source, resetAt, now, now, now, maxAttempts).first<{resetAt:number}>();
  if (!count) return {limited: true};

  const key = pickupKey(PICKUP_SECRET, pin);
  const row = await DB.prepare(`SELECT id FROM transfers WHERE pickup_hash=? AND upload_id IS NULL AND expires_at>?`)
    .bind(key, now).first<{id:string}>();
  if (row) {
    await DB.prepare("UPDATE pickup_limits SET attempts=MAX(0,attempts-1) WHERE source=? AND reset_at=?")
      .bind(source, count.resetAt).run();
  }
  return {limited: false, id: row?.id};
}
