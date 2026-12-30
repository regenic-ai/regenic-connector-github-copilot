import { createHash } from "node:crypto";
import type { NewConnectorInstallation } from "@regenic/connector-contract";
import type { OwnedSession } from "./store";
import { SOURCE } from "./constants";

export function accountName(value: unknown): string {
  if (value === undefined || value === "") return "";
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9.-]*\/[a-z0-9][a-z0-9_-]*$/i.test(value.trim())) {
    throw new Error("Use host/login for the Copilot account.");
  }
  return value.trim().toLowerCase();
}

export function accountBinding({ config }: NewConnectorInstallation): string | null {
  const account = accountName(config.account);
  return account ? createHash("sha256")
    .update(JSON.stringify([account, config.copilot_home]))
    .digest("hex") : null;
}

export function matchesAccount(expected: string, auth: {
  isAuthenticated: boolean; host?: string; login?: string;
}): boolean {
  if (!auth.isAuthenticated) return false;
  if (!expected) return true;
  if (!auth.host || !auth.login) return false;
  const host = auth.host.toLowerCase().replace(/^https:\/\//, "").replace(/\/$/, "");
  return expected === host + "/" + auth.login.toLowerCase();
}

function prefix(id: string): string {
  return "~profile~" + encodeURIComponent(id).replace(/~/g, "%7E") + "~";
}

export function nativeSession(row: NewConnectorInstallation, target: string): string | undefined {
  const scope = accountBinding(row) ? prefix(row.id) : "";
  if (!target.startsWith(scope)) return undefined;
  const id = target.slice(scope.length);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
    ? id : undefined;
}

export function sessionTarget(entry: OwnedSession): string {
  return (entry.binding ? prefix(entry.installationId) : "") + entry.sessionId;
}

export function actorId(target: string, role: "user" | "assistant" | "tool"): string {
  const scope = target.slice(0, target.lastIndexOf("~") + 1);
  return scope + "github-copilot-cli:" + role;
}

export function runThread(entry: OwnedSession): string {
  return entry.binding ? SOURCE + ":" + sessionTarget(entry) : entry.sessionId;
}
