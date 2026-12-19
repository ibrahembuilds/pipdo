import type { ProviderInfo } from './types.ts';

/** A workspace's data policy. It is checked before anything is sent to a provider. */
export interface Policy {
  /** local-only: nothing may leave the laptop. approved-cloud: listed cloud providers are allowed. */
  mode: 'local-only' | 'approved-cloud';
  /** Allow providers billed per token (OpenRouter paid models, Gemini paid, API keys). */
  allowPaid: boolean;
  /** Allow free tiers that may log or train on prompts. Keep false for client workspaces. */
  allowMayTrain: boolean;
  /** If set, only these provider ids may be used. */
  allowedProviders?: string[];
  /** Max calls per provider per day for subscription CLIs, to stay within ordinary individual use. */
  subscriptionDailyCap?: number;
}

export const CLIENT_DEFAULT_POLICY: Policy = {
  mode: 'approved-cloud',
  allowPaid: false,
  allowMayTrain: false,
  subscriptionDailyCap: 60,
};

export function checkPolicy(p: ProviderInfo, policy: Policy): { ok: true } | { ok: false; reason: string } {
  if (policy.allowedProviders && !policy.allowedProviders.includes(p.id)) {
    return { ok: false, reason: 'not in this workspace\'s allowed providers' };
  }
  if (policy.mode === 'local-only' && p.leavesDevice) {
    return { ok: false, reason: 'workspace is local-only and this provider sends data off the laptop' };
  }
  if (!policy.allowPaid && p.billing === 'per-token') {
    return { ok: false, reason: 'paid per token and this workspace does not allow paid calls' };
  }
  if (!policy.allowMayTrain && p.dataUse === 'may-train') {
    return { ok: false, reason: 'free tier that may train on prompts; not allowed for this workspace' };
  }
  return { ok: true };
}
