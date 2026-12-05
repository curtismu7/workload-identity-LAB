// The Mock issuers the lab can mint a token as. One entry per issuer: the Ping one equals the
// constants in keys.js exactly and stays the default; the two AWS shapes follow AWS's own
// documentation (see the source on each entry). All hosts are .invalid / .example stand-ins.
// One RSA-2048 key per issuer lives in keys.js; a minted token is always labelled mock in the UI.
export const ISSUERS = [
  {
    id: 'ping',
    name: 'Ping (mock PingFederate)',
    issuer: 'https://idp.workload-lab.invalid',
    aud: 'https://gateway.workload-lab.invalid/federated-agent/mcp',
    sub: 'demo-agent-1',
    claims: () => ({ client_id: 'demo-agent-1', act: { sub: 'demo-agent-1' } }),
    kid: 'mock-key-1',
    source: 'Mock PingFederate shape, as set up in the gateway workload-identity guide.',
  },
  {
    id: 'aws-sts',
    name: 'AWS IAM outbound identity federation',
    issuer: 'https://sts-issuer.aws-account-1.invalid',
    aud: 'https://gateway.workload-lab.invalid/federated-agent/mcp',
    sub: 'arn:aws:iam::111122223333:role/orders-agent',
    claims: () => ({ 'https://sts.amazonaws.com/': { principal_id: 'arn:aws:iam::111122223333:role/orders-agent' } }),
    kid: 'aws-sts-key-1',
    source: 'AWS IAM GetOutboundWebIdentityFederationInfo / GetWebIdentityToken (type AWSIdentity): sub is the role ARN the SubjectMode selects; tags become claims under the sts.amazonaws.com namespace.',
  },
  {
    id: 'aws-eks',
    name: 'AWS EKS service account (IRSA)',
    issuer: 'https://oidc.eks.region-1.invalid/id/EXAMPLE0CLUSTER0ID',
    aud: 'https://gateway.workload-lab.invalid/federated-agent/mcp',
    sub: 'system:serviceaccount:agents:orders-agent',
    claims: () => ({}),
    kid: 'aws-eks-key-1',
    source: 'AWS EKS cross-account access: the cluster\'s OIDC issuer issues the pod\'s service-account token; sub is system:serviceaccount:<namespace>:<service account>.',
  },
];

// Dynamic claims (scope, act) are filled at mint time; aud may be overridden by the request.
export const DYNAMIC = ['ping'];

export const ISSUER_IDS = ISSUERS.map(i => i.id);
export const DEFAULT_ISSUER = 'ping';
export const isIssuerId = (v) => ISSUER_IDS.includes(v);
export const getIssuer = (id) => ISSUERS.find(i => i.id === id) || null;
// The issuer whose constants keys.js holds: its entry must equal them exactly (pinned by a test).
export const PING = getIssuer('ping');

// What the page's console-map shows per issuer. No secret exists: these are public config values.
export const issuerSummaries = () => ISSUERS.map(i => ({
  id: i.id,
  name: i.name,
  issuer: i.issuer,
  jwksUrl: `/api/idp/jwks?issuer=${i.id}`,
  audience: i.aud,
  requiredClaims: i.id === 'ping' ? { 'act.sub': 'demo-agent-1', client_id: 'demo-agent-1' } : { sub: i.sub },
  source: i.source,
}));
