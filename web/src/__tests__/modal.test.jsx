// The Real-or-mock modal: MOCK or REAL with this lab's own line, held until /api/info answers (and never shown if it fails), and back on a mode switch.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent, act } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import App, { modeLines } from '../App.jsx';

const mockJson = (status, body) => ({ status, json: async () => body });
const REAL_INFO = { source: 'real', realAvailable: true, real: { pfHost: 'pf.example.com', gatewayHost: 'gw.example.com', scopes: 'openid whoami:read' }, simulated: false };
const MOCK_INFO = { source: 'mock', realAvailable: false, simulated: true };
let info;
beforeEach(() => {
  info = MOCK_INFO;
  global.fetch = vi.fn((url, init) => {
    const u = String(url);
    if (u.includes('/api/info')) return Promise.resolve(mockJson(200, info));
    if (u.includes('/api/runs')) return Promise.resolve(mockJson(200, { runs: [] }));
    if (u.includes('/api/mode')) { info = JSON.parse(init.body).source === 'real' ? REAL_INFO : MOCK_INFO; return Promise.resolve(mockJson(200, { source: info.source })); }
    if (u.includes('/api/diagrams/')) return Promise.resolve(mockJson(200, { id: 'workload-identity-flow', title: 't', lede: 'l', groups: {}, nodes: [{ id: 'a', group: 'agent', label: 'Agent' }], edges: [] }));
    return Promise.resolve(mockJson(200, {}));
  });
});
afterEach(() => cleanup());

describe('Real-or-mock modal', () => {
  it('Mock: says MOCK with the lab facts (in-process mocks, no real system called by Mock runs, tokens labelled, the connection-check exception) and Got it closes it', async () => {
    render(<App />);
    const modal = await screen.findByTestId('mode-modal');
    expect(modal).toHaveAttribute('data-mode', 'mock');
    expect(modal.textContent).toMatch(/^MOCK/);
    expect(modal).toHaveTextContent('The IdP, gateway and MCP backend are in-process mocks and the tokens are mock-issued and labelled, so Mock runs call no real system.');
    // POST /api/real/connect calls the real PingFederate whatever the mode, so the Mock line names it
    expect(modal).toHaveTextContent("The one exception is the connection check on the Real button's form, which sends the client ID and secret you enter to that PingFederate when you submit it.");
    fireEvent.click(screen.getByTestId('mode-modal-ok'));
    expect(screen.queryByTestId('mode-modal')).toBeNull();
  });

  it('Real on load: says REAL and names the real hosts and that the browser never gets the full secret', async () => {
    info = REAL_INFO;
    render(<App />);
    const modal = await screen.findByTestId('mode-modal');
    expect(modal).toHaveAttribute('data-mode', 'real');
    expect(modal.textContent).toMatch(/^REAL/);
    expect(modal).toHaveTextContent('The token is minted by pf.example.com and every gateway call goes to the Privilege gateway at gw.example.com.');
    expect(modal).toHaveTextContent('the browser never gets the full client secret');
    // What stays simulated in Real: the Direct path is mock-only (the server answers 409), and the gateway's per-check breakdown is inferred
    expect(modal).toHaveTextContent('The Direct path is mock-only');
    expect(modal).toHaveTextContent("the gateway's checks are inferred from its replies, not read from its logs");
  });

  it('shows nothing until /api/info answers, then the right mode (a Real lab never flashes MOCK)', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const base = global.fetch.getMockImplementation();
    info = REAL_INFO;
    global.fetch.mockImplementation(async (url, init) => { if (String(url).includes('/api/info')) await gate; return base(url, init); });
    render(<App />);
    await screen.findByRole('heading', { name: /federated agents/i });
    expect(screen.queryByTestId('mode-modal')).toBeNull();
    release();
    expect((await screen.findByTestId('mode-modal')).getAttribute('data-mode')).toBe('real');
  });

  it('shows nothing when /api/info fails (no source): never a MOCK label for a mode that is not known', async () => {
    const base = global.fetch.getMockImplementation();
    global.fetch.mockImplementation(async (url, init) => (String(url).includes('/api/info') ? mockJson(500, {}) : base(url, init)));
    render(<App />);
    await screen.findByRole('heading', { name: /federated agents/i });
    await waitFor(() => expect(global.fetch.mock.calls.some(([u]) => String(u).includes('/api/info'))).toBe(true));
    await act(async () => {}); // let the failed answer render
    expect(screen.queryByTestId('mode-modal')).toBeNull();
  });

  it('a dismissed MOCK stays closed for the session; switching to Real shows REAL', async () => {
    // The shared TopMenu only calls onChange when Real is offered; surface that availability
    // up front so the click reaches the mode endpoint (the lab remains in Mock until clicked).
    info = { ...MOCK_INFO, realAvailable: true };
    render(<App />);
    fireEvent.click(await screen.findByTestId('mode-modal-ok'));
    expect(screen.queryByTestId('mode-modal')).toBeNull();
    fireEvent.click(await screen.findByTestId('mode-real'));
    await waitFor(() => expect(screen.getByTestId('mode-modal')).toHaveAttribute('data-mode', 'real'));
    expect(screen.getByTestId('mode-modal')).toHaveTextContent(/pf\.example\.com.*gw\.example\.com/);
  });

  it('switching to Real shows REAL only once /api/info has answered: never REAL with the fallback host text', async () => {
    info = { ...MOCK_INFO, realAvailable: true };
    render(<App />);
    fireEvent.click(await screen.findByTestId('mode-modal-ok'));
    let release;
    const gate = new Promise((r) => { release = r; });
    const base = global.fetch.getMockImplementation();
    global.fetch.mockImplementation(async (url, init) => {
      const out = base(url, init); // /api/mode flips the mock's info to Real here
      if (String(url).includes('/api/info')) await gate;
      return out;
    });
    fireEvent.click(await screen.findByTestId('mode-real'));
    await waitFor(() => expect(global.fetch.mock.calls.filter(([u]) => String(u).includes('/api/info')).length).toBeGreaterThan(1));
    await act(async () => {});
    expect(screen.queryByTestId('mode-modal')).toBeNull();
    release();
    const modal = await screen.findByTestId('mode-modal');
    expect(modal).toHaveAttribute('data-mode', 'real');
    expect(modal).toHaveTextContent(/pf\.example\.com.*gw\.example\.com/);
  });

  it('with no host in /api/info the REAL line still reads true (falls back to PingFederate and the configured host)', () => {
    expect(modeLines(null).real).toBe('The token is minted by PingFederate and every gateway call goes to the Privilege gateway at the configured host. The Direct path is mock-only, the gateway\'s checks are inferred from its replies, not read from its logs, and the browser never gets the full client secret.');
  });

  it('no simulation banner in either mode; no .sim-banner paragraph carries the simulation text', async () => {
    for (const i of [MOCK_INFO, REAL_INFO]) {
      info = i;
      render(<App />);
      await screen.findByTestId('mode-modal');
      expect(screen.queryByTestId('sim-banner')).toBeNull();
      expect(document.querySelector('main .sim-banner')).toBeNull();
      expect(document.querySelector('main').textContent).not.toMatch(/SIMULATED —|REAL — the token/);
      cleanup(); sessionStorage.clear();
    }
  });
});
