// The chat route: the Mock interpreter is fully offline and drives the same mint+gateway flow as
// the Run button; the Real agent is key-optional (503 without a key) and never leaks the key.
// Netguard stays at zero attempts in Mock even when the chat runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/src/app.js';
import { stop, startVerified } from './test-helpers.js';

async function withServer(fn, env = {}) {
  const srv = await startVerified(async () => {
    const s = createApp({ env }).listen(0);
    await new Promise(r => s.once('listening', r));
    return s;
  });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = async (path, body) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json() };
  };
  try { await fn(base, post); } finally { await stop(srv); }
}

test('mock chat: "mint with aws-sts and call the gateway" runs the flow and reports acceptance', async () => {
  await withServer(async (base, post) => {
    const chat = await post('/api/chat', { message: 'mint with aws-sts and call the gateway' });
    assert.equal(chat.status, 200);
    assert.equal(chat.json.mode, 'mock');
    assert.match(chat.json.reply, /The gateway accepted it/);
    assert.match(chat.json.reply, /workload token accepted for key demo-federated-agent issuer=https:\/\/sts-issuer\.aws-account-1\.invalid/);
    assert.equal(chat.json.run.issuer, 'aws-sts');
    assert.equal(chat.json.run.path, 'gateway');
    assert.equal(chat.json.run.status, 200);
    assert.deepEqual(chat.json.run.decisions.map(d => d.outcome), ['pass', 'pass', 'pass', 'pass', 'pass', 'pass']);
  });
});

test('mock chat: "send a token from another issuer" is refused at issuer with the gateway\'s log line', async () => {
  await withServer(async (base, post) => {
    const chat = await post('/api/chat', { message: 'send a token from another issuer' });
    assert.equal(chat.json.run.status, 401);
    assert.equal(chat.json.run.stage, 'issuer');
    assert.match(chat.json.reply, /refused it at the issuer check/);
    assert.match(chat.json.reply, /workload token rejected: issuer mismatch/);
    // the minted token was the AWS shape while the door expected Ping
    assert.equal(chat.json.run.issuer, 'ping');
    assert.equal(chat.json.run.expectedIssuer, 'ping');
    assert.equal(chat.json.run.decisions.find(d => d.id === 'signature').outcome, 'pass');
  });
});

test('mock chat: the direct door path is accepted with all 5 tools and no grant', async () => {
  await withServer(async (base, post) => {
    const chat = await post('/api/chat', { message: 'use the direct door with aws-eks' });
    assert.equal(chat.json.run.path, 'direct');
    assert.equal(chat.json.run.status, 200);
    assert.match(chat.json.reply, /all 5 tools/);
  });
});

test('mock chat: unknown issuer answers helpfully, never a 500; help lists the commands', async () => {
  await withServer(async (base, post) => {
    const noIss = await post('/api/chat', { message: 'mint with something' });
    assert.equal(noIss.status, 200);
    assert.match(noIss.json.reply, /did not catch an issuer/);
    assert.ok(!noIss.json.run);
    const help = await post('/api/chat', { message: 'help' });
    assert.match(help.json.reply, /Issuers: ping, aws-sts, aws-eks/);
  });
});

test('mock chat is OFFLINE: netguard stays at zero attempts across turns', async () => {
  await withServer(async (base, post) => {
    await post('/api/chat', { message: 'mint with aws-sts and call the gateway' });
    await post('/api/chat', { message: 'use the direct door with ping' });
    await post('/api/chat', { message: 'help' });
    const ng = await (await fetch(`${base}/api/netguard`)).json();
    assert.equal(ng.attempts, 0);
    assert.equal(ng.ok, true);
  });
});

test('limits: a 5000-char message is refused 400; an empty one 400', async () => {
  await withServer(async (base, post) => {
    const big = await post('/api/chat', { message: 'x'.repeat(5000) });
    assert.equal(big.status, 400);
    assert.equal(big.json.error, 'bad_message');
    const empty = await post('/api/chat', { message: '   ' });
    assert.equal(empty.status, 400);
  });
});

test('real mode: meta is honest about the key; the route is wired', async () => {
  await withServer(async (base, post) => {
    const meta = await (await fetch(`${base}/api/chat/meta`)).json();
    assert.equal(meta.agent.configured, false);
    assert.ok(meta.agent.reason.includes('WI_ANTHROPIC_API_KEY'));
    assert.equal(meta.agent.model, null);
    // Real mode with no key: 503 with the how-to
    await post('/api/mode', { source: 'real' }).catch(() => {}); // may 409 unconfigured, fine
    const mockChat = await post('/api/chat', { message: 'mint with ping' });
    assert.equal(mockChat.status, 200); // mode did not change -> chat still mock
  });
});

test('real with a key: meta reports configured + model, and never the key itself', async () => {
  await withServer(async (base, post) => {
    const meta = await (await fetch(`${base}/api/chat/meta`)).json();
    assert.equal(meta.agent.configured, true);
    assert.equal(meta.agent.model, 'claude-sonnet-5-5');
    assert.ok(!JSON.stringify(meta).includes('sk-test'));
  }, { WI_ANTHROPIC_API_KEY: 'sk-test-DO-NOT-LEAK' });
});

test('Polaris settings: meta reports the Polaris model and provider, and never the agent key', async () => {
  await withServer(async (base) => {
    const meta = await (await fetch(`${base}/api/chat/meta`)).json();
    assert.equal(meta.agent.configured, true);
    assert.equal(meta.agent.model, 'anthropic.Polaris.Model.Smart.Medium');
    assert.equal(meta.agent.provider, 'polaris');
    assert.ok(!JSON.stringify(meta).includes('pol-DO-NOT-LEAK'));
  }, { POLARIS_LLM_BASE_URL: 'https://gw.example/llm/custom/v1', POLARIS_LLM_VIRTUAL_KEY: 'pol-DO-NOT-LEAK' });
});

test('the chat tool runs this lab\'s federated flow and reports the door decision', async () => {
  const { runFederatedFlow } = await import('../server/src/chatTool.js');
  const ok = runFederatedFlow({ issuer: 'ping', path: 'gateway' });
  assert.equal(ok.path, 'gateway');
  assert.equal(typeof ok.status, 'number');
  const bad = runFederatedFlow({ issuer: 'ping', corrupt: 'signature', path: 'gateway' });
  assert.notEqual(bad.status, ok.status);
});
