// Type declarations for bridge.js — see that file for behavior notes.
// Kept by hand (the .js is the runtime source of truth, bundled into
// widget HTML by scripts/build-widgets.mjs); update both together.

// The subset of the MCP Apps HostCapabilities (ui/initialize result) we read.
export interface HostCapabilities {
  message?: object;
  updateModelContext?: object;
  [key: string]: unknown;
}

export interface OpenAIGlobal {
  sendFollowUpMessage?: (args: { prompt: string }) => unknown;
  callTool?: (name: string, args?: Record<string, unknown>) => unknown;
  openExternal?: (args: { href: string }) => unknown;
  notifyIntrinsicHeight?: (height: number) => unknown;
  toolOutput?: unknown;
  theme?: string;
  safeArea?: { insets?: { top?: number; right?: number; bottom?: number; left?: number } };
  [key: string]: unknown;
}

export interface HostContext {
  theme?: string;
  styles?: { variables?: Record<string, unknown> };
  safeAreaInsets?: { top?: number; right?: number; bottom?: number; left?: number };
  [key: string]: unknown;
}

export interface BridgeCapabilities {
  message: boolean;
  updateModelContext: boolean;
}

export function detectCapabilities(
  hostCapabilities: HostCapabilities | null | undefined,
  openaiGlobal: OpenAIGlobal | null | undefined,
): BridgeCapabilities;

export function isTrustedMessageSource(eventSource: unknown, parentWindow: unknown): boolean;

export function isSafeLinkUrl(url: unknown): boolean;

export function applyHostContext(
  context: HostContext | null | undefined,
  targetDoc?: {
    documentElement: {
      dataset: Record<string, string | undefined>;
      style: { colorScheme: string; setProperty(name: string, value: string): void };
    };
  } | null,
): void;

export declare const INITIALIZE_PARAMS: Readonly<{
  protocolVersion: string;
  appCapabilities: Record<string, unknown>;
  appInfo: { name: string; version: string };
}>;
