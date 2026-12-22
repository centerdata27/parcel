import { Buffer } from "node:buffer";
import { timingSafeEqual } from "node:crypto";
import { lifetime, maxFileSize, partLength, partSize } from "../lib/transfer-limits.ts";
import { findPickup, generatePickupPin, pickupKey } from "./pickup.ts";
import { allowUpload, senderFor } from "./sender.ts";
import type { transfers } from "../db/schema";

type Transfer = typeof transfers.$inferSelect;
type Storage = Pick<Cloudflare.Env, "DB" | "BUCKET" | "PICKUP_SECRET">;
type CleanupRow = Pick<Transfer, "id" | "uploadId">;
const minute = 60_000;
const fields = "id, name, size, expires_at AS expiresAt";
const pinDigits = "CASE WHEN pickup_hash IS NULL OR pickup_hash LIKE '6:%' THEN 6 ELSE 12 END AS digits";
const gone = "This invite has expired or the sender deleted the file.";
const privacy = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

function json(data: unknown, status = 200) {
  return Response.json(data, {status, headers: privacy});
}

function problem(error: string, status = 400) {
  return json({error}, status);
}

function validPin(pin: unknown): pin is string {
  return typeof pin === "string" && /^(?:[0-9]{6}|[0-9]{12})$/.test(pin);
}

// Each transfer has its own random salt. Never save or log the actual PIN.
async function hashPin(pin: string, id: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({
    name: "PBKDF2", hash: "SHA-256", salt: encoder.encode(id), iterations: 100_000,
  }, key, 256);
  return Buffer.from(bits).toString("hex");
}

// A client may claim a smaller size than it actually sent. Bound reads even if
// the gateway did not forward Content-Length.
async function readBytes(request: Request, limit: number) {
  const reader = request.body?.getReader();
  if (!reader || Number(request.headers.get("content-length")) > limit) return null;
  const bytes = new Uint8Array(limit);
  let offset = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) return bytes.subarray(0, offset);
    if (offset + value.length > limit) {
      await reader.cancel();
      return null;
    }
    bytes.set(value, offset);
    offset += value.length;
  }
}

async function start(storage: Storage, owner: string, data: Record<string, unknown>) {
  const { DB, BUCKET } = storage;
  const {size} = data;
  const pickup = data.mode === "pickup";
  const initialPin = pickup ? generatePickupPin() : data.pin;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1 || size > maxFileSize) {
    return problem("Choose a non-empty file up to 5 GB.", 413);
  }
  if (typeof initialPin !== "string" || !/^[0-9]{6}$/.test(initialPin)) return problem("Enter a six-digit PIN.");
  const name = typeof data.name === "string"
    ? data.name.replace(/[\u0000-\u001F\u007F/\\\u202a-\u202e\u2066-\u2069]/g, "_").trim()
    : "";
  if (!name || name === "." || name === ".." || name.length > 255) return problem("Rename the file and try again.");
  const id = crypto.randomUUID();
  const upload = await BUCKET.createMultipartUpload(id);
  try {
    // Reserve the PIN in the same write as the upload. A concurrent sender
    // who drew the same PIN gets a fresh one, never the other sender's file.
    for (let attempt = 0; attempt < 6; attempt++) {
      const pin = attempt === 0 ? initialPin : generatePickupPin();
      const lookupKey = pickup ? pickupKey(storage.PICKUP_SECRET, pin) : null;
      const hash = await hashPin(pin, id);
      const result = await DB.prepare(`
        INSERT INTO transfers (id,owner,name,size,pin_hash,pickup_hash,upload_id,expires_at)
        SELECT ?,?,?,?,?,?,?,? WHERE
        (SELECT count(*) FROM transfers WHERE owner=? AND upload_id IS NOT NULL AND expires_at>?) < 10
        ON CONFLICT(pickup_hash) DO NOTHING
      `).bind(id, owner, name, size, hash, lookupKey, upload.uploadId, Date.now() + 1440 * minute, owner, Date.now()).run();
      if (result.meta.changes) return json(pickup ? {id, pin} : {id});
      if (!lookupKey || !await DB.prepare("SELECT 1 FROM transfers WHERE pickup_hash=?").bind(lookupKey).first()) {
        await upload.abort();
        return problem("Too many unfinished uploads. Please try again later.", 429);
      }
    }
    await upload.abort();
    return problem("Couldn’t reserve a PIN. Please try again.", 503);
  } catch (error) {
    await upload.abort();
    throw error;
  }
}

async function putPart(request: Request, {DB, BUCKET}: Storage, owner: string, id: string, number: number) {
  const row = await DB.prepare(`
    SELECT upload_id AS uploadId, size FROM transfers
    WHERE id=? AND owner=? AND expires_at>? AND upload_id IS NOT NULL
  `).bind(id, owner, Date.now()).first<Pick<Transfer, "uploadId" | "size">>();
  if (!row?.uploadId) return problem("This upload session ended. Choose the file again.", 404);
  const length = partLength(row.size, number);
  if (!length || !request.body) return problem("Invalid part number.");
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null && Number(contentLength) !== length) return problem("Wrong part size.");
  const body = contentLength === null ? await readBytes(request, length) : request.body;
  if (!body || (body instanceof Uint8Array && body.length !== length)) return problem("Incomplete upload.");
  const upload = BUCKET.resumeMultipartUpload(id, row.uploadId);
  const part = await upload.uploadPart(number, body);
  return json({partNumber: part.partNumber, etag: part.etag});
}

async function finish({DB, BUCKET}: Storage, owner: string, id: string, parts: unknown) {
  const row = await DB.prepare(`
    SELECT ${fields}, upload_id AS uploadId FROM transfers WHERE id=? AND owner=? AND expires_at>?
  `).bind(id, owner, Date.now()).first<Transfer>();
  if (!row) return problem("This upload is no longer available.", 404);
  // A lost response can cause the browser to repeat the last request.
  if (!row.uploadId) return json({id, expiresAt: row.expiresAt});
  if (!Array.isArray(parts) || parts.length !== Math.ceil(row.size / partSize) ||
    !parts.every((p, i) => p?.partNumber === i + 1 && typeof p.etag === "string" && p.etag.length <= 200)) {
    return problem("Some parts of this file are missing.");
  }
  const upload = BUCKET.resumeMultipartUpload(id, row.uploadId);
  const object = await BUCKET.head(id) ?? await upload.complete(parts);
  if (object.size !== row.size) {
    await BUCKET.delete(id);
    await DB.prepare("DELETE FROM transfers WHERE id=?").bind(id).run();
    return problem("The upload size did not match. Please try again.");
  }
  const now = Date.now();
  const expiresAt = now + lifetime;
  const updated = await DB.prepare(`
    UPDATE transfers SET upload_id=NULL, expires_at=? WHERE id=? AND upload_id=? AND expires_at>?
  `).bind(expiresAt, id, row.uploadId, now).run();
  if (updated.meta.changes) return json({id, expiresAt});
  const ready = await DB.prepare("SELECT expires_at AS expiresAt FROM transfers WHERE id=? AND upload_id IS NULL AND expires_at>?")
    .bind(id, Date.now()).first();
  if (ready) return json({id, expiresAt: ready.expiresAt});
  await BUCKET.delete(id);
  return problem("The upload was canceled.", 410);
}

async function unlock(DB: D1Database, id: string, pin: unknown) {
  if (!validPin(pin)) return problem("Enter the complete PIN.");
  const now = Date.now();
  // Reserve the attempt before checking the PIN, even for simultaneous requests.
  const row = await DB.prepare(`
    UPDATE transfers SET
      attempts=CASE WHEN reset_at<=? THEN 1 ELSE attempts+1 END,
      reset_at=CASE WHEN reset_at<=? THEN ? ELSE reset_at END
    WHERE id=? AND expires_at>? AND upload_id IS NULL AND (attempts<5 OR reset_at<=?)
    RETURNING ${fields}, pin_hash AS pinHash
  `).bind(now, now, now + 15 * minute, id, now, now).first<Transfer>();
  if (!row) {
    const active = await DB.prepare("SELECT reset_at FROM transfers WHERE id=? AND expires_at>? AND upload_id IS NULL")
      .bind(id, now).first<{reset_at:number}>();
    if (!active) return problem(gone, 410);
    const left = Math.max(1, Math.ceil((active.reset_at - now) / minute));
    return problem(`Too many attempts. Try again in ${left} ${left === 1 ? "minute" : "minutes"}.`, 429);
  }
  const actual = await hashPin(pin, id);
  if (!timingSafeEqual(Buffer.from(row.pinHash), Buffer.from(actual))) {
    return problem("That PIN didn’t match. Check it and try again.", 403);
  }
  const ticket = crypto.randomUUID();
  const ticketExpires = Math.min(row.expiresAt, Date.now() + 5 * minute);
  const [insert] = await DB.batch([
    DB.prepare(`INSERT INTO tickets (ticket,transfer_id,expires_at)
      SELECT ?,id,? FROM transfers WHERE id=? AND expires_at>? AND pin_hash=?`)
      .bind(ticket, ticketExpires, id, Date.now(), row.pinHash),
    DB.prepare("UPDATE transfers SET attempts=0, reset_at=0 WHERE id=?").bind(id),
  ]);
  if (!insert.meta.changes) return problem(gone, 410);
  return json({name: row.name, size: row.size, expiresAt: row.expiresAt, ticket, ticketExpires});
}

async function download(request: Request, {DB, BUCKET}: Storage) {
  const bytes = await readBytes(request, 256);
  const ticket = new URLSearchParams(new TextDecoder().decode(bytes ?? undefined)).get("ticket");
  if (!ticket) return problem("Enter your PIN to download.", 403);
  const grant = await DB.prepare("DELETE FROM tickets WHERE ticket=? AND expires_at>? RETURNING transfer_id")
    .bind(ticket, Date.now()).first<{transfer_id:string}>();
  if (!grant) return problem("Please enter the PIN again to download.", 403);
  const row = await DB.prepare(`SELECT ${fields} FROM transfers WHERE id=? AND upload_id IS NULL AND expires_at>?`)
    .bind(grant.transfer_id, Date.now()).first<Transfer>();
  if (!row) return problem(gone, 410);
  const file = await BUCKET.get(row.id);
  if (!file || row.expiresAt <= Date.now()) return problem(gone, 410);
  const ascii = row.name.replace(/[^\w. -]/g, "_");
  const encoded = encodeURIComponent(row.name).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16));
  return new Response(file.body, {headers: {
    ...privacy,
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`,
    "Content-Length": String(file.size),
    "Content-Security-Policy": "default-src 'none'; sandbox",
  }});
}

async function erase({DB, BUCKET}: Storage, row: CleanupRow) {
  if (row.uploadId) {
    try {
      await BUCKET.resumeMultipartUpload(row.id, row.uploadId).abort();
    } catch (error) {
      // A completed or previously aborted upload may have no parts left.
      if (!/NoSuchUpload|10024|does not exist|not found/i.test(String(error))) throw error;
    }
  }
  await BUCKET.delete(row.id);
  // Keep the expired record for a retry if storage deletion ever fails.
  await DB.prepare("DELETE FROM transfers WHERE id=? AND expires_at<=?").bind(row.id, Date.now()).run();
}

export async function dueCount({DB}: Storage) {
  return await DB.prepare("SELECT count(*) AS remaining FROM transfers WHERE expires_at<=?")
    .bind(Date.now()).first<number>("remaining");
}

export async function cleanup(storage: Storage, limit = 10) {
  const {DB} = storage;
  const now = Date.now();
  const rows = await DB.prepare(`SELECT id, upload_id AS uploadId FROM transfers
    WHERE expires_at<=? ORDER BY expires_at LIMIT ?`).bind(now, limit).all<CleanupRow>();
  await DB.batch([
    DB.prepare("DELETE FROM tickets WHERE expires_at<=?").bind(now),
    DB.prepare("DELETE FROM pickup_limits WHERE reset_at<=?").bind(now),
  ]);
  const results = await Promise.allSettled(rows.results.map(row => erase(storage, row)));
  const failed = results.filter(result => result.status === "rejected").length;
  return {deleted: results.length - failed, failed, remaining: await dueCount(storage)};
}

export async function handleApi(request: Request, storage: Storage) {
  const {DB} = storage;
  const path = new URL(request.url).pathname;
  if (request.headers.get("sec-fetch-site") === "cross-site") return problem("Open Parcel to continue.", 403);
  if (path === "/api/cleanup") {
    if (request.method === "GET") return json({remaining: await dueCount(storage)});
    if (request.method === "POST") return json(await cleanup(storage));
  }
  if (path === "/api/session") return json({signedIn: !!request.headers.get("oai-authenticated-user-id")});
  const {owner, cookie} = senderFor(request, storage.PICKUP_SECRET, path === "/api/start");
  if (path.startsWith("/api/part/") && request.method === "PUT") {
    if (!owner) return problem("This upload is no longer available in this browser.", 404);
    const [, , , id, part] = path.split("/");
    return putPart(request, storage, owner, id, Number(part));
  }
  if (request.method !== "POST") return problem("Use POST.", 405);
  if (path === "/api/download") return download(request, storage);
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    return problem("Expected a JSON request.", 415);
  }
  let data;
  try {
    const bytes = await readBytes(request, path === "/api/finish" ? 192_000 : 4096);
    if (!bytes) return problem("Invalid request.");
    data = JSON.parse(new TextDecoder().decode(bytes));
    if (!data || typeof data !== "object") return problem("Invalid request.");
  } catch {
    return problem("Invalid request.");
  }
  const id = typeof data.id === "string" ? data.id : "";
  if (path === "/api/lookup") {
    const row = await DB.prepare(`SELECT expires_at AS expiresAt, ${pinDigits} FROM transfers WHERE id=? AND expires_at>? AND upload_id IS NULL`)
      .bind(id, Date.now()).first();
    return row ? json(row) : problem(gone, 410);
  }
  if (path === "/api/unlock") {
    if ("id" in data) return unlock(DB, id, data.pin);
    if (!validPin(data.pin)) return problem("Enter the six-digit PIN shared by the sender.");
    const match = await findPickup(storage, request, data.pin);
    if (match.limited) return problem("Too many attempts. Wait a few minutes and try again.", 429);
    if (!match.id) return problem("That PIN didn’t match an active file. Check the digits or ask the sender.", 403);
    return unlock(DB, match.id, data.pin);
  }
  if (!owner) return path === "/api/mine" ? json({transfers: []}) : problem("Transfer not found.", 404);
  if (path === "/api/start") {
    if (cookie && !await allowUpload(request, storage)) {
      return problem("Too many uploads from this network. Please try again later.", 429);
    }
    // Every guest transfer gets a server-generated PIN.
    const result = await start(storage, owner, cookie ? {...data, mode: "pickup"} : data);
    if (cookie && result.ok) result.headers.set("Set-Cookie", cookie);
    return result;
  }
  if (path === "/api/finish") return finish(storage, owner, id, data.parts);
  if (path === "/api/mine") {
    const {results} = await DB.prepare(`SELECT ${fields}, ${pinDigits}, pickup_hash IS NOT NULL AS pickup FROM transfers
      WHERE owner=? AND upload_id IS NULL AND expires_at>? ORDER BY expires_at DESC`)
      .bind(owner, Date.now()).all();
    return json({transfers: results});
  }
  if (path === "/api/remove") {
    const row = await DB.prepare(`UPDATE transfers SET expires_at=0 WHERE id=? AND owner=?
      RETURNING id, upload_id AS uploadId`).bind(id, owner).first<CleanupRow>();
    if (!row) return problem("Transfer not found.", 404);
    await erase(storage, row);
    return json({removed: true});
  }
  return problem("Unknown request.", 404);
}
