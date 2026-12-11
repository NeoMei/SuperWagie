# Environment

## Purpose

Environment variables the user gives OpenChamber for the processes it starts:
the managed OpenCode, Git, the terminal (and the project actions it runs),
worktree setup commands and `/api/fs/exec`. There are two layers:

- **user**: typed in Settings → General, for everything above;
- **project**: typed in Settings -> Projects, plus an optional environment
  command (`direnv export json`, `devenv print-dev-env --json`, a script of
  `export` lines) whose output adds variables. Only for Git, the terminal,
  project actions, setup commands, exec and the shell commands agents run in
  that project and its worktrees.

## Modules

- `variables.js`: pure helpers. The name rule (`isVariableName`), reading
  command output (`parseEnvironmentOutput`: devenv/nix JSON keeps only
  `exported` entries and drops the Nix build sandbox's HOME and temp
  directories; flat JSON from direnv; `NAME=value` lines; `env -0`), and
  `overlayEnvironment`, which puts PATH-like values in front of the inherited
  list and replaces everything else.
- `store.js`: `<dataDir>/environment.json`, mode 0600, written atomically and
  by one writer at a time in this process. A file that exists but cannot be
  read or parsed throws `EnvironmentStoreError`; it never reads as empty,
  because a write on top would erase every stored value. Patches: a string
  sets, `null` removes, an absent name stays.
- `runtime.js`: `createEnvironmentRuntime` decides what each spawn gets.
  `forDirectory(dir)` finds the project (a configured project containing the
  directory, or for a linked worktree the project at the same place in the
  primary checkout, read from the `.git` file without running Git) and layers
  user variables, command output, then project variables. `forOpenCode()`
  answers `opencode service set env` variables under the user variables.
  `applyToDirectory(dir, env)` is the overlay consumers call.
  `forAgentShell(dir)` answers command output and project variables only when
  the project's `agents` flag is on and enterprise mode is off; an agent shell
  command counts as a user action so it may run the environment command.
  `projectForDirectory(dir)` uses the same project rules and reads the
  configured project list afresh for Secret card consent.
- `agent-shell.js`: the project layer for agent shell commands. OpenCode's
  `shell` `create.before` hook runs before every shell command an agent or user
  starts in OpenCode and updates its environment. The managed plugin
  `openchamber-agent-shell-env` posts the command's working directory, the
  location directory for resolving relative paths, and the environment OpenCode
  built to `POST /api/openchamber/agent-shell-environment` using the agent tool
  callback address and token on the same machine, then applies the returned
  variable updates. The server overlays `forAgentShell` with
  `overlayEnvironment` so PATH-like entries stay ahead of inherited entries and
  answers only changed names. A command whose environment lacks PATH runs on
  another machine and receives nothing. `~` resolves to the home directory and
  relative directories resolve against the location directory. After an
  environment command finishes, `forAgentShell` re-reads the `agents` flag and
  enterprise mode before returning values. Any failure or timeout leaves the
  command environment untouched.
- `opencode-service-env.js`: reads `env` from `service.json` in OpenCode's
  global config directory (the stable channel's file only). Not a published
  OpenCode contract; anything unexpected reads as no variables.
- `routes.js`: `/api/environment` (user) and `/api/environment/projects/:id`
  (+ `/reload`). On the JSON-body allowlist in `opencode/core-routes.js`.

## Who receives what

| Process | Variables | Wired in |
|---|---|---|
| Managed OpenCode | service env, then user (none in enterprise mode) | `opencode/lifecycle.js` `getUserEnvironment` |
| Git commands in `git/service.js`, hooks included (push, pull and fetch run through `git/network-operations.js` with its own scrubbed environment and get none) | user, command output, project; minus the names simple-git refuses and the repository-location names | `git/service.js` `configureGitEnvironment` / `buildGitEnv(directory)` |
| Terminal, project actions | user, command output, project | `terminal/runtime.js` `environmentRuntime` |
| Worktree setup commands | same as Git | `git/service.js` `runWorktreeStartCommand` |
| `/api/fs/exec` | user, command output, project | `fs/routes.js` `environmentRuntime` |
| Shell commands in OpenCode | command output and project variables over OpenCode's command environment while the project's agent shell setting is on | `agent-shell.js` |

One managed OpenCode serves every project, so project variables never enter its
own process environment; each shell command receives them through the hook. MCP
servers, LSP servers and provider calls run in OpenCode's own process and get
no project variables. OpenChamber's own keys for OpenCode are applied after the
user's variables and win.

## Invariants

- **Values never leave the server.** Routes answer names and the command,
  never a value. Nothing logs a value, the command's stdout or its stderr; a
  failed run logs the project id and the reason only.
- **A spawn always goes ahead.** `forDirectory` never throws: a broken store,
  a failing command or a failed lookup applies what could be resolved and
  warns once per distinct message.
- **Failure is reported, not hidden.** A run that exits non-zero, times out
  (15 s), prints too much (4 MB) or prints nothing readable applies nothing
  from the command and is recorded for `projectStatus`, which Settings shows.
- **Only user actions run the command.** Work the user started (`refresh`):
  Git routes wrapped in `runAsUserAction` (commit, checkout, branch create,
  merge, rebase, cherry-pick, revert, worktree create, integrate), the
  terminal and project actions, exec other than cacheable Git reads, shell
  commands in OpenCode, and Reload in Settings. Reads the UI repeats on its own (Git status polling) use
  the kept result and never start a run, so an idle project costs nothing.
  The first user action in a checkout waits for the run; a result older than
  five minutes is used by the next user action while a fresh run happens in
  the background. Editing the project's settings drops what was kept, and a
  run that started before the edit is not kept.
- `refresh-scope.js`: the AsyncLocalStorage flag behind `runAsUserAction` /
  `isUserAction`, so the Git service needs no extra argument between route
  and spawn.
- **The command is personal.** It is read only from `environment.json`, never
  from the repository's shared `.openchamber/project.json`, so a cloned
  repository cannot make the server run anything. Who can set it: anyone
  signed in to the UI, the same people who can open a terminal.
- **Git keeps its protections.** Names simple-git refuses in an environment
  (EDITOR, PAGER, GIT_SSH_COMMAND, GIT_ASKPASS, GIT_CONFIG_*, ...) are left
  out of the Git overlay, or every Git command would fail. So are the
  repository-location variables (GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, ...):
  OpenChamber names the repository each command works on.
  `GIT_TERMINAL_PROMPT` stays `0`.
- **Enterprise mode** (`../enterprise-mode.js`): nothing from this module
  reaches OpenCode or an agent's shell command, since a variable can carry a
  provider key. Git, the terminal and exec still get the variables; they stay
  on this machine.

## Runtimes

| Runtime | Behavior |
|---|---|
| Web, hosted mobile, Capacitor | The server route; Settings sections render. |
| Electron | Same server, in process. |
| VS Code | No OpenChamber server: both Settings sections are hidden and nothing is applied to the processes the extension host starts. |
