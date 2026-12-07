# Real branch for the chat tool spec

**Status:** built   **Owner:** Curtis Muir

## Goal
In Real mode the chat's one tool (`run_federated_flow`) runs the same Real flow as the Run button: the saved PingFederate connection mints the agent's token, and the real Privilege gateway door (`WI_REAL_AGENT_APP`) checks it. Before this change, Real chat used a real model but the tool still ran the in-process mock flow.

## Acceptance criteria
1. Real mode, a complete connection: one chat turn sends a `client_credentials` request to the configured IdP, then `tools/list` to `<gateway>/<agentApp>/mcp` with `Bearer <the minted token>`. The tool result says `source: "real"` and carries the gateway's status, log line, request id and tool names (test: stub IdP, stub gateway, stub Polaris).
2. The token never reaches the model or the response: the tool result carries the decoded claims only.
3. `corrupt: "signature"` and `"wrong-audience"` work in Real (`mintRealToken` already does them).
4. Mock mode is unchanged: the offline interpreter, zero outbound calls.
5. If the Real branch is removed, test 1 fails (the stub IdP and gateway see nothing).

## Unhappy paths
- Issuer other than `ping` (the AWS issuers), `path: "direct"`, or `corrupt: "from-another-issuer"`: refused with a named reason (these are mock-only, as on the page); nothing is sent.
- Connection incomplete: refused with the lab's own `realHowTo` text (409 shape), nothing sent.
- IdP refuses, times out or is unreachable: the named error from `mintRealToken` / `callUpstream`, reported as a lab refusal (no 500).
- Gateway refuses (401/403): returned as data (status, stage, detail), the same as the Run button shows.

## Out of scope
Recording chat runs in the run log; the direct door in Real.

## Protected
The shared `chatAgent.js` (vendored, unchanged); the Mock chat; the Run button's Real flow (reused, not changed).

## Verification
`npm test` (stubbed upstreams); then one live Real chat on the owner's machine with the saved connection.
