// Calls to the Rust side. Every API call comes back as a CallRecord, which the console shows.
import { invoke } from "@tauri-apps/api/core";

export interface CallRecord {
  id: number;
  time: string;
  method: string;
  path: string;
  url: string;
  headers: [string, string][];
  body: any;
  dry_run: boolean;
  charged: boolean;
  status: number | null;
  duration_ms: number | null;
  response_text: string | null;
  response_json: any;
  error: string | null;
  log_errors: string[];
}

export interface Config {
  path: string;
  save_path: string;
  key_set: boolean;
  key_masked: string;
  imei: string;
  url: string;
  expires_ddmmyyyy: string;
  command_log: string;
  call_log: string;
  searched: string[];
}

type Listener = (r: CallRecord) => void;
const listeners: Listener[] = [];
export function onCall(f: Listener) { listeners.push(f); }

async function call(args: {
  method: "GET" | "POST"; path: string; params?: [string, string][]; body?: any;
  dry_run?: boolean; confirmed?: boolean; timeout_s?: number;
}): Promise<CallRecord> {
  const rec = await invoke<CallRecord>("api_call", { args });
  listeners.forEach((f) => f(rec));
  return rec;
}

/** A free read. */
export function get(path: string, params: Record<string, string> = {}, timeout_s?: number) {
  return call({ method: "GET", path, params: Object.entries(params), timeout_s });
}

/** A charged command; confirmed must come from the user. */
export function post(path: string, body: any, opts: { dry_run?: boolean; confirmed?: boolean } = {}) {
  return call({ method: "POST", path, body, ...opts });
}

export const configGet = () => invoke<Config>("config_get");
export const configSet = (update: { key?: string; imei: string; url: string; expires_ddmmyyyy: string }) =>
  invoke<Config>("config_set", { update });
export const commandsRead = () => invoke<any[]>("commands_read");
