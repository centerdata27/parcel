"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy, FileText, Link2, Mail, Trash2, X, FileUp, LockKeyhole, Clock3, FolderOpen } from "lucide-react";
import { dateTime, emailInvite, explain, formatSize, inviteUrl, post, type Transfer } from "./transfer";

export function FileRow({file, onRemove}: {file: Pick<File, "name" | "size">; onRemove?: () => void}) {
  return <div className="file-row">
    <div className="file-icon"><FileText size={23}/></div>
    <div className="file-details"><strong title={file.name}>{file.name}</strong><span>{formatSize(file.size)}</span></div>
    {onRemove && <button className="icon-button" onClick={onRemove} aria-label="Remove selected file"><X/></button>}
  </div>;
}

export function CopyButton({value, label, compact = false}: {value: string; label: string; compact?: boolean}) {
  const [copied, setCopied] = useState(false);
  const [fallback, setFallback] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const input = document.createElement("textarea");
      input.value = value;
      input.style.position = "absolute";
      input.style.opacity = "0";
      (document.querySelector("dialog[open]") || document.body).appendChild(input);
      input.select();
      const ok = document.execCommand("copy");
      input.remove();
      if (!ok) { setFallback(true); return; }
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2100);
  }
  return <>
    <button aria-label={copied ? "Copied" : label} title={label} className={compact ? "icon-button" : "secondary"} onClick={copy}>
      {copied ? <Check/> : compact ? <Copy/> : <Link2/>}
      {!compact && (copied ? "Copied!" : label)}
    </button>
    {fallback && <input className="manual-copy" aria-label="Select and copy" readOnly value={value} onFocus={e => e.target.select()} autoFocus/>}
  </>;
}

export function PinField({pin, change, digits, invite}: {
  pin: string; change: (s:string) => void; digits: number; invite: boolean;
}) {
  const label = digits + "-digit PIN";
  return <div className="pin-field pickup-field">
    <input type="text" aria-label={label} placeholder={"Enter " + label}
      autoComplete="off" inputMode="numeric" pattern={"[0-9]{" + digits + "}"} required
      spellCheck={false} autoFocus={invite} value={pin}
      onChange={e => change(e.target.value.replace(/\D/g, "").slice(0, invite ? digits : 12))}/>
  </div>;
}

export function Help() {
  return <div className="instructions">
    <div><span><FileUp/></span><section><h3>Choose a file</h3><p>Open Send a file and upload one file up to 5 GB. Parcel gives you a 6-digit PIN when the upload finishes.</p></section></div>
    <div><span><Mail/></span><section><h3>Share the PIN privately</h3><p>Anyone with the PIN can download the file. Save it before you leave the confirmation screen. An invite link is optional.</p></section></div>
    <div><span><LockKeyhole/></span><section><h3>Unlock the download</h3><p>Enter the 6-digit PIN on the homepage or open the invite and enter the PIN there. Select Unlock file, then Download file. No sign-in needed.</p></section></div>
    <div><span><Clock3/></span><section><h3>Expires in five days</h3><p>Access ends five days after upload. Expired files are cleared automatically. Delete a file sooner in My transfers.</p></section></div>
  </div>;
}

function TransferItem({file, remove}: {file:Transfer; remove: () => void}) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function deleteFile() {
    setBusy(true);
    try {
      await post("remove", {id: file.id});
      remove();
    } catch (e) {
      setError(explain(e));
      setBusy(false);
    }
  }
  return <article className="entry">
    <FileRow file={file}/>
    {confirm ? <>
      <p>Delete this file and disable its invite immediately?</p>
      <div className="actions">
        <button className="secondary" disabled={busy} onClick={() => {setConfirm(false); setError("");}}>Cancel</button>
        <button className="danger" disabled={busy} onClick={deleteFile}>{busy ? "Deleting…" : "Delete file"}</button>
      </div>
    </> : <>
      <div className="entry-controls">
        <span>{file.pickup ? "Pickup PIN" : "Invite + PIN"}<br/>Expires {dateTime(file.expiresAt)}</span>
        <CopyButton compact label="Copy invite link" value={inviteUrl(file.id)}/>
        <a className="icon-button" title="Email invite" aria-label="Email invite" href={emailInvite(file)}><Mail/></a>
        <button className="icon-button remove" aria-label="Delete file" title="Delete file" onClick={() => setConfirm(true)}><Trash2/></button>
      </div>
    </>}
    {error && <p role="alert">{error}</p>}
  </article>;
}

export function History({onDelete}: {onDelete:(id:string) => void}) {
  const [files, setFiles] = useState<Transfer[]>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    post<{transfers:Transfer[]}>("mine").then(({transfers}) => {
      if (current) setFiles(transfers);
    }).catch(e => {
      if (!current) return;
      setError(explain(e));
    });
    return () => { current = false; };
  }, [attempt]);
  if (error) return <div className="stack"><p role="alert">{error}</p>
    <button className="secondary" onClick={() => {setError(""); setAttempt(attempt+1);}}>Try again</button></div>;
  if (!files) return <p role="status">Loading transfers…</p>;
  if (!files.length) return <div className="empty stack"><span className="orb"><FolderOpen/></span>
    <h3>No active transfers</h3><p>Files you send from this browser appear here for five days.</p></div>;
  return <div className="history">
    <p className="small">Manage files sent from this browser. Clearing site data can remove your access to this list. PINs are shown once after upload.</p>
    {files.map(file => <TransferItem key={file.id} file={file} remove={() => {
      setFiles(files.filter(item => item.id !== file.id)); onDelete(file.id);
    }}/>)}
  </div>;
}

export function Modal({title, close, children}: {title:string; close:()=>void; children:React.ReactNode}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-labelledby="dialog-heading" onCancel={close}
    onClick={e => {if (e.target === ref.current) close();}}>
    <div className="modal-content">
      <header><h2 id="dialog-heading">{title}</h2><button className="icon-button" aria-label="Close" onClick={close}><X/></button></header>
      {children}
    </div>
  </dialog>;
}
