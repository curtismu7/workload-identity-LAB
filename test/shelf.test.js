import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/src/app.js';
import { stop, startVerified } from './test-helpers.js';

// The header's Shelf link (owner, 2026-12-03): GET /api/shelf answers the Demo Shelf URL from SHELF_URL, and null when unset.
async function withServer(env, fn) {
  const srv = await startVerified(async () => {
    const s = createApp({ env }).listen(0);
    await new Promise(r => s.once('listening', r));
    return s;
  });
  try { await fn(`http://127.0.0.1:${srv.address().port}`); } finally { await stop(srv); }
}

test('GET /api/shelf answers SHELF_URL (trailing slash trimmed), and null when unset', async () => {
  await withServer({ SHELF_URL: 'https://shelf.example:8443/demo-shelf/' }, async base => {
    const r = await fetch(base + '/api/shelf');
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { shelfUrl: 'https://shelf.example:8443/demo-shelf' });
  });
  await withServer({}, async base => {
    assert.deepEqual(await (await fetch(base + '/api/shelf')).json(), { shelfUrl: null });
  });
});
