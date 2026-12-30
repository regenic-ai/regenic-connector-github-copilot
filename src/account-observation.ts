import { matchesAccount } from "./identity";
import { getActiveActivation } from "./activation";
import { createCopilotClient } from "./sdk";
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
        return [{ kind, unlimited: snapshot.isUnlimitedEntitlement,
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
