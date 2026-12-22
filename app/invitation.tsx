"use client";

import { useEffect, useState } from "react";
import { Check, Download, LockKeyhole, LockKeyholeOpen, Unlink } from "lucide-react";
import { dateTime, explain, post, type Grant } from "./transfer";
import { FileRow, PinField } from "./ui";

type Props = { id?: string; onReady?: (file: Grant) => void };

export function DownloadFile({file, reset}: {file: Grant; reset: (error?: string) => void}) {
  const [downloaded, setDownloaded] = useState(false);

  // The browser saves the stream directly to disk, even for large downloads.
  return <div className="stack">
    <span className="orb"><Check/></span>
    <h2>{downloaded ? "Download requested" : "Your file is ready"}</h2>
    <FileRow file={file}/>
    <p className="small">Expires {dateTime(file.expiresAt)}</p>
    <iframe hidden name="parcel-download" title="File download" onLoad={e => {
      const message = e.currentTarget.contentDocument?.body?.textContent;
      if (!message) return;
      let issue = "Download interrupted. Enter the PIN and try again.";
      try { issue = JSON.parse(message).error || issue; } catch {}
      reset(issue);
    }}/>
    <form hidden={downloaded} className="wide" method="post" action="/api/download" target="parcel-download" onSubmit={e => {
      if (Date.now() >= file.ticketExpires) {
        e.preventDefault(); reset("Please enter the PIN again."); return;
      }
      setDownloaded(true);
    }}>
      <input type="hidden" name="ticket" value={file.ticket} />
      <button className="primary wide"><Download/>Download file</button>
    </form>
    <button className="text-button" onClick={() => reset()}>{downloaded ? "Enter PIN to download again" : "Back"}</button>
  </div>;
}

export default function Invitation({id, onReady}: Props) {
  const [pin, setPin] = useState("");
  const [invite, setInvite] = useState<{expiresAt:number;digits:number}>();
  const [grant, setGrant] = useState<Grant>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Older pickup PINs still work when typed or pasted in full.
  const digits = invite?.digits ?? (pin.length > 6 ? 12 : 6);
  useEffect(() => {
    if (!id) return;
    let live = true;
    post<{expiresAt:number;digits:number}>("lookup", {id}).then(data => {
      if (live) setInvite(data);
    }).catch(e => { if (live) setError(explain(e)); });
    return () => { live = false; };
  }, [id]);

  async function unlock(event: React.FormEvent) {
    event.preventDefault();
    if (busy || pin.length !== digits) return;
    setBusy(true);
    setError("");
    try {
      const access = await post<Grant>("unlock", id ? {id, pin} : {pin});
      if (onReady) onReady(access); else setGrant(access);
      setPin("");
    } catch (error) {
      setError(explain(error));
    } finally {
      setBusy(false);
    }
  }

  if (id && !invite && error) return <div className="stack">
    <span className="orb"><Unlink/></span><h2>Invite unavailable</h2>
    <p role="alert">{error}</p><a className="secondary" href="/">Go to Parcel</a>
  </div>;
  if (id && !invite) return <p role="status">Checking your invite…</p>;
  if (grant) return <DownloadFile file={grant} reset={message => {setGrant(undefined); setError(message || "");}}/>;

  const field = <PinField digits={digits} invite={!!id} pin={pin} change={s => {setPin(s); setError("");}}/>;
  const submit = <button className={id ? "primary wide" : "primary"} disabled={busy || pin.length !== digits}>
    {!busy && <LockKeyholeOpen/>}{busy ? "Checking…" : "Unlock file"}
  </button>;
  if (!id) return <form className="pickup" onSubmit={unlock}>
    <img className="folder" src="/receive.svg" width="166" height="123" alt="" draggable="false"/>
    <h2>Enter your PIN</h2>
    <p className="limit">Use the 6-digit PIN shared by the sender.</p>
    {field}
    {submit}
    {pin.length > 6 && pin.length !== 12 && <p className="hint">Check the 6 digits or enter your older PIN in full.</p>}
    {error && <p role="alert">{error}</p>}
  </form>;

  return <form className="stack" onSubmit={unlock}>
    <span className="orb"><LockKeyhole/></span>
    <h2>Enter your PIN</h2>
    <p>Use the {digits}-digit PIN the sender shared with you.</p>
    {field}
    {error && <p role="alert">{error}</p>}
    {submit}
    <p className="small">Expires {dateTime(invite!.expiresAt)}</p>
  </form>;
}
