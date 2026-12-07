// The shared Real-chat agent loop (Rule 31). A Claude model with a small tool loop: the LAB passes its
// one tool (its own flow as a function), the model answers from what the lab returned. Two providers:
// Polaris through the Privilege LLM gateway (OpenAI chat completions, key lab-polaris-llm-key) when
// POLARIS_LLM_BASE_URL and POLARIS_LLM_VIRTUAL_KEY are set, else Anthropic's Messages API with
// <PREFIX>_ANTHROPIC_API_KEY. Either key is write-only: read from the lab's env, sent to the model
// host, never returned, logged or traced. Real only — Mock chat never calls a model (rule 1); the
// lab's route netguard-allows agentConfig().origin for the duration of a turn.
// Vendored byte-for-byte: never hand-edit it; change the canonical, then re-vendor.
import Anthropic from '@anthropic-ai/sdk';
// The SDK constructor is injectable (`opts.sdk`) so the shared tests can stub the Messages API
// in-process (no key, no network). Production never passes it: the real Anthropic client is used.

export const DEFAULT_AGENT_MODEL = 'claude-sonnet-5-5';
export const POLARIS_DEFAULT_MODEL = 'anthropic.Polaris.Model.Smart.Medium';
const ANTHROPIC_ORIGIN = 'https://api.anthropic.com';
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,99}$/;

export const AGENT_LIMITS = Object.freeze({
  messageChars: 2000,   // one message, both directions
  historyMessages: 40,  // the page sends at most this much history
  historyBytes: 12000,  // or this many bytes of UTF-8 JSON
  toolCalls: 6,         // lab-flow runs per turn
  modelCalls: 8,        // model round-trips per turn
  timeoutMs: 30_000,    // one model call
  resultChars: 8000,    // one tool result fed back to the model
  maxTokens: 4000,
});

export class AgentError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

// The Polaris settings, when both are present: { base, origin } or { error }.
function polarisTarget(env) {
  const base = String(env.POLARIS_LLM_BASE_URL ?? '').trim();
  const key = String(env.POLARIS_LLM_VIRTUAL_KEY ?? '').trim();
  if (!base || !key) return null;
  let u;
  try { u = new URL(base); } catch { return { error: 'POLARIS_LLM_BASE_URL is not a URL.' }; }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && loopback))) {
    return { error: 'POLARIS_LLM_BASE_URL must be https (http only on loopback).' };
  }
  return { base: base.replace(/\/+$/, ''), origin: u.origin };
}

// -> { configured, model, provider, origin, reason? } ; never carries a key.
// envPrefix: 'TI' (trusted-issuers), 'WI' (workload-identity), … — the lab's own variable names.
export function agentConfig(env = {}, { envPrefix = 'TI', defaultModel } = {}) {
  const pol = polarisTarget(env);
  if (pol) {
    const wanted = String(env.POLARIS_LLM_MODEL ?? '').trim();
    const model = wanted && MODEL_NAME.test(wanted) ? wanted : POLARIS_DEFAULT_MODEL;
    if (pol.error) return { configured: false, model, provider: 'polaris', origin: null, reason: `${pol.error} Fix it in your settings file, or unset the POLARIS_LLM_* variables to use ${envPrefix}_ANTHROPIC_API_KEY.` };
    return { configured: true, model, provider: 'polaris', origin: pol.origin };
  }
  const wanted = String(env[`${envPrefix}_AGENT_MODEL`] ?? '').trim();
  const model = wanted && MODEL_NAME.test(wanted) ? wanted : (defaultModel && MODEL_NAME.test(defaultModel) ? defaultModel : DEFAULT_AGENT_MODEL);
  if (!String(env[`${envPrefix}_ANTHROPIC_API_KEY`] ?? '').trim()) {
    return { configured: false, model, provider: 'anthropic', origin: ANTHROPIC_ORIGIN, reason: `Set POLARIS_LLM_BASE_URL and POLARIS_LLM_VIRTUAL_KEY (Polaris through Privilege), or ${envPrefix}_ANTHROPIC_API_KEY in this lab's own .env (beside docker-compose.yml), then restart. Mock chat works without it.` };
  }
  return { configured: true, model, provider: 'anthropic', origin: ANTHROPIC_ORIGIN };
}

// The clipper for history and messages: the page may send more than the limits; the loop keeps only
// what fits (newest first), bounded by both the message count and the JSON byte budget.
export function clipHistory(history, { historyMessages = AGENT_LIMITS.historyMessages, historyBytes = AGENT_LIMITS.historyBytes } = {}) {
  const bytes = (s) => new TextEncoder().encode(JSON.stringify(s)).length;
  const all = (Array.isArray(history) ? history : [])
    .filter(h => h && typeof h.text === 'string' && ['user', 'assistant'].includes(h.role))
    .map(h => ({ role: h.role, content: [{ type: 'text', text: String(h.text).slice(0, AGENT_LIMITS.messageChars) }] }));
  const out = [];
  let used = 0;
  for (let i = all.length - 1; i >= 0 && out.length < historyMessages; i -= 1) {
    used += bytes(all[i]) + 32;
    if (used > historyBytes && out.length) break;
    out.unshift(all[i]);
  }
  while (out.length > 1 && out[0].role !== 'user') out.shift();
  return out;
}

// runTool: { name, description, input_schema, run(args, ctx) -> object } — the lab's one tool, which
// runs the lab's own flow. The model sees only the schema; the args it passes are validated by the
// lab's run (a lab throws AgentError(400,'bad_tool_args',…) for a shape it refuses).
// -> { reply, steps: [{ kind:'tool', args, run }], stopped? }
// fetchImpl: the lab's netguard fetch, REQUIRED by the Polaris leg (the Anthropic leg gets it via `sdk`).
export async function turn({ message, history } = {}, { env = {}, envPrefix = 'TI', runTool, system, modelCallCounter, defaultModel, sdk = Anthropic, fetchImpl } = {}) {
  const cfg = agentConfig(env, { envPrefix, defaultModel });
  if (!cfg.configured) throw new AgentError(503, 'agent_not_configured', cfg.reason);
  if (typeof runTool?.run !== 'function' || !runTool?.name) throw new AgentError(500, 'agent_misconfigured', 'The lab did not provide its tool to the agent loop.');
  if (typeof message !== 'string' || !message.trim()) throw new AgentError(400, 'bad_message', 'The message is empty.');
  if (message.length > AGENT_LIMITS.messageChars) throw new AgentError(400, 'bad_message', `A message longer than ${AGENT_LIMITS.messageChars} characters is refused.`);
  if (cfg.provider === 'polaris') return polarisTurn({ message, history }, { env, cfg, runTool, system, modelCallCounter, fetchImpl });
  const client = new sdk({ apiKey: String(env[`${envPrefix}_ANTHROPIC_API_KEY`]).trim(), timeout: AGENT_LIMITS.timeoutMs, maxRetries: 1 });

  const messages = [...clipHistory(history), { role: 'user', content: [{ type: 'text', text: String(message).slice(0, AGENT_LIMITS.messageChars) }] }];
  const steps = [];
  for (let i = 0; i < AGENT_LIMITS.modelCalls; i += 1) {
    modelCallCounter?.(1);
    let res;
    try {
      res = await client.messages.create({ model: cfg.model, max_tokens: AGENT_LIMITS.maxTokens, system, tools: [{ name: runTool.name, description: runTool.description, input_schema: runTool.input_schema }], messages });
    } catch (e) {
      throw new AgentError(502, 'agent_model_error', `The model call failed: ${e?.message ?? 'unknown error'}`);
    }
    const text = res.content.filter(c => c.type === 'text').map(c => c.text).join('\n').trim();
    const calls = res.content.filter(c => c.type === 'tool_use');
    if (!calls.length) return { reply: text || '(the model returned no text)', steps };
    messages.push({ role: 'assistant', content: res.content });
    const results = [];
    for (const call of calls) {
      if (steps.length >= AGENT_LIMITS.toolCalls) {
        results.push({ type: 'tool_result', tool_use_id: call.id, is_error: true, content: `tool-call limit (${AGENT_LIMITS.toolCalls}) reached; report what you have.` });
        continue;
      }
      if (call.name !== runTool.name) {
        results.push({ type: 'tool_result', tool_use_id: call.id, is_error: true, content: `Unknown tool ${call.name}. Only ${runTool.name} exists.` });
        continue;
      }
      const args = call.input ?? {};
      try {
        const r = await runTool.run(args);
        steps.push({ kind: 'tool', args, run: r });
        results.push({ type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(r).slice(0, AGENT_LIMITS.resultChars) });
      } catch (e) {
        steps.push({ kind: 'tool', args, labError: e.code ?? 'error' });
        results.push({ type: 'tool_result', tool_use_id: call.id, is_error: true, content: `The lab refused this run: ${e.message ?? e.code}` });
      }
    }
    messages.push({ role: 'user', content: results });
  }
  return { reply: 'I stopped at my tool-call limit; the runs above are the lab\'s real results.', steps, stopped: 'tool-limit' };
}

// The Polaris leg: the same loop on OpenAI chat completions through the Privilege gateway, which holds
// the real Polaris key and checks the model against lab-polaris-llm-key's allow-list.
async function polarisCall(cfg, env, body, fetchImpl) {
  const url = `${polarisTarget(env).base}/chat/completions`;
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${String(env.POLARIS_LLM_VIRTUAL_KEY).trim()}` };
  let last;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let res, raw;
    try {
      res = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(AGENT_LIMITS.timeoutMs) });
      raw = await res.text(); // the timeout also covers reading the body
    } catch (e) {
      last = ['TimeoutError', 'AbortError'].includes(e?.name) ? `no answer within ${AGENT_LIMITS.timeoutMs / 1000} s` : (e?.message ?? 'network error');
      continue;
    }
    let j; try { j = JSON.parse(raw); } catch { j = null; }
    if (res.ok && j) return j;
    last = `HTTP ${res.status}: ${String(j?.error?.message ?? j?.message ?? raw).slice(0, 300)}`;
    if (res.status < 500) break;
  }
  throw new AgentError(502, 'agent_model_error', `The model call failed: ${last}`);
}

async function polarisTurn({ message, history }, { env, cfg, runTool, system, modelCallCounter, fetchImpl }) {
  // The lab's netguard fetch is required: global fetch would leave the machine outside the netguard.
  if (typeof fetchImpl !== 'function') throw new AgentError(500, 'agent_misconfigured', 'The lab did not pass its netguard fetch (fetchImpl) to the agent loop, so the Polaris call is refused.');
  const messages = [
    ...(system ? [{ role: 'system', content: String(system) }] : []),
    ...clipHistory(history).map(m => ({ role: m.role, content: m.content[0].text })),
    { role: 'user', content: String(message).slice(0, AGENT_LIMITS.messageChars) },
  ];
  const tools = [{ type: 'function', function: { name: runTool.name, description: runTool.description, parameters: runTool.input_schema } }];
  const steps = [];
  for (let i = 0; i < AGENT_LIMITS.modelCalls; i += 1) {
    modelCallCounter?.(1);
    const res = await polarisCall(cfg, env, { model: cfg.model, max_tokens: AGENT_LIMITS.maxTokens, tools, messages }, fetchImpl);
    const msg = res?.choices?.[0]?.message ?? {};
    const text = String(msg.content ?? '').trim();
    const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    if (!calls.length) return { reply: text || '(the model returned no text)', steps };
    messages.push({ role: 'assistant', content: msg.content ?? null, tool_calls: calls });
    for (const call of calls) {
      const reply = (content) => messages.push({ role: 'tool', tool_call_id: call.id, content });
      const name = call.function?.name;
      if (steps.length >= AGENT_LIMITS.toolCalls) { reply(`ERROR: tool-call limit (${AGENT_LIMITS.toolCalls}) reached; report what you have.`); continue; }
      if (name !== runTool.name) { reply(`ERROR: Unknown tool ${name}. Only ${runTool.name} exists.`); continue; }
      let args;
      try { args = JSON.parse(call.function?.arguments || '{}'); } catch { args = null; }
      if (!args || typeof args !== 'object' || Array.isArray(args)) { reply('ERROR: the tool arguments were not a JSON object; call it again with valid arguments.'); continue; }
      try {
        const r = await runTool.run(args);
        steps.push({ kind: 'tool', args, run: r });
        reply(JSON.stringify(r).slice(0, AGENT_LIMITS.resultChars));
      } catch (e) {
        steps.push({ kind: 'tool', args, labError: e.code ?? 'error' });
        reply(`ERROR: The lab refused this run: ${e.message ?? e.code}`);
      }
    }
  }
  return { reply: 'I stopped at my tool-call limit; the runs above are the lab\'s real results.', steps, stopped: 'tool-limit' };
}
