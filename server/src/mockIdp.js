// Mock identity provider: the caller's "own platform" that vouches for the agent.
// Mirrors the PingFederate setup from the guide: client_credentials, audience =
// the agent app URL, act.sub + client_id required claims, scope claim.
// The Issuer choice picks whose token is minted (Ping, AWS STS, AWS EKS).
import { MOCK_ISSUER, MOCK_AUDIENCE, MOCK_AGENT_ID, MOCK_CLIENT_ID, signJwt } from './keys.js';
import { getIssuer, DEFAULT_ISSUER } from './issuers.js';

const VALID_SCOPES = ['openid', 'federated:read', 'federated:admin', 'whoami:read'];

// Flip chars in the MIDDLE of the signature: base64url trailing chars carry
// padding bits, so flipping only the last char can decode to the same bytes.
export function corruptSignature(token) {
  const parts = token.split('.');
  const sig = parts[2];
  const mid = Math.floor(sig.length / 2);
  const flip = c => (c === 'A' ? 'B' : 'A');
  parts[2] = sig.slice(0, mid - 1) + flip(sig[mid - 1]) + flip(sig[mid]) + sig.slice(mid + 1);
  return parts.join('.');
}

export function mintToken({ scope, resource, corrupt, issuerId } = {}) {
  // "from another issuer": the door expects the named issuer's token, but the IdP mints with
  // another registered issuer's shape (AWS STS when Ping is expected). It fails the gateway's
  // issuer check — exactly what happens when the wrong platform's token is presented.
  let def = getIssuer(issuerId || DEFAULT_ISSUER) || getIssuer(DEFAULT_ISSUER);
  if (corrupt === 'from-another-issuer') {
    const other = def.id === 'ping' ? getIssuer('aws-sts') : getIssuer('ping');
    def = { ...other, aud: def.aud }; // the audience stays the door's, so the failure is at issuer, not audience
  }
  const claims = {
    iss: def.issuer,
    aud: resource || def.aud,
    sub: def.sub,
    ...def.claims(),
    scope: (scope || 'openid federated:read whoami:read').split(' ').filter(Boolean),
  };
  let token = signJwt(claims, def.kid, def.id);
  if (corrupt === 'signature') token = corruptSignature(token);
  return { token, claims };
}

export function decodeUnsafe(token) {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString());
    return { ok: true, payload };
  } catch { return { ok: false }; }
}

export const idpMeta = { issuer: MOCK_ISSUER, audience: MOCK_AUDIENCE, validScopes: VALID_SCOPES, clientId: MOCK_CLIENT_ID, agentId: MOCK_AGENT_ID };
