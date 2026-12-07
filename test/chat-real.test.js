// The Real chat's tool runs the Run button's Real flow: the configured IdP mints the agent's token and
// the real gateway door checks it. Stub IdP, stub gateway and a stub Polaris (OpenAI chat completions)
// on loopback; nothing leaves the machine. The first test fails if the Real branch is removed: the
// stub IdP and gateway would see nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server/src/app.js';
import { runRealFederatedFlow } from '../server/src/chatTool.js';
import { stop, startVerified } from './test-helpers.js';

const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const SIG = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v';
const fakeJwt = (claims) => `${b64u({ alg: 'RS256', typ: 'JWT', kid: 'fake' })}.${b64u(claims)}.${SIG}`;
const listen = (handler) => new Promise(r => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => r(s)); });
const readBody = (req) => new Promise(r => { let d = ''; req.on('data', c => { d += c; }); req.on('end', () => r(d)); });
const url = (s) => `http://127.0.0.1:${s.address().port}`;

const ENV_KEYS = ['WI_REAL_GATEWAY_URL', 'WI_REAL_PF_URL', 'WI_REAL_CLIENT_ID', 'WI_REAL_CLIENT_SECRET', 'POLARIS_LLM_BASE_URL', 'POLARIS_LLM_VIRTUAL_KEY', 'POLARIS_LLM_MODEL'];
const clearEnv = () => ENV_KEYS.forEach(k => delete process.env[k]);

// toolArgs: what the stub model asks the tool to do on its first turn.
async function withRealChat(toolArgs, fn) {
  const seen = { pf: [], gw: [], model: [] };
  const pf = await listen(async (req, res) => {
    const form = new URLSearchParams(await readBody(req));
    const token = fakeJwt({ iss: 'https://fake-pf.test', sub: 'pf-client', client_id: 'pf-client', act: { sub: 'agent-1' }, aud: form.get('audience'), scope: 'openid whoami:read' });
    seen.pf.push({ form: Object.fromEntries(form), token });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ access_token: token, token_type: 'Bearer' }));
  });
  const gw = await listen(async (req, res) => {
    const rpc = JSON.parse((await readBody(req)) || '{}');
    seen.gw.push({ url: req.url, auth: req.headers.authorization, rpc });
    res.writeHead(200, { 'content-type': 'text/event-stream', 'x-request-id': 'req-real-1' });
    res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { tools: [{ name: 'ListIndexTool' }, { name: 'CountTool' }] } })}\n\n`);
  });
  const model = await listen(async (req, res) => {
    const body = JSON.parse(await readBody(req));
    seen.model.push(body);
    const toolMsg = body.messages.find(m => m.role === 'tool');
    const message = toolMsg
      ? { role: 'assistant', content: 'The gateway answered.' }
      : { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'run_federated_flow', arguments: JSON.stringify(toolArgs) } }] };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: body.model, choices: [{ index: 0, message, finish_reason: toolMsg ? 'stop' : 'tool_calls' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  });
  Object.assign(process.env, {
    WI_REAL_GATEWAY_URL: url(gw), WI_REAL_PF_URL: url(pf), WI_REAL_CLIENT_ID: 'pf-client', WI_REAL_CLIENT_SECRET: 'fake-secret-DO-NOT-LEAK',
    POLARIS_LLM_BASE_URL: `${url(model)}/v1`, POLARIS_LLM_VIRTUAL_KEY: 'fake-virtual-key', POLARIS_LLM_MODEL: 'anthropic.Polaris.Model.Smart.Low',
  });
  const srv = await startVerified(async () => {
    const s = createApp().listen(0);
    await new Promise(r => s.once('listening', r));
    return s;
  });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = async (path, body) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, text: await r.text() };
  };
  try {
    assert.equal((await post('/api/mode', { source: 'real' })).status, 200);
    await fn({ post, seen });
  } finally {
    await post('/api/mode', { source: 'mock' });
    await stop(srv); await stop(pf); await stop(gw); await stop(model); clearEnv();
  }
}

test('real chat: the tool mints with the IdP and calls the real gateway door with that token', async () => {
  await withRealChat({}, async ({ post, seen }) => {
    const r = await post('/api/chat', { message: 'run the flow' });
    assert.equal(r.status, 200, r.text);
    const json = JSON.parse(r.text);
    assert.equal(json.mode, 'real');
    // the IdP was asked once, the gateway door got exactly that token with tools/list
    assert.equal(seen.pf.length, 1);
    assert.equal(seen.pf[0].form.grant_type, 'client_credentials');
    assert.equal(seen.gw.length, 1);
    assert.equal(seen.gw[0].url, '/lab-pftoken-full/mcp');
    assert.equal(seen.gw[0].auth, `Bearer ${seen.pf[0].token}`);
    assert.equal(seen.gw[0].rpc.method, 'tools/list');
    const run = json.steps[0].run;
    assert.equal(run.source, 'real');
    assert.equal(run.status, 200);
    assert.equal(run.requestId, 'req-real-1');
    assert.deepEqual(run.tools, ['ListIndexTool', 'CountTool']);
    assert.equal(run.claims.act.sub, 'agent-1');
    // the token never reaches the model or the page; the client secret never appears
    const toModel = JSON.stringify(seen.model);
    assert.ok(!toModel.includes(seen.pf[0].token), 'token sent to the model');
    assert.ok(!r.text.includes(seen.pf[0].token), 'token in the chat response');
    assert.ok(!toModel.includes('DO-NOT-LEAK') && !r.text.includes('DO-NOT-LEAK'), 'client secret leaked');
    // the Real system prompt, not the mock one
    assert.match(seen.model[0].messages[0].content, /REAL mode/);
  });
});

test('real chat: a mock-only case (AWS issuer) is refused with a reason and sends nothing', async () => {
  await withRealChat({ issuer: 'aws-sts' }, async ({ post, seen }) => {
    const r = await post('/api/chat', { message: 'mint with aws-sts' });
    assert.equal(r.status, 200, r.text);
    const json = JSON.parse(r.text);
    assert.equal(json.steps[0].labError, 'mock_only');
    assert.equal(seen.pf.length, 0);
    assert.equal(seen.gw.length, 0);
    const toolMsg = seen.model[1].messages.find(m => m.role === 'tool');
    assert.match(toolMsg.content, /mock-only/);
  });
});

const CFG = { ok: true, agentApp: 'lab-pftoken-full', idpName: 'PingFederate' };

test('runRealFederatedFlow: the direct door and the other-issuer fault are mock-only', async () => {
  for (const args of [{ path: 'direct' }, { corrupt: 'from-another-issuer' }, { issuer: 'aws-eks' }]) {
    await assert.rejects(runRealFederatedFlow(args, { config: () => CFG, mint: () => assert.fail('minted'), call: () => assert.fail('called') }), { code: 'mock_only' });
  }
});

test('runRealFederatedFlow: an incomplete connection names what is missing', async () => {
  await assert.rejects(runRealFederatedFlow({}, { config: () => ({ ok: false, missing: ['WI_REAL_PF_URL'], invalid: [] }) }), (e) => e.code === 'real_not_configured' && /WI_REAL_PF_URL/.test(e.message));
});

test('runRealFederatedFlow: an IdP refusal is a named error; a gateway refusal is data', async () => {
  const refused = Object.assign(new Error('PingFederate refused the token request (HTTP 401): invalid_client'), { code: 'idp_refused' });
  await assert.rejects(runRealFederatedFlow({}, { config: () => CFG, mint: async () => { throw refused; } }), { code: 'idp_refused' });
  const out = await runRealFederatedFlow({ corrupt: 'signature' }, {
    config: () => CFG,
    mint: async (cfg, o) => { assert.equal(o.corrupt, 'signature'); return { token: 't', claims: { sub: 's' } }; },
    call: async () => ({ status: 401, body: { error: 'token_not_found' }, stage: 'token_not_found', log: 'HTTP 401 from gw/lab-pftoken-full/mcp', requestId: 'r1' }),
  });
  assert.equal(out.status, 401);
  assert.equal(out.stage, 'token_not_found');
  assert.equal(out.tools, null);
});
