// Rulebook: zero real outbound calls in mock; self-test. Real mode may call
// only the configured gateway + IdP hosts. Each attempt is tagged with the mode it happened in,
// so a Real run never counts against the Mock zero-outbound proof.
import dns from 'node:dns';
import { AsyncLocalStorage } from 'node:async_hooks';
import { getMode } from './mode.js';
// An outbound call can carry its own tag, so a one-off Real call (the connection check) is labelled Real
// without flipping the process-wide mode that every other request reads.
const tagStore = new AsyncLocalStorage();
export const runTagged = (mode, fn) => tagStore.run(mode, fn);
const attempts = [];
const origLookup = dns.lookup;
export function install() {
  dns.lookup = function patched(host, ...rest) {
    // A bind address (0.0.0.0/localhost/127.x) is not an outbound call.
    const isBind = ['0.0.0.0', 'localhost', '::1'].includes(host) || /^127\./.test(String(host));
    if (!isBind && !grace.get(host)) attempts.push({ host, at: Date.now(), mode: tagStore.getStore() ?? getMode() });
    return origLookup.call(dns, host, ...rest);
  };
}
export function report() { return attempts.slice(); }
export function assertMockZeroOutbound() {
  const n = attempts.filter(a => a.mode === 'mock').length;
  return { attempts: n, ok: n === 0 };
}
// Allow one host for one request (Real's model call): increment a grace counter, return a release.
// A host on the grace list is not recorded as an attempt while the counter is above zero.
const grace = new Map();
export function allowHost(host) {
  grace.set(host, (grace.get(host) || 0) + 1);
  return () => { const n = (grace.get(host) || 1) - 1; if (n <= 0) grace.delete(host); else grace.set(host, n); };
}
