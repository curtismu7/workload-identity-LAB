// The chat panel: sends to /api/chat, renders the agent's reply with the door's status chip and
// decisions count, shows the honest SIMULATED/REAL note, and never breaks on a failed call.
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import ChatPanel from "../ChatPanel.jsx";

const CHAT_META = { mode: "mock", agent: { configured: false, model: null, reason: "Set WI_ANTHROPIC_API_KEY …" }, limits: { messageChars: 2000 } };
const CHAT_OK = {
  mode: "mock",
  reply: 'The gateway refused it at the issuer check: "workload token rejected: issuer mismatch"',
  run: { issuer: "ping", expectedIssuer: "ping", path: "gateway", status: 401, stage: "issuer", log: "workload token rejected: issuer mismatch", decisions: [{ id: "signature", outcome: "pass" }, { id: "issuer", outcome: "fail" }], claims: {} },
};

beforeEach(() => {
  globalThis.fetch = vi.fn(async (url) => {
    const u = String(url);
    if (u.includes("/api/chat/meta")) return { ok: true, status: 200, json: async () => CHAT_META };
    if (u.includes("/api/chat")) return { ok: true, status: 200, json: async () => CHAT_OK };
    throw new Error(`unexpected fetch ${u}`);
  });
});
afterEach(() => { vi.restoreAllMocks(); });

describe("ChatPanel (workload-identity)", () => {
  test("renders the SIMULATED note and the starter prompts when empty", async () => {
    render(<ChatPanel mode="mock" />);
    expect(await screen.findByTestId("chat-note")).toHaveTextContent(/SIMULATED agent\. No model is called/);
    expect(screen.getAllByTestId("chat-starter").length).toBe(4);
  });

  test("a sent message runs a turn and shows the reply with the door's status, stage and check count", async () => {
    render(<ChatPanel mode="mock" />);
    fireEvent.change(await screen.findByTestId("chat-input"), { target: { value: "send a token from another issuer" } });
    fireEvent.click(screen.getByTestId("chat-send"));
    await waitFor(() => expect(screen.getAllByTestId("chat-msg-agent").length).toBe(1));
    expect(screen.getByTestId("chat-run")).toHaveTextContent("401 issuer");
    expect(screen.getByTestId("chat-run")).toHaveTextContent("1/2 checks passed");
    expect(screen.getByTestId("chat-log")).toHaveTextContent(/workload token rejected: issuer mismatch/);
  });

  test("Real mode: the note says REAL and, when the key is missing, the how-to is shown", async () => {
    render(<ChatPanel mode="real" />);
    expect(await screen.findByTestId("chat-note")).toHaveTextContent(/REAL agent/);
    expect(await screen.findByTestId("chat-real-off")).toHaveTextContent(/WI_ANTHROPIC_API_KEY/);
  });

  test("a failed chat call shows the server's message as an agent error, and the panel keeps working", async () => {
    globalThis.fetch = vi.fn(async (url, init) => {
      const u = String(url);
      if (u.includes("/api/chat") && init?.method === "POST") return { ok: false, status: 503, json: async () => ({ error: "agent_not_configured", message: "Set WI_ANTHROPIC_API_KEY …" }) };
      if (u.includes("/api/chat/meta")) return { ok: true, status: 200, json: async () => CHAT_META };
      throw new Error(`unexpected fetch ${u}`);
    });
    render(<ChatPanel mode="mock" />);
    fireEvent.change(await screen.findByTestId("chat-input"), { target: { value: "mint with ping" } });
    fireEvent.click(screen.getByTestId("chat-send"));
    await waitFor(() => expect(screen.getAllByTestId("chat-msg-agent").length).toBe(1));
    expect(screen.getByTestId("chat-log")).toHaveTextContent(/Set WI_ANTHROPIC_API_KEY/);
    fireEvent.change(screen.getByTestId("chat-input"), { target: { value: "mint with ping again" } });
    expect(screen.getByTestId("chat-send").disabled).toBe(false);
  });
});
