export interface SetupResult {
  platform: string;
  config_path: string;
  status: "created" | "updated" | "already_configured";
  note?: string;
}

export interface InstallRulesResult {
  path: string;
  action: "created" | "updated" | "skipped" | "force-updated" | "error";
  warning?: string;
  error?: string;
}

export interface SetupOptions {
  hooks?: boolean;
  rules?: boolean;
  force?: boolean;
  /** Install the shared post-commit hook when editor hooks are enabled. */
  gitHooks?: boolean;
  /** Select shared-daemon HTTP (true) or stdio (false). Omit to keep Codex's existing transport. */
  http?: boolean;
  /**
   * Project directory to pin into the daemon URL. Defaults to the CWD.
   * An HTTP entry is per-project by construction — see `daemonHttpUrl`.
   */
  cwd?: string | null;
  /**
   * Write the client config into the PROJECT rather than the user's home.
   *
   * Only meaningful with `http`, and it is what makes the shared daemon usable at all for a client
   * whose MCP config is otherwise global. One URL carries one directory, so a single global entry
   * cannot describe two projects — measured consequence on this machine: Claude Code, which stores
   * MCP config per project, had 114 projects on the daemon while Codex, which has only
   * ~/.codex/config.toml, ran 36 stdio processes.
   */
  projectScope?: boolean;
  /**
   * Which client this entry is for — written into the daemon URL as `?client=`.
   *
   * One daemon serves every client on the machine, and they need different tool lists: a
   * frozen-list host must be handed everything up front, while Claude Code stops using CodeSift
   * when it is. Without this the daemon cannot tell them apart.
   */
  client?: string;
  /**
   * Daemon host. Defaults to 127.0.0.1 (a local daemon). Point it at a shared
   * instance to have several machines served by one process — the reason
   * stateless serving exists.
   */
  host?: string;
  /**
   * Bearer token for a remote daemon. The server refuses a routable bind
   * without one, so a remote setup needs it.
   */
  token?: string;
  /** Shared-daemon port; defaults to 7077. */
  port?: number;
  /** URL scheme for the daemon endpoint. Defaults to http (correct for loopback). */
  scheme?: "http" | "https";
  /**
   * Acknowledge that a plaintext link to a NON-loopback daemon is already encrypted below HTTP
   * (tailnet, VPN, SSH tunnel). Without it, writing a bearer token onto such a URL is refused —
   * the code cannot tell a tailnet address from a public one, so the operator has to say so.
   */
  insecureTransport?: boolean;
}
