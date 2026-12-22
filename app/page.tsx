"use client";

import { useEffect, useRef, useState } from "react";
import { Check, CircleHelp, Clock3, Download, FolderClosed, LockKeyhole, Mail, Plus, Upload } from "lucide-react";
import { maxFileSize } from "../lib/transfer-limits";
import { dateTime, emailInvite, explain, formatSize, inviteUrl, upload, type Grant, type Transfer } from "./transfer";
import { CopyButton, FileRow, Help, History, Modal } from "./ui";
import Invitation, { DownloadFile } from "./invitation";

type Dialog = "How it works" | "My transfers";

function Ready({file, pin, reset}: {file:Transfer; pin:string; reset:()=>void}) {
  return <div className="stack">
    <span className="orb"><Check/></span>
    <h2>Your pickup PIN is ready</h2>
    <p className="small">Expires {dateTime(file.expiresAt)}</p>
    <div className="copy-line"><LockKeyhole/><strong className="code">{pin}</strong><CopyButton label="Copy PIN" value={pin} compact/></div>
    <p>Share this PIN privately. Anyone who enters it on Parcel can download the file without signing in.</p>
    <p className="small">Save the PIN now. It won’t be shown again.</p>
    <div className="optional-link">Optional invite link</div>
    <div className="actions">
      <CopyButton label="Copy link" value={inviteUrl(file.id)}/>
      <a className="primary" href={emailInvite(file)}><Mail/>Email invite</a>
    </div>
    <button className="text-button" onClick={reset}>Send another file</button>
  </div>;
}

export default function Home() {
  const input = useRef<HTMLInputElement>(null);
  const job = useRef<AbortController | null>(null);
  const [dialog, setDialog] = useState<Dialog>();
  const [sending, setSending] = useState(false);
  const [invite, setInvite] = useState("");
  const [received, setReceived] = useState<Grant>();
  const [drag, setDrag] = useState(false);
  const [file, setFile] = useState<File>();
  const [pin, setPin] = useState("");
  const [sent, setSent] = useState(0);
  const [busy, setBusy] = useState(false);
  const [transfer, setTransfer] = useState<Transfer>();
  const [error, setError] = useState("");

  useEffect(() => {
    function readInvite() {
      const hash = location.hash;
      setReceived(undefined);
      setSending(hash === "#send");
      setInvite(hash.startsWith("#invite/") ? hash.slice(8) || "invalid" : "");
    }
    readInvite();
    window.addEventListener("hashchange", readInvite);
    return () => window.removeEventListener("hashchange", readInvite);
  }, []);

  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  function reset() {
    job.current?.abort();
    job.current = null;
    setFile(undefined); setReceived(undefined); setPin(""); setError(""); setBusy(false); setSent(0); setTransfer(undefined);
  }

  function select(files: FileList | null) {
    setDrag(false);
    if (!files?.length) return;
    if (files.length !== 1) return setError("Choose one file per transfer.");
    const selected = files[0];
    if (!selected.size) return setError("This file is empty. Choose a file with content.");
    if (selected.size > maxFileSize) return setError("This file is too large. Choose one up to 5 GB.");
    setSending(true); setFile(selected); setError("");
  }

  async function send() {
    if (!file || busy) return;
    const controller = new AbortController();
    job.current = controller;
    setBusy(true); setSent(0); setError("");
    try {
      const ready = await upload(file, controller.signal, setSent);
      if (!controller.signal.aborted) {
        setTransfer(ready.file);
        setPin(ready.pin);
      }
    } catch (issue) {
      if (controller.signal.aborted) return;
      setError(explain(issue));
    } finally {
      if (job.current === controller) { job.current = null; setBusy(false); }
    }
  }

  const receiving = !!(received || invite);
  const percent = file ? Math.floor(100 * sent / file.size) : 0;

  return <div className="page" onDragOver={e => e.preventDefault()} onDrop={e => e.preventDefault()}>
    <header className="topbar">
      <a className="logo" href="/" aria-label="Parcel home"><img src="/favicon.svg" width="40" height="40" alt=""/>Parcel</a>
      <nav>
        <button className="help" onClick={() => setDialog("How it works")} aria-label="How it works"><CircleHelp/><span>How it works</span></button>
        <button className="history-button" onClick={() => setDialog("My transfers")}><FolderClosed/>My transfers</button>
      </nav>
    </header>
    <main>
      <div className="hero">
        {receiving ? <>
          <h1>Private <em>delivery.</em></h1>
          <p>Someone shared a file with you.</p>
        </> : <>
          <h1>Share files <em>securely.</em></h1>
          <p>No account needed. Files expire after five days.</p>
        </>}
      </div>
      <section className={"panel" + (receiving || file ? " filled" : "")} aria-label={receiving ? "Receive file" : "File sharing"}>
        {invite ? <Invitation key={invite} id={invite}/> :
          received ? <DownloadFile file={received} reset={message => {setReceived(undefined); setError(message || "");}}/> :
          transfer ? <Ready file={transfer} pin={pin} reset={reset}/> :
          file ? <div className="stack">
            <h2>{busy ? percent === 100 ? "Creating your PIN…" : "Uploading your file" : "Share this file?"}</h2>
            <FileRow file={file} onRemove={!busy ? reset : undefined}/>
            {busy ? <>
              <div className="wide" role="status">
                <div className="progress-meta"><span>{formatSize(sent)} of {formatSize(file.size)}</span><strong>{percent}%</strong></div>
                <progress value={sent} max={file.size} aria-label="Upload progress"/>
              </div>
              <p className="small">Keep this tab open until your PIN is ready.</p>
              <button className="secondary" onClick={reset}>Cancel upload</button>
            </> : <>
              <p>Parcel will create a 6-digit PIN. Anyone with it can download this file without signing in.</p>
              <p className="small"><Clock3 size={16}/> Access ends five days after upload.</p>
              {error && <p role="alert">{error}</p>}
              <button className="primary wide" onClick={send}><LockKeyhole/>Upload and get PIN</button>
            </>}
          </div> :
          <>
            <div className="transfer-tabs" role="group" aria-label="Choose what to do">
              <button type="button" aria-pressed={!sending} onClick={() => {setSending(false); setError("");}}><Download/>Receive a file</button>
              <button type="button" aria-pressed={sending} onClick={() => {setSending(true); setError("");}}><Upload/>Send a file</button>
            </div>
            {sending ? <>
            <input type="file" ref={input} hidden onChange={e => {select(e.target.files); e.target.value = "";}}/>
            <button type="button" onClick={() => input.current?.click()}
              className={"dropzone" + (drag ? " dragging" : "")}
              onDragOver={e => {e.preventDefault(); setDrag(true);}} onDragLeave={() => setDrag(false)}
              onDrop={e => {e.preventDefault(); select(e.dataTransfer.files);}}>
              <img className="folder" src="/folder.svg" width="166" height="123" alt="" draggable="false"/>
              <span className="drop-title">{drag ? "Drop to add your file" : "Drag & drop your file here"}</span>
              <span className="limit">Any file type, up to 5 GB</span>
              <span className="primary browse"><Plus/>Choose file</span>
            </button>
            </> : <Invitation onReady={grant => {setError(""); setReceived(grant);}}/>}
            {error && <p className="drop-error" role="alert">{error}</p>}
          </>}
      </section>
    </main>
    {dialog && <Modal title={dialog} close={() => setDialog(undefined)}>
      {dialog === "How it works" ? <Help/> :
        <History onDelete={id => {if (transfer?.id === id) reset(); if (id === invite) location.hash = "";}}/>}
    </Modal>}
  </div>;
}
