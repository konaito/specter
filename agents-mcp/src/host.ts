// エージェントのホスト。Specter の分割とツリーは共有し、セッションの見つけ方と起動だけを分ける。

export const PERMISSION_MODES = ["default", "acceptEdits", "plan", "auto", "bypassPermissions"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];
export type HostKind = "claude" | "grok";

export type SessionInfo = {
  host: HostKind;
  pid: number;
  sessionId: string;
  cwd: string;
  name?: string;
  status?: string;
  updatedAt?: number;
  statusUpdatedAt?: number;
  startedAt?: number;
};

export type TranscriptSummary = {
  path: string | null;
  lines: string[];
  lastAt?: string;
  turns: number;
};

export function isPermissionMode(s: string): s is PermissionMode {
  return (PERMISSION_MODES as readonly string[]).includes(s);
}
