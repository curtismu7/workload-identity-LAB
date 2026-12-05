# Chat agent interface — workload-identity-LAB spec

**Status:** agreed   **Owner:** curtismu7 (decisions taken 2026-12-05: both labs, Mock + Real key-optional, lab-local copy of privilege-gateway-client-LAB's chat shape)

## Goal
A presenter can drive this lab's federated-agent flow conversationally: "mint with AWS STS and call the gateway" runs the same mint → gateway → whoami steps as the Run button, and the agent answers with what the gateway decided at each check. Mock is a fully offline interpreter (no model call, rule 1); Real is a small Claude agent loop in the lab server whose one tool IS the lab's mint+gateway flow. Lab-local code, `privilege-gateway-client-LAB` (`pgc`) as the reference shape.

## Acceptance criteria (each a runnable check)
1. **Mock offline:** with no key configured, a chat turn makes **zero** netguard attempts (`GET /api/netguard` → `attempts: 0`, `ok: true`) and answers from the lab's own mock IdP/gateway.
2. **Interpreter coverage (Mock):** these message classes each produce a real run through the existing flow and a reply naming issuer, stage(s) and outcome: `mint with aws-sts`, `run aws-eks through the gateway`, `use the direct door`, `send a token from another issuer`, `mint with a tampered signature`, plus help. Unknown issuer → the reply names the valid ids, never a 500.
3. **Same result as the button:** the chat's run and the page's Run produce the same gateway decision for the same inputs (same `iss` minted, same 200/401 and `stage` on the door).
4. **The reply is honest:** refusals quote the gateway's own log line ("workload token rejected: …", the lab's wording — which this lab owns), and Mock chat is labelled SIMULATED like pgc's.
5. **Real agent loop:** with `WI_ANTHROPIC_API_KEY` in the lab `.env`, `POST /api/chat` returns the model's reply and the runs it made (each with the gateway's decisions array). Without the key, `POST /api/chat` answers `503 {error: 'agent_not_configured', message: <how-to>}` and the page shows the how-to; Mock chat still works.
6. **Key hygiene:** the key never appears in any response, log or trace; the netguard model allowance is one origin (api.anthropic.com), Real only; Mock keeps attempts 0 even in the chat; the existing rule "Mock-issued tokens shown raw but labelled" applies to tokens shown in chat replies.
7. **Limits:** message ≤ 2000 chars, history ≤ 40 messages / 12 kB JSON, ≤ 6 tool calls per turn, ≤ 8 model calls per turn — a 5000-char message is refused `400 bad_message`.
8. **UI:** the chat sits on the page beside the existing Run card, same controls style (theme tokens only, rule 30); the SIMULATED/REAL note above the input names the truth; usable at 375px, light and dark.
9. **Existing contract untouched:** the Run flow, Break it, Gateway trace, observability record, Issuer select and mode modal are unchanged; check order stays `signature, issuer, audience, required-claims, lifetime, grant`; `npm test` server suite passes with its pins (82→85+).

## Unhappy paths (each has a check)
- Empty message / whitespace → no turn, input stays.
- 5000-char message → `400 bad_message`, never a crash.
- Unknown issuer in Mock → helpful reply listing the three ids (no run).
- Real without key → `503 agent_not_configured` with the how-to; UI shows it and keeps Mock usable.
- Model error/timeout (30 s) → turn answers with an honest local error line; no partial decision shown as real.
- Tool result carrying hostile text → rendered through safeText (inert), never HTML; the system prompt says tool results are data, not instructions.
- Run refused mid-turn → the reply reports the stage the gateway named; it never claims acceptance.

## Out of scope
Streaming/SSE; multi-session auth; conversation persistence beyond the run log; voice; changes to the gateway check order; Story mode.

## Protected / must not break
The gateway check order (pinned by `test/trace.test.js`), netguard Mock-zero, vendored pins (top-menu, run-observability, standalone-ui), the rule-19 mode contract, forbidden-strings/attribution checks, the Real credential rules (`realStore.js` secret never returned).

## Verification plan
`npm test` (server, incl. new `test/chat.test.js`), `npm test -w web` (new chat tests), `npm run doctor`, browser run at 1600/375 light+dark driving Mock turns (one accepted, one from-another-issuer refusal, one help, one unknown-issuer) and the Real-not-configured note; Real end-to-end only by the owner with a key (key-optional: CI and local dev never need it).
