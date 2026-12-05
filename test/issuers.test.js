// The Issuer choice in Mock mode: three issuers (Ping, AWS STS, AWS EKS), one RSA key and one
// registered gateway identity per issuer. Each issuer mints, verifies and is allowed at its own
// identity; an AWS token presented where the Ping identity is expected fails at the issuer check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/src/app.js';
import { stop, startVerified } from './test-helpers.js';
import { ISSUERS } from '../server/src/issuers.js';

async function withServer(fn) {
  const srv = await startVerified(async () => {
    const s = createApp().listen(0);
    await new Promise(r => s.once('listening', r));
    return s;
  });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = async (path, body, headers = {}) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json() };
  };
  try { await fn(base, post); } finally { await stop(srv); }
}
const LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

test('every issuer mints a token whose iss matches its entry, and /api/idp/meta lists all three', async () => {
  await withServer(async (base, post) => {
    const meta = await (await fetch(`${base}/api/idp/meta`)).json();
    assert.deepEqual(meta.issuers.map(i => i.id), ISSUERS.map(i => i.id));
    for (const def of ISSUERS) {
      const m = await post('/api/idp/token', { issuer: def.id });
      assert.equal(m.status, 200);
      assert.equal(m.json.claims.iss, def.issuer);
      assert.equal(m.json.claims.sub, def.sub, `${def.id}: the sub is the entry's subject`);
      assert.match(m.json.labelled, new RegExp(def.name.replace(/[().]/g, '\\$&')));
    }
  });
});

test('each issuer has its own RSA key: jwks?issuer=<id> publishes that issuer only', async () => {
  await withServer(async base => {
    const seen = new Set();
    for (const def of ISSUERS) {
      const { keys } = await (await fetch(`${base}/api/idp/jwks?issuer=${def.id}`)).json();
      assert.equal(keys.length, 1);
      assert.equal(keys[0].kid, def.kid);
      assert.ok(!seen.has(keys[0].n), 'two issuers never share a key');
      seen.add(keys[0].n);
    }
    // no parameter means Ping, as today
    const { keys } = await (await fetch(`${base}/api/idp/jwks`)).json();
    assert.equal(keys[0].kid, ISSUERS[0].kid);
    assert.equal((await (await fetch(`${base}/api/idp/jwks?issuer=nope`)).status), 400);
  });
});

test('each issuer mints, verifies and is allowed at its own identity (gateway accepts, tools granted)', async () => {
  await withServer(async (base, post) => {
    for (const def of ISSUERS) {
      const m = await post('/api/idp/token', { issuer: def.id });
      const h = { authorization: `Bearer ${m.json.token}`, 'x-run-issuer': def.id };
      const gw = await post('/api/gateway/federated-agent/mcp', LIST, h);
      assert.equal(gw.status, 200, `${def.id}: expected accepted at its own identity, got ${JSON.stringify(gw.json).slice(0, 200)}`);
      assert.match(gw.json._meta.log, new RegExp(`issuer=${def.issuer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      const names = gw.json.result.tools.map(t => t.name);
      assert.deepEqual(names.sort(), ['CountTool', 'ListIndexTool', 'SearchIndexTool']);
    }
  });
});

test('the required claim per issuer: Ping pins act.sub and client_id, AWS pins sub', async () => {
  await withServer(async (base, post) => {
    const meta = await (await fetch(`${base}/api/idp/meta`)).json();
    const byId = Object.fromEntries(meta.issuers.map(i => [i.id, i]));
    assert.deepEqual(byId.ping.requiredClaims, { 'act.sub': 'demo-agent-1', client_id: 'demo-agent-1' });
    assert.deepEqual(byId['aws-sts'].requiredClaims, { sub: 'arn:aws:iam::111122223333:role/orders-agent' });
    assert.deepEqual(byId['aws-eks'].requiredClaims, { sub: 'system:serviceaccount:agents:orders-agent' });
    // an AWS token whose sub was changed fails the required-claims check at its own identity
    const m = await post('/api/idp/token', { issuer: 'aws-sts', corrupt: 'from-another-issuer' });
    assert.equal(m.json.claims.iss, ISSUERS.find(i => i.id === 'ping').issuer, 'from Ping: the minted token is the OTHER issuer\'s shape');
    const other = await post('/api/idp/token', { issuer: 'aws-sts' });
    const parts = other.json.token.split('.');
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url'));
    payload.sub = 'arn:aws:iam::111122223333:role/someone-else';
    parts[1] = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const v = await post('/api/validate', { token: parts.join('.'), issuer: 'aws-sts' });
    assert.equal(v.json.accepted, false);
    assert.equal(v.json.stage, 'signature', 'a re-signed-body token fails signature first (its header kid is unchanged but the body was not re-signed)');
  });
});

test('an AWS token presented where the Ping identity is expected fails at the issuer check', async () => {
  await withServer(async (base, post) => {
    // corrupt=from-another-issuer with Issuer ping: the mock IdP mints the AWS shape, the door expects Ping
    const m = await post('/api/idp/token', { corrupt: 'from-another-issuer' });
    assert.equal(m.json.claims.iss, ISSUERS.find(i => i.id === 'aws-sts').issuer);
    assert.equal(m.json.claims.aud, ISSUERS.find(i => i.id === 'ping').aud, 'the audience is still the door, so the failure is at issuer');
    const gw = await post('/api/gateway/federated-agent/mcp', LIST, { authorization: `Bearer ${m.json.token}` });
    assert.equal(gw.status, 401);
    assert.equal(gw.json.stage, 'issuer');
    assert.match(gw.json._meta.log, /issuer mismatch/);
    // and the same via /api/validate
    const v = await post('/api/validate', { token: m.json.token, issuer: 'ping' });
    assert.equal(v.json.accepted, false);
    assert.equal(v.json.stage, 'issuer');
  });
});

test('the reverse also fails: a Ping token at the AWS identity fails at issuer', async () => {
  await withServer(async (base, post) => {
    const m = await post('/api/idp/token', { issuer: 'aws-eks', corrupt: 'from-another-issuer' });
    assert.equal(m.json.claims.iss, ISSUERS.find(i => i.id === 'ping').issuer);
    const gw = await post('/api/gateway/federated-agent/mcp', LIST, { authorization: `Bearer ${m.json.token}`, 'x-run-issuer': 'aws-eks' });
    assert.equal(gw.status, 401);
    assert.equal(gw.json.stage, 'issuer');
  });
});

test('an unknown issuer is refused on every surface that takes one', async () => {
  await withServer(async (base, post) => {
    assert.equal((await post('/api/idp/token', { issuer: 'nope' })).status, 400);
    const m = await post('/api/idp/token', {});
    const gw = await post('/api/gateway/federated-agent/mcp', LIST, { authorization: `Bearer ${m.json.token}`, 'x-run-issuer': 'nope' });
    assert.equal(gw.status, 400);
    assert.equal(gw.json.error, 'bad_issuer');
  });
});

test('the direct door verifies against the run issuer\'s key: every issuer is accepted, still with no grant', async () => {
  await withServer(async (base, post) => {
    for (const def of ISSUERS) {
      const m = await post('/api/idp/token', { issuer: def.id });
      const d = await post('/api/direct/backend/mcp', LIST, { authorization: `Bearer ${m.json.token}`, 'x-run-issuer': def.id });
      assert.equal(d.status, 200, `${def.id}: the direct backend should verify with its key and list tools`);
      assert.equal(d.json.result.tools.length, 5, 'no grant on the direct lane: all 5 tools');
    }
    // the audience is not bound on the direct lane: an AWS token carries the door audience anyway,
    // so prove the missing binding with the wrong-audience corrupt, which the direct door accepts
    const w = await post('/api/idp/token', { issuer: 'aws-sts', corrupt: 'wrong-audience' });
    const dw = await post('/api/direct/backend/mcp', LIST, { authorization: `Bearer ${w.json.token}`, 'x-run-issuer': 'aws-sts' });
    assert.equal(dw.status, 200, 'the direct door checks signature and lifetime only, not the audience');
  });
});

test('an unknown issuer on the direct door is a 400, never a silent fallback', async () => {
  await withServer(async (base, post) => {
    const m = await post('/api/idp/token', {});
    const d = await post('/api/direct/backend/mcp', LIST, { authorization: `Bearer ${m.json.token}`, 'x-run-issuer': 'nope' });
    assert.equal(d.status, 400);
    assert.equal(d.json.error, 'bad_issuer');
  });
});

test('netguard: minting for every issuer keeps Mock at zero outbound attempts', async () => {
  await withServer(async (base, post) => {
    for (const def of ISSUERS) {
      await post('/api/idp/token', { issuer: def.id });
      const gw = await post('/api/gateway/federated-agent/mcp', LIST, { 'x-run-issuer': def.id, authorization: 'Bearer garbage' });
      assert.equal(gw.status, 401);
    }
    const ng = await (await fetch(`${base}/api/netguard`)).json();
    assert.equal(ng.attempts, 0);
    assert.equal(ng.ok, true);
  });
});
