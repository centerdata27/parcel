import { partSize } from "../lib/transfer-limits";

export type Transfer = { pickup?: number; digits?: number; id: string; name: string; size: number; expiresAt: number };
export type Grant = Transfer & {ticket: string; ticketExpires: number};

export function formatSize(bytes: number) {
  if (bytes < 1000) return bytes + (bytes === 1 ? " byte" : " bytes");
  const n = Math.floor(Math.log10(bytes) / 3);
  return Number((bytes / 1000 ** n).toFixed(2)) + " " + ["B", "KB", "MB", "GB"][n];
}

export function dateTime(ms: number) {
  return new Date(ms).toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  });
}

export function inviteUrl(id: string) {
  return location.origin + "/#invite/" + id;
}

export function emailInvite(transfer: Transfer) {
  const message = [
    "I’ve shared a file with you on Parcel.",
    inviteUrl(transfer.id),
    "",
    "I’ll send the PIN separately.",
    "Download it before " + dateTime(transfer.expiresAt) + ".",
  ].join("\n");
  return "mailto:?subject=Your%20private%20file%20invite&body=" + encodeURIComponent(message);
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export function explain(error: unknown) {
  return error instanceof ApiError ? error.message : "Connection interrupted. Please try again.";
}

// Keep uploads working in a tab even if its browser blocks cookies.
// This key stays out of links and is never needed to receive a file.
let tabKey = "";
function senderKey() {
  if (!tabKey) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    tabKey = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  }
  return tabKey;
}

export async function post<T>(path: string, body: unknown = {}, signal?: AbortSignal): Promise<T> {
  const headers = new Headers({"Content-Type": "application/json"});
  if (["start", "finish", "mine", "remove"].includes(path)) headers.set("X-Parcel-Client", senderKey());
  const response = await fetch("/api/" + path, {
    method: "POST", headers,
    body: JSON.stringify(body), cache: "no-store", signal,
  });
  if (!response.headers.get("content-type")?.includes("application/json")) {
    throw new ApiError("Your session may have ended. Refresh the page to try again.", response.status);
  }
  const value = await response.json() as T & {error: string};
  if (!response.ok) throw new ApiError(value.error, response.status);
  return value;
}

type Part = { partNumber: number; etag: string };

// XHR reports upload progress. The browser only reads a small slice at a time.
function sendPart(path: string, bytes: Blob, signal: AbortSignal, onProgress: (sent: number) => void) {
  return new Promise<Part>((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const cancel = () => xhr.abort();
    signal.addEventListener("abort", cancel, {once: true});
    xhr.open("PUT", path);
    xhr.setRequestHeader("X-Parcel-Client", senderKey());
    xhr.responseType = "json";
    xhr.timeout = 10 * 60_000;
    xhr.upload.onprogress = event => onProgress(event.loaded);
    xhr.onloadend = () => signal.removeEventListener("abort", cancel);
    xhr.onload = () => {
      if (xhr.status === 200 && xhr.response?.etag) resolve(xhr.response);
      else reject(new ApiError(xhr.response?.error || "Upload interrupted. Try again.", xhr.status));
    };
    xhr.onerror = xhr.ontimeout = () => reject(new Error("Upload interrupted."));
    xhr.onabort = () => reject(signal.reason);
    xhr.send(bytes);
  });
}

async function retry<T>(action: () => Promise<T>, signal: AbortSignal) {
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await action();
    } catch (error) {
      if (signal.aborted || attempt >= 3 || (error instanceof ApiError && error.status < 500)) throw error;
      await new Promise(resolve => setTimeout(resolve, 800 * attempt));
    }
  }
}

export async function upload(file: File, signal: AbortSignal, progress: (n: number) => void) {
  const {name, size} = file;
  const details = {name, size, mode: "pickup"};
  const session = await post<{id: string; pin: string}>("start", details, signal);
  const {id} = session;
  try {
    const parts: Part[] = [];
    for (let offset = 0; offset < size; offset += partSize) {
      const bytes = file.slice(offset, offset + partSize);
      const path = "/api/part/" + id + "/" + (parts.length + 1);
      const part = await retry(() => sendPart(path, bytes, signal, sent => progress(offset + sent)), signal);
      parts.push(part);
      progress(offset + bytes.size);
    }
    const result = await retry(() => post<{expiresAt:number}>("finish", {id, parts}, signal), signal);
    return {file: {id, name, size, expiresAt: result.expiresAt, digits: session.pin.length, pickup: 1}, pin: session.pin};
  } catch (error) {
    // Discard partial bytes right away. Abandoned sessions are also swept server-side.
    void post("remove", {id}).catch(() => {});
    throw error;
  }
}
