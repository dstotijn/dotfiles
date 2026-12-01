# dotfiles

Config managment via [chezmoi](https://www.chezmoi.io/).

## Installation

### macOS

1. Install Homebrew:

```
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
```

2. Install chezmoi and apply:

```
sh -c "$(curl -fsLS get.chezmoi.io/lb)" -- init --apply dstotijn
```

### Linux (Debian-based)

```
sh -c "$(curl -fsLS get.chezmoi.io/lb)" -- init --apply dstotijn
```

The Linux install script handles apt packages, tool installers, and setting fish as the default shell.

## Chezmoi Conventions

- Files prefixed with `dot_` map to dotfiles (e.g., `dot_gitconfig` → `~/.gitconfig`)
- Files under `dot_config/` map to `~/.config/`
- `.tmpl` suffix means the file is a Go template rendered by chezmoi
- `run_onchange_` scripts execute when their template-hashed content changes
- `.chezmoiignore` excludes files from being applied to the target directory
- `.chezmoiremove` lists targets chezmoi should delete, for retiring a file that was once managed
- Dot-prefixed entries in the source root (e.g. `.gitignore`, `.AGENTS.local.md`) are never applied as targets; chezmoi reserves that namespace for itself

## Common Commands

```bash
chezmoi apply              # Apply changes to home directory
chezmoi diff               # Preview what would change
chezmoi edit <file>        # Edit a managed file (opens source in $EDITOR)
chezmoi add <file>         # Add a new file to be managed
chezmoi cd                 # Open shell in source directory
```

## Key Components

| Component | Source Path | Purpose |
|-----------|------------|---------|
| Brewfile | `Brewfile` | Homebrew packages, casks, and taps |
| Fish shell | `dot_config/fish/config.fish.tmpl` | Shell config, abbreviations, tool integrations (OS-conditional) |
| Neovim | `dot_config/nvim/` | AstroNvim v4+ with Lazy.nvim, Catppuccin Mocha theme |
| AeroSpace | `dot_config/aerospace/aerospace.toml` | Tiling window manager with semantic workspaces |
| Ghostty | `dot_config/ghostty/config`, `private_dot_terminfo/` | Terminal config using CommitMono Nerd Font; installs `xterm-ghostty` terminfo for Linux SSH hosts |
| Herdr | `dot_config/herdr/config.toml`, `dot_config/mise/config.toml` | Agent terminal multiplexer, installed at a pinned version through mise |
| Git | `dot_gitconfig.tmpl` | SSH signing, neovim editor (templated home dir paths) |
| Starship | `dot_config/starship.toml` | Minimal prompt configuration |
| Mise | `dot_config/mise/config.toml` | Runtime/tool version manager (Bun, Go, Node, Python, npm packages) |
| Worktrunk | `dot_config/worktrunk/config.toml`, `dot_config/fish/{functions,completions}/private_wt.fish` | Git worktrees under each repository's `.worktrees/` directory |
| AI agent instructions | `dot_config/AGENTS.md.tmpl` | Shared global instructions, symlinked into Claude Code, Codex, and opencode |
| Agent commands | `dot_local/agent-bin/`, `dot_zprofile`, `dot_bash_profile` | Commands only coding agents run, first on their `PATH`; `op` shows a Herdr notification naming the agent and its reason before a 1Password prompt |
| Hindsight | `dot_config/hindsight/`, `dot_local/bin/executable_hindsight-up` | Agent memory server in Docker (slim API plus pgvector), with OpenRouter for every model call; `hindsight-up` reads the key from 1Password and starts it. Only the `global` bank's manifest lives here; a repository opts into its own bank with `git config hindsight.bank <bank>`, which the SessionStart hook reads. The CLI comes from mise |
| OMP extensions | `dot_omp/private_agent/private_extensions/wtx.ts` | `/wtx` coordinates Worktrunk checkouts, Herdr workspaces, OMP relocation, and reverse cleanup |
| VoiceInk | `.chezmoitemplates/voiceink/preferences.json`, `dot_local/bin/executable_voiceink-prefs` | Dictation modes, keyboard shortcuts and a few settings, written to VoiceInk's preferences on apply |

## AI Agent Instructions

`dot_config/AGENTS.md.tmpl` renders to `~/.config/AGENTS.md`, which five harnesses read through symlinks:

| Target | Source path |
|--------|-------------|
| `~/.claude/CLAUDE.md` | `dot_claude/symlink_CLAUDE.md.tmpl` |
| `~/.codex/AGENTS.md` | `dot_codex/symlink_AGENTS.md.tmpl` |
| `~/.config/opencode/AGENTS.md` | `dot_config/opencode/symlink_AGENTS.md.tmpl` |
| `~/.omp/agent/AGENTS.md` | `dot_omp/private_agent/symlink_AGENTS.md.tmpl` |
| `~/.pi/agent/AGENTS.md` | `dot_pi/agent/symlink_AGENTS.md.tmpl` |

### Browser automation

All five harnesses use [Browse](https://github.com/anomalyco/browse) with the extension in
ungoogled Chromium. Skillshare distributes its skill to every harness and registers the
`browse` MCP server in Claude Code, Codex, and OpenCode. OMP and Pi use the same backend
through the `browse` CLI. `opencode-browser` is an alias used by the upstream skill.

On macOS, `run_onchange_after_03_browse.sh.tmpl` builds the source revision pinned by the
`anomalyco/browse` entry in `dot_config/skillshare/metadata-seed.json`, using mise-managed
Bun and Node. The CLI and skill share that pin. The launcher keeps foreground access off,
uses the current browser window, and shows the agent cursor. Tabs are grouped per session.
Pairing codes and browser tokens stay outside the repository.

After applying on a new machine:

1. In ungoogled Chromium, open `chrome://extensions` and enable Developer mode.
2. Choose **Load unpacked**, then `~/.local/share/browse/current/dist`. The bundled code
   pairs the extension automatically for an hour after setup. If it expires, run
   `browse pair` and enter its code in the extension's options.
3. Run `browse doctor` and restart the harness sessions.

Update the `anomalyco/browse` pin through the [Skillshare pin workflow](#skillshare-pins)
while harness sessions are closed. Apply, then use **Load unpacked** with the current
folder again: Chromium remembers the resolved revision path, so reloading the old folder
alone does not select the new build. Run `browse relay restart` and restart the harnesses.

Claude in Chrome is disabled by the user-config modifier and Fish launcher, with its
tools denied in Claude Code's settings. OMP's built-in browser is disabled, and the
agent-browser skill is excluded globally. The shared instructions prefer same-tab
navigation because popup links can bring Chromium forward on macOS.

To hide Chromium's debugging banner, fully quit Chromium with **⌘Q**, then run
`chromium` or open `~/Applications/Chromium Browse.app`. You can drag that launcher
from Finder into the Dock for future launches. Both start `/Applications/Chromium.app`
with `--silent-debugger-extension-api`, which suppresses debugging banners for all
extensions. The flag takes effect only at browser startup; launching the original
Chromium app after quitting does not preserve it. Applying these dotfiles does not
restart Chromium.

### Peer consultation

Skillshare installs the shared `peer-consult` skill from
`dstotijn/agent-skills/skills/peer-consult`; `dot_config/skillshare/metadata-seed.json`
records that dependency. It defines the discussion workflow, not the transport.

Dotfiles manage the transport skills directly:

| Peer harness | Source path |
|--------------|-------------|
| Codex | `dot_claude/skills/codex-peer-transport/` |
| Claude Code | `dot_codex/skills/claude-peer-transport/` |

The shared agent instructions route user-requested consultations through these
skills, including from OMP, Pi, and OpenCode. Each peer runs interactively in its
own Herdr tab, in the driver's current workspace and directory, without changing
focus. Follow-up rounds reuse the same live session. The driver reads the reply
through `herdr agent read`, makes the decision, and closes its peer tab when done.
Outside a Herdr-managed pane, consultation stops rather than silently using a
headless process, tmux, or a native subagent.

Codex uses a read-only sandbox with approvals disabled, built-in app connectors
disabled, and each configured MCP server disabled explicitly. Its transport builds
native options as a Fish argument list, not a quoted flag bundle, and checks
Herdr's returned `argv` before submitting the brief. Claude uses a read/search-only
tool allowlist with MCP and Chrome disabled; it cannot run shell commands or tests,
so the driver performs runtime checks. The old acpx runners and stream renderers
are retired, and `.chezmoiremove` removes their installed script directories.

### HUD steering in Pi

The optional Pi adapter routes HUD actions to a live, explicitly linked Pi
session. Steering uses Pi's extension API (including in its normal TUI); it
never types into the editor. Rex is used only for the focus action.

1. Start `node ~/.pi/agent/hud-bridge/adapter.mjs` in a terminal. The default
   socket is `~/.local/state/hud-agent/adapter.sock`. The adapter creates its
   own private directory and removes its socket on normal shutdown.
2. In the Pi session you want to steer, run `/hud-link <matter-id>` using the
   exact ID from `hud show`. The Pi status changes to `linked` on registration.
   Use `/hud-unlink` to stop receiving requests. The link is stored in the Pi
   session history, so a saved session reconnects on resume. A fork must link
   explicitly. If two live sessions link the same matter, the adapter refuses
   to choose between them.
3. Start an adapter-capable `hud tui` with
   `env HUD_AGENT_SOCKET="$HOME/.local/state/hud-agent/adapter.sock" hud tui`
   (or use the absolute path to the HUD binary). Press `s` to steer, or Enter
   to focus. For focus, the agent must run in Rex, and the Rex Mac client
   needs Remote Control enabled. If there are multiple clients, set
   `REX_CLIENT` when starting the adapter to choose one.

For a custom socket path, set the same `HUD_AGENT_SOCKET` for the adapter, the
Pi sessions, and HUD. Its parent directory must be private and owned by you:
any process with access to this socket can steer a linked session. A successful
steer means the live Pi session handed the message to Pi, not that the model
acted on it. The adapter does not store or automatically retry messages. Saved
HUD answers and the inbox feed are independent of this integration.

#### Forward saved HUD decisions to Pi

Launch the orchestrator Pi session with `HUD_DB` set to the absolute path of
its dashboard database (`HUD_BIN` is optional). After the session has saved a
conversation, run `/hud-watch` to pick up new HUD answers and state changes.
Use `/hud-watch <event-id>` to start after a known cursor instead. This is
useful when handing off from another watcher. Use only one orchestrator for
the live database.

The watcher forwards events attributed to `david` between Pi runs. It resumes
with the same saved Pi session and reads anything that arrived while Pi was
offline. The transcript records what was delivered, not whether Pi acted on
it. Closing a matter is still a status update, not a command to stop its
worker. `/hud-watch off` disables watching for that session.

#### Orchestrator layout in Rex

Run `orchestrator-rex --after <event-id> [--handoff <file>]` from the directory
where the orchestrator should work. It opens a Rex session with Pi on the left
and HUD on the right. Pi uses `claude-code/claude-opus-5-5` at high thinking
and starts watching HUD automatically. Other Pi sessions keep their own model
settings and do not watch HUD by default. On reopening, the launcher uses the
same saved Pi session and the watcher resumes from its own receipt.

For a live cutover, wait for the Claude feeder to finish its turn, then run
`inbox-agent route-pi`. The feeder stays on Claude and queues its summaries
until Pi is available. Stop the old orchestrator and pass its last HUD cursor
to `--after`. The launcher refuses to start while the named Claude orchestrator
is still running. Start the HUD adapter first and set `HUD_BIN` to a
socket-capable build. To roll back, stop Pi and use `inbox-agent route-claude`;
already queued Pi summaries remain in `~/.local/state/inbox/pi-outbox/`.

#### Pi inbox feeder

`inbox-agent use-pi` stops the old Claude feeder after its current turn and
preserves the source cursors and both outboxes. In Pi mode the LaunchAgent
checks once a minute and starts the watcher as a hidden Rex pane in the
**Orchestrator** session. The watcher runs inside Rex for iCloud diary access.
After a server restart, recovery waits for Rex and that session to be available;
it does not start either one. The detached pane's logs remain available through
`rex block ls -s Orchestrator` and `rex capture -s Orchestrator -b <block-id>`.
`inbox-agent smoke-test` tests inference and the restricted tools without reading
sources or changing cursors.

The watcher starts a bounded Pi RPC run only when there is a new batch, using
Sonnet 5.5 through the `claude -p` provider. The run can read the source snapshot
and submit a summary, but cannot run arbitrary commands, reply to peers, edit
notes, or use MCP. It forwards requests for action to the orchestrator instead.
The existing open-questions ledger is read-only. alink messages remain unread
in alink; the feeder tracks processed message IDs locally to avoid resending
them. `inbox-agent use-claude` restores the temporary Claude-to-Pi route after
stopping the Pi watcher.

For an already open orchestrator tab, `rex do -b "$REX_BLOCK" orchestrator_hud`
opens the right-hand HUD pane if it is missing. This Rex version restores the
split on server restart but does not restart HUD itself. If the right pane
comes back as a shell, start `hud tui` there with the same `HUD_DB` and
`HUD_AGENT_SOCKET`.

#### Delegate from Rex

With the adapter running, set `HUD_DB` explicitly so delegation cannot write
into the wrong dashboard. `delegate` in Rex starts Pi, with one Rex session per
repository and one background tab per delegated worktree. For example, in Fish:

```fish
set -gx HUD_DB /absolute/path/to/hud.sqlite3
delegate task-branch brief.md --label 'Short task title' --hud-matter task-id --json
```

`HUD_BIN` overrides the default `~/projects/hud/target/release/hud`. Omit
`--hud-matter` to use a stable ID derived from the repository and branch. The
command creates a matter if it does not exist and links the new Pi session to
it. It reuses an existing Worktrunk checkout and refuses to launch a second
worker while the old delegate tab is open or that matter is still linked.
Close a finished or failed worker's tab before launching a replacement. Run
with `--dry-run` to preview without creating a checkout, matter, or tab.
The Herdr path is still available from Herdr; this does not change inbox
or orchestrator routing.

### Machine-local instructions

`.AGENTS.local.md` in the source root holds instructions for the current machine only. It is gitignored, so it never leaves the machine, and chezmoi never applies it as a target because dot-prefixed source entries are ignored. `dot_config/AGENTS.md.tmpl` appends its contents when the file exists:

```
{{- if stat (joinPath .chezmoi.sourceDir ".AGENTS.local.md") }}

{{ include ".AGENTS.local.md" | trim }}
{{- end }}
```

Run `chezmoi apply` after editing it, since the rendered file is not a symlink. Notes:

- The `stat` guard means a machine without the file renders the shared instructions byte-identical to before, so a fresh clone needs no setup.
- `include` inserts the file literally, so `{{ }}` in local notes is not interpreted as template syntax.
- Content lands in the shared file rather than a per-harness file because Codex reads exactly one global instruction file (`~/.codex/AGENTS.override.md` if present, otherwise `~/.codex/AGENTS.md`) and has no import syntax. Claude Code alone could instead use `~/.claude/rules/`.

## Run Scripts (Execution Order)

1. `run_onchange_00_homebrew-install.sh.tmpl` — (macOS) Runs `brew bundle`, sets fish as default shell
2. `run_onchange_00_linux-install.sh.tmpl` — (Linux) Installs apt packages, CLI tools, mise, Go tools, mcfly; sets fish as default shell
3. `run_onchange_01_fisher.fish.tmpl` — Installs/updates Fisher plugins when fish_plugins changes
4. `run_onchange_after_03_browse.sh.tmpl` — (macOS) Builds the pinned Browse CLI and unpacked extension, and prepares pairing
5. `run_onchange_after_04_skillshare-lifecycle.sh.tmpl` — (macOS and Linux) Reconciles and syncs pinned public skills; syncs MCP entries on macOS only
6. `run_after_05_omp-install.sh` — Installs OMP through Bun if missing and generates Fish completions
7. `run_after_08_herdr-sound.sh.tmpl`: (macOS) Converts the Frog system sound to the MP3 that Herdr's notification config expects
8. `run_onchange_after_09_voiceink-prefs.sh.tmpl`: (macOS) Writes the versioned VoiceInk preferences when they change

The `run_onchange_` scripts are Go templates that embed dependency hashes. The OMP after-script
checks for a missing launcher on every `chezmoi apply`.

## VoiceInk

VoiceInk keeps its settings in UserDefaults (`com.prakashjoshipax.VoiceInk`).
`.chezmoitemplates/voiceink/preferences.json` holds the ones worth versioning,
keyed by preference name:

- `modeConfigurationsV2`: the modes, Dictation and Diary. The Diary mode runs
  `diary-append`, whose path is templated from the home directory.
- `Shortcut_*`: the keyboard shortcuts, including the flag that keeps a mode's
  shortcut cleared.
- Auto-learn dictionary, paste method and start and stop sounds.

VoiceInk stores modes and shortcuts as data holding JSON. The file shows them as
sorted, pretty-printed JSON, and `voiceink-prefs` writes any object or array back
as data. It writes strings, booleans and numbers as their own types.

On apply, `run_onchange_after_09_voiceink-prefs.sh.tmpl` passes the rendered file
to `voiceink-prefs import`. It does nothing when the live values already match.
Otherwise it backs up the preferences to `~/.local/state/voiceink/`, quits VoiceInk
if it is running, writes the values with `defaults write` and relaunches it.
VoiceInk keeps its settings in memory and saves them back, so writing while it
runs would be lost. Apply only adds and overwrites keys: removing one from the
file leaves the live value in place.

Left out on purpose:

- `TranscriptionPrompt`: VoiceInk rebuilds it from the dictionary on launch.
- `activeConfigurationId`: the mode last used, which changes as modes are used.
- `audioInputMode` and the selected microphone: tied to this machine's devices.
- The license and activation keys, Sparkle update keys, onboarding and migration
  flags, the window frame and the OpenRouter model cache.
- `~/Library/Application Support/com.prakashjoshipax.VoiceInk`: transcription
  history, the dictionary, recordings and models.

The preferences hold no API keys.

To capture changes made in VoiceInk's settings, export them into the `main`
worktree and review the diff:

```fish
voiceink-prefs export ~/.local/share/chezmoi/.worktrees/main
```

Export rewrites the keys already in the file and adds every live `Shortcut_*`
key, so shortcuts for new modes come along. To version another setting, add its
key to the file with any value and export again. Without an argument, export
writes to `chezmoi source-path`.

## Skillshare Pins

`dot_config/skillshare/metadata-seed.json` declares the public skills and their full Git commit
SHAs in the `branch` field. On macOS and Linux, the Skillshare lifecycle installs missing skills and
replaces skills whose source or installed commit differs from the seed. Unchanged skills keep
their runtime hashes and timestamps. Installation or audit failures stop the lifecycle.

Apply does not fetch newer skill revisions automatically. Skillshare's `version` metadata
records an installed revision; the seed's `branch` field selects the revision to install.
Machine-local skills under the source's `local/` directory remain outside the public seed.

For Matt Pocock's multi-ticket workflow, use `implement-spec` after `to-spec` and `to-tickets`.
`code-review` checks standards and spec compliance separately. Use `retro` to review a coding
session's agent environment, and `writing-for-agents` when editing skills or agent instructions.

To update selected pins:

```fish
~/.config/skillshare/update-pins.py anthropic/pdf dstotijn/go-dev
```

Use `--all` to update every declared skill. The command requires `gh` authentication and
updates only the dotfiles seed to upstream default-branch commits. It prints comparison links;
it does not install or sync anything. Review the upstream changes and `chezmoi diff` before
running `chezmoi apply`.

When working in a worktree, pass `--seed /path/to/worktree/dot_config/skillshare/metadata-seed.json`.
Without `--seed`, the command uses the source directory reported by `chezmoi source-path`.

## Neovim Config Structure

Based on AstroNvim v4 template. Most plugin configs under `dot_config/nvim/lua/plugins/` are disabled with `if true then return {} end` guards — only `mason.lua` and the base setup are active. LSP servers: gopls, pylsp, pyright. Formatters: biome, buf.

## Fish Shell Integrations

The fish config (`dot_config/fish/config.fish.tmpl`) initializes tools in order: Homebrew (macOS only) → 1Password CLI (macOS only) → mise → starship → zoxide → mcfly. Git abbreviations are defined there (gp, gd, gco, gst, etc.).

Mise pins Bun, and the OMP after-script installs `@oh-my-pi/pi-coding-agent` into a dedicated Bun global directory. The script only installs OMP when its launcher is missing. Run `omp update` to upgrade OMP; the Fish wrapper refreshes completions after an update. Chezmoi does not pin or replace OMP's version.

Claude Code, Codex, Pi, OMP, and OpenCode2 (also as `opencode` or `oc`) are launched through Fish functions that inject the
command-scoped Git configuration in `dot_config/git/agent.gitconfig.tmpl`. Agent commits use a
dedicated signing-only SSH key at `~/.ssh/id_ed25519_agent_signing`; interactive Git continues to
use the 1Password signer. The private key stays outside chezmoi and is provisioned from 1Password
as an unencrypted, mode `0600` file so native `ssh-keygen` can sign without OS-specific services.

## Codex Configuration

`dot_codex/modify_private_config.toml` enforces GPT-6.1 Sol with high reasoning,
alongside the existing global approval and sandbox defaults. The partial-file
modifier preserves profiles, MCP settings, and other machine-specific state.

## OMP Configuration

`dot_omp/private_agent/modify_private_config.yml` manages model routing while preserving
machine-local settings. Default, implementation, and advisor roles use GPT-6.1 Sol with High
reasoning; lightweight roles use GPT-6.1 Sol with Low reasoning. The slow role uses GPT-6 Astra
with High reasoning. Per-task effort overrides are disabled, and worker cards show the resolved
model ID. Assigning the advisor role does not enable the advisor.
