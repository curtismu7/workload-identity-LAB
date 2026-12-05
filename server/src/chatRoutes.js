// The chat route: POST /api/chat. Mock mode answers from the offline interpreter (chatMock.js);
// Real mode runs the Claude agent loop (chatAgent.js), which needs WI_ANTHROPIC_API_KEY in the
// lab's own .env. The mode shown is the mode that runs: the chat follows the header toggle.
import { mockTurn, CHAT_LIMITS } from './chatMock.js';
import { agentConfig, turn as agentTurn, AgentError } from './chatAgent.js';
import { allowHost } from './netguard.js';

const MODEL_HOST = 'api.anthropic.com';

export function mountChat(app, { getMode, env = process.env } = {}) {
  app.get('/api/chat/meta', (req, res) => {
    const cfg = agentConfig(env);
    res.json({ mode: getMode?.() ?? 'mock', agent: { configured: cfg.configured, model: cfg.configured ? cfg.model : null, reason: cfg.configured ? null : cfg.reason }, limits: { messageChars: CHAT_LIMITS.messageChars } });
  });

  app.post('/api/chat', async (req, res) => {
    const b = req.body ?? {};
    if ((getMode?.() ?? 'mock') !== 'real') {
      const out = mockTurn({ message: b.message, history: b.history });
      if (out.error) return res.status(out.error.status).json({ error: out.error.code, message: out.error.message });
      return res.json({ mode: 'mock', reply: out.reply, ...(out.run ? { run: out.run } : {}) });
    }
    const cfg = agentConfig(env);
    if (!cfg.configured) return res.status(503).json({ error: 'agent_not_configured', message: cfg.reason });
    let modelCalls = 0;
    const count = (n) => { modelCalls += n; };
    // The one model origin, allowed for the duration of the turn (Real only).
    const release = allowHost(MODEL_HOST);
    try {
      const out = await agentTurn({ message: b.message, history: b.history }, { env, modelCallCounter: count });
      res.json({ mode: 'real', reply: out.reply, steps: out.steps, ...(out.stopped ? { stopped: out.stopped } : {}) });
    } catch (e) {
      if (e instanceof AgentError) return res.status(e.status).json({ error: e.code, message: e.message });
      throw e;
    } finally {
      release();
    }
  });
}
