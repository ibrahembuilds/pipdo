/** How a provider is paid for. */
export type Billing = 'subscription' | 'per-token' | 'free' | 'local';

/** agent-cli: an official agent program we launch. chat-api: a direct HTTPS or localhost API. */
export type ProviderKind = 'agent-cli' | 'chat-api';

/**
 * What may happen to prompts sent to this provider.
 * may-train: free tiers that may log or train on prompts. Never send client data there.
 * on-device: nothing leaves the laptop.
 */
export type DataUse = 'standard' | 'may-train' | 'on-device';

export interface AskRequest {
  prompt: string;
  system?: string;
  /** Ask for a JSON object answer where the provider supports it. */
  json?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  /** Provider-reported cost. For subscription CLIs this is a list-price estimate, not a charge. */
  costUsd?: number;
}

export interface AskResult {
  providerId: string;
  model: string;
  text: string;
  ms: number;
  usage?: Usage;
}

export interface Availability {
  ok: boolean;
  detail: string;
}

export interface ProviderInfo {
  id: string;
  label: string;
  kind: ProviderKind;
  billing: Billing;
  dataUse: DataUse;
  leavesDevice: boolean;
  /** Model name, or 'default' when the provider chooses. */
  model: string;
}

export interface Provider extends ProviderInfo {
  available(): Promise<Availability>;
  ask(req: AskRequest): Promise<AskResult>;
}

export class ProviderError extends Error {
  providerId: string;
  detail?: string;

  constructor(providerId: string, message: string, detail?: string) {
    super(`[${providerId}] ${message}`);
    this.name = 'ProviderError';
    this.providerId = providerId;
    this.detail = detail;
  }
}
