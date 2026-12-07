// The chat route: POST /api/chat. Mock mode answers from the offline interpreter (chatMock.js);
// Real mode runs the shared agent loop (chatAgent.js, vendored from AI-DEMO-Standalone shared/chat-agent)
// with this lab's one tool in its Real form (chatTool.js REAL_TOOL: the saved IdP connection mints, the real
// gateway door checks, as the Run button's Real flow does): Polaris through the Privilege gateway when POLARIS_LLM_BASE_URL
// and POLARIS_LLM_VIRTUAL_KEY are set, else Anthropic with WI_ANTHROPIC_API_KEY, both from the lab's own
// .env. The mode shown is the mode that runs: the chat follows the header toggle.
import { mockTurn, CHAT_LIMITS } from './chatMock.js';
import { agentConfig, turn as agentTurn, AgentError } from './chatAgent.js';
import { REAL_TOOL, REAL_SYSTEM } from './chatTool.js';
import { allowHost } from './netguard.js';

const ENV_PREFIX = 'WI';

export function mountChat(app, { getMode, env = process.env } = {}) {
  app.get('/api/chat/meta', (req, res) => {
    const cfg = agentConfig(env, { envPrefix: ENV_PREFIX });
    res.json({ mode: getMode?.() ?? 'mock', agent: { configured: cfg.configured, model: cfg.configured ? cfg.model : null, provider: cfg.configured ? cfg.provider : null, reason: cfg.configured ? null : cfg.reason }, limits: { messageChars: CHAT_LIMITS.messageChars } });
  });

  app.post('/api/chat', async (req, res) => {
    const b = req.body ?? {};
    if ((getMode?.() ?? 'mock') !== 'real') {
      const out = mockTurn({ message: b.message, history: b.history });
      if (out.error) return res.status(out.error.status).json({ error: out.error.code, message: out.error.message });
      return res.json({ mode: 'mock', reply: out.reply, ...(out.run ? { run: out.run } : {}) });
    }
    const cfg = agentConfig(env, { envPrefix: ENV_PREFIX });
    if (!cfg.configured) return res.status(503).json({ error: 'agent_not_configured', message: cfg.reason });
    let modelCalls = 0;
    const count = (n) => { modelCalls += n; };
    // The one model origin (the gateway host for Polaris, api.anthropic.com otherwise), allowed for
    // the duration of the turn (Real only). The netguard watches every DNS lookup in the process, so
    // global fetch is the netguard's fetch here.
    const release = allowHost(new URL(cfg.origin).hostname);
    try {
      const out = await agentTurn({ message: b.message, history: b.history }, { env, envPrefix: ENV_PREFIX, runTool: REAL_TOOL, system: REAL_SYSTEM, fetchImpl: fetch, modelCallCounter: count });
      res.json({ mode: 'real', reply: out.reply, steps: out.steps, ...(out.stopped ? { stopped: out.stopped } : {}) });
    } catch (e) {
      if (e instanceof AgentError) return res.status(e.status).json({ error: e.code, message: e.message });
      throw e;
    } finally {
      release();
    }
  });
}
