import { matchesAccount } from "./identity";
import { getActiveActivation } from "./activation";
import { bounded, createCopilotClient, stopClient } from "./sdk";
import type { ConnectorInstallation } from "@regenic/connector-contract";

/** The SDK uses the active installation's logged-in account. */
export async function observeCopilotAccount(installation: ConnectorInstallation) {
  const activation = getActiveActivation(installation);
  if (!activation || activation.stopping || !activation.settings.execution_enabled) {
    return { authorization: "unknown" as const, quotas: [] };
  }
  const client = await createCopilotClient(activation.paths);
  try {
    await client.start();
    const auth = await client.getAuthStatus();
    if (!auth.isAuthenticated) return { authorization: "unauthenticated" as const, quotas: [] };
    if (!matchesAccount(activation.settings.account, auth)) {
      return { authorization: "unknown" as const, quotas: [] };
    }
    try {
      const result = await client.rpc.account.getQuota({});
      const quotas = Object.entries(result.quotaSnapshots).flatMap(([kind, snapshot]) => {
        if (!snapshot || !/^[a-zA-Z0-9_.-]{1,80}$/.test(kind)) return [];
        const percent = snapshot.remainingPercentage;
        const counts = requestCounts(snapshot);
        return [{ kind, ...counts, unlimited: snapshot.isUnlimitedEntitlement,
          remaining_percent: Number.isFinite(percent) && percent >= 0 && percent <= 100 ? percent : null,
          ...(snapshot.resetDate ? { reset_at: snapshot.resetDate } : {}) }];
      });
      return { authorization: "authenticated" as const, quotas };
    } catch {
      return { authorization: "authenticated" as const, quotas: [] };
    }
  } finally {
    await client.stop();
  }
}

function requestCounts(snapshot: { entitlementRequests: number; usedRequests: number }) {
  const { entitlementRequests: limit, usedRequests: used } = snapshot;
  if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(used) || limit < 0 || used < 0) return undefined;
  return { limit, remaining: Math.max(0, limit - used), unit: "requests" };
}

/** Estimate included requests only. Do not assume that overage is authorized. */
export async function copilotInferenceCapacity(installation: ConnectorInstallation, model: string) {
  const unknown = { access: "unknown" as const, requests: null };
  const denied = { access: "denied" as const, requests: null };
  const activation = getActiveActivation(installation);
  if (!activation?.settings.execution_enabled) return unknown;
  const client = await createCopilotClient(activation.paths);
  try {
    return await bounded((async () => {
      await client.start();
      const auth = await client.getAuthStatus();
      if (!matchesAccount(activation.settings.account, auth)) return denied;
      const info = (await client.listModels()).find(item => item.id === model);
      if (!info || info.policy?.state === "disabled") return denied;
      if (info.policy?.state !== "enabled") return unknown;
      const multiplier = info.billing?.multiplier;
      const allowed = { access: "allowed" as const, requests: null };
      const result = await client.rpc.account.getQuota({}).catch(() => undefined);
      const premium = result?.quotaSnapshots.premium_interactions;
      if (!premium) return allowed;
      if (premium.isUnlimitedEntitlement === true) return { access: "allowed" as const, requests: "unlimited" as const };
      const counts = requestCounts(premium);
      if (!counts) return allowed;
      if (!multiplier || !Number.isFinite(multiplier) || multiplier < 0) {
        return counts.remaining === 0 ? { ...allowed, requests: 0 } : allowed;
      }
      // Only count whole model requests. Percentages cannot establish a request count.
      return {
        access: "allowed" as const,
        requests: Math.floor(counts.remaining / multiplier),
        meter: { unit: "premium_interactions", remaining: counts.remaining, rate: multiplier, per: "request" as const },
      };
    })(), 8_000);
  } catch {
    return unknown;
  } finally {
    await stopClient(client);
  }
}
