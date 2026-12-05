// The Mock chat agent: a fully OFFLINE interpreter over this lab's own federated-agent flow. It
// reads the visitor's message, mints with the chosen issuer (with an optional corrupt), calls the
// mock gateway exactly like the Run button, and answers with what the GATEWAY decided — the same
// log line and stage the page shows. No model is called; netguard stays at zero attempts (rule 1).
import { mintToken } from './mockIdp.js';
import { mcpCall } from './mockGateway.js';
import { ISSUERS } from './issuers.js';

export const CHAT_LIMITS = Object.freeze({ messageChars: 2000, historyMessages: 40, historyBytes: 12000, toolCalls: 6, modelCalls: 8, timeoutMs: 30_000, resultChars: 8000 });

const CORRUPT_ALIASES = [
  { re: /tamper|flip.*signat|signat.*char/, id: 'signature' },
  { re: /from another issuer|other issuer|wrong platform|cross[- ]?issuer/, id: 'from-another-issuer' },
  { re: /wrong[- ]?aud|token manager mix|default token manager/, id: 'wrong-audience' },
];

const PATH_ALIASES = [
  { re: /direct|no gateway|ungoverned|bypass/, id: 'direct' },
  { re: /gateway|privilege|governed|through the door/, id: 'gateway' },
];

export function interpret(message) {
  const m = String(message ?? '');
  const issuer = ISSUERS.map(i => ({ id: i.id, at: m.toLowerCase().indexOf(i.id.toLowerCase()) })).filter(i => i.at >= 0).sort((a, b) => a.at - b.at)[0] || null;
  const corrupt = CORRUPT_ALIASES.find(a => a.re.test(m))?.id || null;
  const path = PATH_ALIASES.find(a => a.re.test(m))?.id || 'gateway';
  return { issuer: issuer?.id ?? null, corrupt, path };
}

const ISSUER_NAMES = Object.fromEntries(ISSUERS.map(i => [i.id, i.name]));

// One chat turn = one mint + one door call (the direct door skips the gateway). The reply quotes
// the door's own log line, which is this lab's wording — the same honesty the Run flow shows.
// The direct door is a plain ES import; both doors run in the same process.
import { directCall } from './directDoor.js';

export function mockTurn({ message, history } = {}) {
  if (typeof message !== 'string') return { error: { status: 400, code: 'bad_message', message: 'message must be text.' } };
  if (message.length > CHAT_LIMITS.messageChars) return { error: { status: 400, code: 'bad_message', message: `A message longer than ${CHAT_LIMITS.messageChars} characters is refused.` } };
  const trimmed = message.trim();
  if (!trimmed) return { error: { status: 400, code: 'bad_message', message: 'The message is empty.' } };
  if (/^\s*(help|what can|how do|commands?)\b/i.test(trimmed)) {
    return { reply: [
      'I run this lab\'s federated-agent flow for you — the same mint, gateway checks and Pass Agent Token the Run button produces.',
      'Say: "mint with aws-sts and call the gateway", "run aws-eks through the gateway", "use the direct door with ping", "send a token from another issuer", or "mint with a tampered signature".',
      `Issuers: ${ISSUERS.map(i => i.id).join(', ')}. Corrupts: signature, wrong-audience, from-another-issuer. Paths: gateway, direct.`,
    ].join(' ') };
  }
  const plan = interpret(trimmed);
  if (!plan.issuer && plan.corrupt === 'from-another-issuer') plan.issuer = 'ping'; // "from another issuer" needs only the expected identity: Ping by default
  if (!plan.issuer) return { reply: `I did not catch an issuer. Name one of: ${ISSUERS.map(i => i.id).join(', ')} — for example "mint with aws-sts and call the gateway".` };
  const mint = mintToken({ issuerId: plan.issuer, corrupt: plan.corrupt ?? undefined });
  const expectedIssuerId = plan.corrupt === 'from-another-issuer' ? 'ping' : plan.issuer;
  if (plan.path === 'direct') {
    const out = directCall(mint.token, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { issuerId: plan.issuer });
    const line = out.http === 200
      ? `The direct backend accepted the token (signature verified) and listed all 5 tools — no grant to check, no audience binding, no required claims. That is the ungoverned lane the gateway exists to govern.`
      : `The direct backend refused it at ${out.body.stage}: ${out.body.detail}`;
    return { reply: line, run: { issuer: plan.issuer, path: 'direct', status: out.http, stage: out.body.stage ?? null, log: out.log, claims: mint.claims } };
  }
  const out = mcpCall(mint.token, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { issuerId: expectedIssuerId });
  const decisions = out.decisions ?? [];
  const line = out.http === 200
    ? `The gateway accepted it: "${out.log}" — then it enforces the key's grant (${(out.body?.result?.tools ?? []).length} tools) and forwards the token unchanged (Pass Agent Token).`
    : `The gateway refused it at the ${out.body.stage} check: "${out.log}"`;
  return {
    reply: line,
    run: { issuer: plan.issuer, expectedIssuer: expectedIssuerId, path: 'gateway', status: out.http, stage: out.body.stage ?? null, log: out.log, decisions: decisions.map(d => ({ id: d.id, outcome: d.outcome })), claims: mint.claims },
  };
}
