// The chat panel: a presenter drives this lab's federated-agent flow conversationally. Mock mode's
// interpreter runs the lab's own mint+gateway flow offline (no model, rule 1); Real mode asks the
// server's key-optional agent (WI_ANTHROPIC_API_KEY in the .env). Every reply quotes the door's own
// log line — the same honesty the Run flow shows. The note above the input says which one runs.
import React, { useEffect, useRef, useState } from "react";
import { visible } from "./safeText.js";

const NOTE = {
  mock: { cls: "tichat__note tichat__note--sim", text: "SIMULATED agent. No model is called: it reads your message and runs this lab's own mint → gateway flow, then reports what the door decided." },
  real: { cls: "tichat__note tichat__note--real", text: "REAL agent. Each message calls the model through the Anthropic API (billed to the key in this lab's .env); every flow it runs is this lab's real mock machinery." },
};

const STARTERS = [
  "mint with aws-sts and call the gateway",
  "run aws-eks through the gateway",
  "send a token from another issuer",
  "use the direct door with ping",
];

export default function ChatPanel({ mode }) {
  const [messages, setMessages] = useState([]); // { who: 'you'|'agent', text, run?, error? }
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [meta, setMeta] = useState(null);
  const listRef = useRef(null);
  const effective = mode === "real" ? "real" : "mock";

  useEffect(() => {
    let alive = true;
    try { fetch("/api/chat/meta").then(r => r.json()).then(j => { if (alive) setMeta(j); }).catch(() => {}); } catch { /* meta is optional */ }
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    listRef.current?.scrollTo?.({ top: listRef.current.scrollHeight });
  }, [messages]);

  const send = async (raw) => {
    const message = String(raw ?? "").trim();
    if (!message || busy) return;
    setInput("");
    setMessages(m => [...m, { who: "you", text: message }]);
    setBusy(true);
    try {
      const history = messages.filter(m => !m.error).slice(-40).map(m => ({ role: m.who === "you" ? "user" : "assistant", text: m.text }));
      const r = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message, history }) });
      const j = await r.json();
      if (!r.ok) {
        setMessages(m => [...m, { who: "agent", error: true, text: j.message || `The chat failed (HTTP ${r.status}).` }]);
      } else {
        setMessages(m => [...m, { who: "agent", text: j.reply, run: j.run ?? null, steps: j.steps ?? null }]);
      }
    } catch {
      setMessages(m => [...m, { who: "agent", error: true, text: "The chat could not reach this lab's server." }]);
    } finally {
      setBusy(false);
    }
  };

  const note = NOTE[effective];
  const realOff = effective === "real" && meta?.agent?.configured === false;

  return (
    <section className="wi-card tichat" aria-label="Chat with the agent" data-testid="chat-panel">
      <h2><span className="step-num" aria-hidden="true">✳</span>Chat with the agent <span className={`status-chip ${effective === "real" ? "wi-chip-ok" : "wi-chip-deny"}`} data-testid="chat-mode-chip">{effective === "real" ? "REAL AGENT" : "SIMULATED"}</span></h2>
      <p className={note.cls} data-testid="chat-note">{note.text}</p>
      {realOff && <p className="lab-error" data-testid="chat-real-off">{visible(meta.agent.reason ?? "")}</p>}
      <div className="tichat__log" ref={listRef} data-testid="chat-log">
        {messages.length === 0 && (
          <div className="tichat__empty">
            <p className="muted">Ask for a run in words. For example:</p>
            <div className="tichat__starters">
              {STARTERS.map(s => (
                <button key={s} type="button" className="tichat__starter" data-testid="chat-starter" onClick={() => send(s)} disabled={busy}>{s}</button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`tichat__msg tichat__msg--${m.who}${m.error ? " tichat__error" : ""}`} data-testid={`chat-msg-${m.who}`}>
            <span className="tichat__who">{m.who === "you" ? "You" : "Agent"}</span>
            <div className="tichat__body">
              <p>{visible(m.text)}</p>
              {m.run && (
                <div className="tichat__run" data-testid="chat-run">
                  <span className={`status-chip ${m.run.status === 200 ? "wi-chip-ok" : "wi-chip-deny"}`}>{m.run.status}{m.run.stage ? ` ${m.run.stage}` : ""}</span>                  <span className="muted">{visible(m.run.issuer)} · {visible(m.run.path)}</span>
                  {m.run.decisions && <span className="muted">{m.run.decisions.filter(d => d.outcome === "pass").length}/{m.run.decisions.length} checks passed</span>}
                </div>
              )}
            </div>
          </div>
        ))}
        {busy && <div className="tichat__msg tichat__msg--agent"><span className="tichat__who">Agent</span><div className="tichat__body"><p className="muted" data-testid="chat-busy">Running the flow…</p></div></div>}
      </div>
      <form className="tichat__form" onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={effective === "real" ? "Ask the agent to run the flow…" : "e.g. mint with aws-sts and call the gateway"}
          aria-label="Message the agent"
          data-testid="chat-input"
          maxLength={2000}
          disabled={busy}
        />
        <button type="submit" disabled={busy || !input.trim()} data-testid="chat-send">{busy ? "…" : "Send"}</button>
      </form>
    </section>
  );
}
