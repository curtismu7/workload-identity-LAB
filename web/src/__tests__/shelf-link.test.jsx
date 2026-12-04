// The header's Shelf link back to the Demo Shelf (owner, 2026-12-03): TopMenu's shelf prop asks this lab's GET /api/shelf, which answers from SHELF_URL.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
vi.mock('../components/Diagram.jsx', () => ({ default: () => null })); // the header test does not need the flow diagram (ReactFlow wants ResizeObserver)
import App from '../App.jsx';

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const stub = (shelf) => vi.stubGlobal('fetch', vi.fn(async (url) => {
  if (String(url) === '/api/shelf') return ok(shelf);
  if (String(url).includes('/api/info')) return ok({ source: 'mock', realAvailable: false, idp: {}, gateway: {}, simulated: true });
  if (String(url).includes('/api/runs')) return ok({ runs: [] });
  return ok({});
}));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Shelf link in the header', () => {
  it('shows once and opens the Demo Shelf from /api/shelf', async () => {
    stub({ shelfUrl: 'https://shelf.example:8443/demo-shelf' });
    render(<App />);
    const link = await screen.findByTestId('shelf-link');
    expect(link).toHaveAttribute('href', 'https://shelf.example:8443/demo-shelf');
    expect(link).toHaveAttribute('target', '_blank');
    expect(screen.getAllByTestId('shelf-link')).toHaveLength(1);
    expect(fetch.mock.calls.filter(([u]) => String(u) === '/api/shelf').some(([, init]) => init?.credentials === 'same-origin')).toBe(true);
  });

  it('without a shelf URL there is no link, never a broken one', async () => {
    stub({ shelfUrl: null });
    render(<App />);
    await screen.findByTestId('top-menu');
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('shelf-link')).toBeNull();
  });
});
