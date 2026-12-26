# Specter

Specter is a renamed build of Ghostty v1.4.0 for macOS, made to be used together with Claude Code. A parent Claude Code session starts its child Claude Code sessions in split panes that the human can see.

日本語: [README.ja.md](README.ja.md)

- Specter is unofficial. It is not affiliated with the Ghostty project or with Anthropic.
- GitHub does not show this repository as a fork, but it is based on v1.4.0 (MIT) of [ghostty-org/ghostty](https://github.com/ghostty-org/ghostty).
- Do not report Specter bugs or requests upstream. Use [the konaito/specter issues](https://github.com/konaito/specter/issues).
- It has only been checked in the author's macOS environment. Steps that have not been run are marked "not verified".

## Design decisions

These are the decisions made for Specter, with the reason where one is on record.

### Children run in panes the human can see

A parent Claude Code does not create a child as a subagent inside its own process. It starts the child as a separate Claude Code in a split pane. Because the child runs in a pane, the human can watch it directly.

### Pane placement is fixed

The first child appears below the parent's pane. Each later child appears to the right of the previous child. Grandchildren follow the same rule and stay inside their own parent's column. The layout comes out the same whether a grandchild is created before or after its parent's siblings. The reason is that when a grandchild was created before its parent's siblings, it did not end up in its parent's column and stayed across the full width of the bottom row.

### An agent can check where it is

Each agent calls `whoami` to check its name, its depth, its parent, the state of its children, and how many more children it can create. `list_tree` returns the whole tree. Specter does not expose its split tree, so the MCP server records the parent-child relations in `~/.specter/agents.json`.

### The tree is kept shallow

The depth limit is 2. A session opened by the human is depth 0, a child is 1, and a grandchild is 2. A grandchild cannot create children. One agent can have up to 4 children at a time. The limits exist because with too many children and grandchildren, the human loses the will to watch them. Both limits can be changed with environment variables.

### A finished child is closed

When a parent receives a child's final report and has checked it, it calls `close_child` in that same reply. If rework is needed, it creates a new child and gives it the location of the output and what to fix. Rework is not continued in the same child because the quality of the answers drops as a conversation gets longer. Chroma's report "[Context Rot](https://www.trychroma.com/research/context-rot)" (July 2025) found that model performance degrades as the input gets longer. A child whose Claude Code has exited but whose pane is still open counts toward the child limit.

### State is shown on the pane, and never green unless it was confirmed

The bar at the top of each pane shows the state of the Claude Code in that pane by color. It shows whether the agent is running, whether it is waiting for the human, and whether the pane can be closed. Green, "OK to close", appears only when every condition was confirmed. Even when the verdict that the pane can be closed has arrived, if any other condition is missing the bar is not green. It is gray, "cannot tell", and keeps the missing conditions as the reason. The reason is to know correctly which panes can be closed when several sessions run at the same time. Getting the judgment right takes priority over how the bar looks. Showing whether a pane can be closed needs state files written by a hook that is outside this repository.

### A scripted split does not move focus

A pane created by the AppleScript `split` command does not take focus. The reason is that every time `spawn_child` created a child pane, focus moved from the pane the human was typing in to the new pane. A split made with a keybinding still focuses the new pane, as in upstream. Moving focus is a separate tool, `focus_agent`.

### An update does not restart a running Specter

`specter update` replaces the app but does not restart a running Specter. The reason is that a restart would end every Claude Code session running inside it. The new version runs the next time Specter is opened.

### Specter can be used next to upstream Ghostty

The bundle ID and the configuration location are separate from upstream, so Specter and the official Ghostty can run at the same time. Automatic updates are turned off so that the official Ghostty does not overwrite Specter.

## Working with Claude Code

The integration has two parts: what works with this repository alone, and what needs configuration outside it.

### What works with this repository alone

#### specter-agents

An MCP server in [agents-mcp/](agents-mcp/) that runs on bun. It gives the following 7 tools to a Claude Code running inside Specter. It gives no tools to a session outside Specter. It tells inside from outside by the environment variables `GHOSTTY_BIN_DIR` and `__CFBundleIdentifier`.

| Tool | What it does |
|---|---|
| `whoami` | Returns the agent's position in the tree: name, depth and limit, parent, lineage, assigned task, children and their state, and how many more children it can create |
| `spawn_child` | Starts a child Claude Code in a split pane. `title` and `task` are required. `name`, `cwd`, `permission_mode` and `model` are optional |
| `list_tree` | Shows the agent's tree from the root. `include_closed: true` also shows closed children |
| `inspect_agent` | Reads an agent's transcript: recent messages, tools used, failed tools, and the time of its last activity |
| `set_status` | Leaves the agent's own state (working, blocked, waiting, done) and a short note in the tree |
| `close_child` | Ends a child's Claude Code and closes its pane. A child that has its own children is refused unless `recursive: true` is given |
| `focus_agent` | Moves focus to the pane of the given agent |

The inside/outside check looks only at the environment variables. If another terminal app inherits them from a Specter pane, a Claude Code inside that app gets the tools too. When a tool is called, the MCP server compares the ttys of that Claude Code process and its ancestors with the ttys of Specter's panes. If none is the same, the call returns an error saying it is not a Specter terminal. If an ancestor has the same tty, the session is treated as a session of the pane with that tty. This is how the code reads. How it behaves with another terminal app is not verified.

This is how a child starts.

- When the parent calls `spawn_child`, the MCP server splits a pane with the AppleScript `split` command and runs `claude --name <name> --session-id <id> --permission-mode <mode>` in it.
- The child gets an added system prompt with its parent's name, its lineage, its depth, and how to report.
- The child receives `task` as its first request and starts working right away.
- Parent and child talk through Claude Code's cross-session SendMessage. The child's name is the address. Whether SendMessage is available depends on the Claude Code version and its settings. It is not verified outside the author's environment.
- The child inherits the parent's permission mode unless one is given.
- The child's name is `<parent name>.<number>` unless one is given.

Panes are placed like this. `root` is the session the human opened, `root.1` to `root.3` are children, and `root.1.1` and the like are grandchildren. The figure shows placement only. The real proportions differ.

```
+-----------------------------------------------------------------+
| root                                                            |
+---------------------+---------------------+---------------------+
| root.1              | root.2              | root.3              |
+----------+----------+                     +---------------------+
| root.1.1 | root.1.2 |                     | root.3.1            |
+----------+----------+---------------------+---------------------+
```

This layout is checked by a test that uses a fake Specter ([agents-mcp/src/layout.test.ts](agents-mcp/src/layout.test.ts)).

The limits and the location of the records can be changed with environment variables of the MCP server.

| Variable | Default | Meaning |
|---|---|---|
| `SPECTER_AGENTS_MAX_DEPTH` | 2 | Depth limit |
| `SPECTER_AGENTS_MAX_CHILDREN` | 4 | Number of children one agent can have at a time |
| `SPECTER_AGENTS_STATE_DIR` | `~/.specter` | Where the records are kept |

Some parts of the MCP server assume the author's environment.

- If an executable named `~/.cam/bin/cam` exists, children are started with `cam auto`. It is a tool in the author's environment that picks a Claude Code account, and it is not in this repository. Without it, children are started with `claude`.
- The instructions the MCP server gives to Claude Code are in Japanese and contain the author's own working rules. One example is a rule for finding a project directory under `~/Documents`. To use the server in your own environment, edit `INSTRUCTIONS_SPECTER` in [agents-mcp/src/index.ts](agents-mcp/src/index.ts).
- The first line of a child's first request is a line that begins with `from agent:`. Other tools of the author use it to follow parent-child relations.

There is also a path for a Grok parent. The child is still Claude Code. See [docs/03-agents-mcp.md](docs/03-agents-mcp.md).

#### Per-pane state display

Upstream v1.4.0 parses OSC 7501 (Program Status Protocol), but the app does nothing with it. Specter adds the following.

- It answers the OSC 7501 support query.
- It keeps, per pane, the status records that programs report.
- It shows the state by color and motion in the bar at the top of each pane (2 pt high).
- It reads the state files in `~/.local/state/specter/agent-status/`.

Claude Code reports its own state with OSC 7501. Without any hook configuration, Specter shows the reported state as follows.

| Reported state | Bar |
|---|---|
| working | Blue, moving side to side |
| blocked: waiting for the human, for example for a permission or an answer to a question | Yellow, still |
| error | Gray, still |

With a real Claude Code, blue and yellow are the ones that were seen (2.1.352). Nothing is shown for idle and done. A pane with no state information shows OSC 9;4 progress as in upstream. When a new prompt (OSC 133 A) appears or the process exits, the working and blocked records are cleared.

Setting `agent-status-indicator = false` turns off this display and the reply to the query. The default is `true`.

There is code that shows the details of the state when the pointer is within the top 18 pt of a pane, but how it looks in the real app is not verified.

#### The AppleScript `split` command

Two changes were made to upstream's AppleScript `split` command.

The first is a `spanning` parameter. When it is given other terminals in the same tab, the new pane is placed next to the smallest group of splits that holds the split terminal and all of those terminals. `spawn_child` uses it to treat a child and the panes of its descendants as one column.

The second is focus. A `split` from a script does not move focus to the new pane.

### What needs configuration outside this repository

The following three do not work by installing this repository alone.

#### A hook that writes the state files

Specter only reads the state files in `~/.local/state/specter/agent-status/`. It does not write them. A Claude Code hook writes them. That hook is in the author's personal configuration and is not in this repository. With state files, the bar also shows the following.

| Bar | Meaning |
|---|---|
| Purple, moving side to side | The main agent has stopped, and only background work or subagents are running |
| Gray, moving side to side | Checking whether the pane can be closed |
| Green, still | OK to close |
| Red, still | Better not to close |
| Gray, still | Cannot tell. One of: interrupted, stale state file, the check ended in an error, a condition for green is missing |

The fields Specter reads are in [AgentStatusFile.swift](macos/Sources/Features/Agent%20Status/AgentStatusFile.swift). The rules for the color are in [AgentIndicator.swift](macos/Sources/Features/Agent%20Status/AgentIndicator.swift).

#### Returning to a pane from a completion notification

When a Claude Code turn ends, a notification appears, and clicking it moves focus to that pane. This is built from the OSC 777 notification that upstream also has and a Claude Code Stop hook. The Stop hook is in the author's personal configuration and is not in this repository. How it works is written in [docs/06-notifications.md](docs/06-notifications.md).

#### Working rules

Part of the rules for when to split work into children and how to watch them is in the instructions of the MCP server. The rest is in the author's personal Claude Code configuration and is not in this repository.

## Changes from upstream Ghostty v1.4.0

At 37e41af12 on main, `git diff --stat v1.4.0` reports 194 files: 137 added, 42 modified and 15 deleted.

| Change | What | Main files |
|---|---|---|
| Name and bundle ID | The display name and the menu text are Specter. The bundle ID is `jp.fybe.specter`, the Debug build is `jp.fybe.specter.debug`, and the Dock tile is `jp.fybe.specter-dock-tile` | `project.pbxproj`, `MainMenu.xib`, `src/build_config.zig` |
| Configuration location | The configuration file is `~/.config/specter/config.ghostty` and themes are in `~/.config/specter/themes`. The location under `~/Library/Application Support` is also separate because it follows the bundle ID | `src/config/file_load.zig`, `src/config/theme.zig` |
| Crash record location | `ghostty/` under the XDG directories is now `specter/` | `src/crash/` |
| Automatic updates | The Sparkle update check is not started and no feed URL is returned. The Check for Updates... menu item is still there | `AppDelegate.swift`, `UpdateDelegate.swift` |
| Icon | The upstream icon with its colors inverted | `macos/Specter.icns`, `scripts/make-icon.sh` |
| `new_split_root` | A new action that adds a full-height or full-width pane at an edge of the whole split tree of the tab. By default `ctrl+d` is bound to `new_split_root:right` | `src/input/Binding.zig`, `src/config/Config.zig`, `SplitTree.swift` |
| Equalized splits | After a pane is split and after a pane is closed, the panes lined up in the same direction are made equal | `SplitTree.swift`, `BaseTerminalController.swift` |
| AppleScript | `split` has a `spanning` parameter, and a scripted `split` does not move focus | `macos/Ghostty.sdef`, `ScriptTerminal.swift` |
| OSC 7501 and state display | The reply to the query, the stored records, a C API to read the records, the bar, and the `agent-status-indicator` option | `src/termio/program_status.zig`, `src/termio/stream_handler.zig`, `include/ghostty.h`, `macos/Sources/Features/Agent Status/` |
| specter-agents | An MCP server that starts child Claude Code sessions in split panes | `agents-mcp/` |
| Build and update tools | `build-specter.sh`, which builds, renames, swaps the icon and signs, and `scripts/specter`, which brings the app and the MCP server to main | `build-specter.sh`, `scripts/` |
| GitHub Actions | The 15 files in upstream's `.github/workflows` were deleted, because they assume upstream's secrets and release destinations | `.github/workflows/` |
| Documents and verification | Specter's documents, the issue and PR rules in AGENTS.md, tests and verification scripts | `docs/`, `AGENTS.md`, `macos/Tests/`, `.claude/skills/verify-specter/` |

In the right column, Swift files and the like under `macos/` are given by file name only. Each name is unique in the tree.

`new_split_root`, equalized splits, the state bar and the AppleScript changes are implemented only in the macOS app.

## Installing

Specter is for macOS. The author installs it with `specter update` from a clean clone kept for building. Typing the steps below by hand in a clean clone from start to finish is not verified. Follow the steps in order.

You need the following.

- Zig 0.17.0 or later
- Xcode and the Metal Toolchain. The Metal Toolchain is installed with `xcodebuild -downloadComponent MetalToolchain`
- bun
- Claude Code
- A Developer ID Application certificate for signing. Without one, request ad hoc signing as shown below

### Build and install

```sh
git clone https://github.com/konaito/specter.git
cd specter
./build-specter.sh --install
```

The app is installed at `~/Applications/Specter.app`. `build-specter.sh` picks one Developer ID Application certificate from the keychain and signs with it. If there is none, or if there are two or more and it cannot decide, it stops before building.

If you have no certificate, request ad hoc signing explicitly.

```sh
SPECTER_SIGN_IDENTITY=- ./build-specter.sh --install
```

With ad hoc signing, macOS permissions such as Screen Recording and Accessibility are lost every time you rebuild. Only the signing step was checked with ad hoc signing. A full build and install with it is not verified.

To check only the signing step first, use `./build-specter.sh --check-sign`. It does not build.

### Register the MCP server

```sh
cd agents-mcp
bun install --frozen-lockfile
claude mcp add --scope user specter-agents -- "$(command -v bun)" run "$PWD/src/index.ts"
```

`bun install` and starting the MCP server were checked with `agents-mcp/` extracted from main. For the `claude mcp add` line only the syntax was checked. Running it in this exact form is not verified.

### Open Specter

Open Specter from Finder or the Dock. If you open it with `open` from inside a Claude Code session, the environment variables of that session are passed on to Specter. A Claude Code started inside Specter is then treated as a child session inside the original session.

### Allow Automation

The first time a Claude Code inside Specter calls a specter-agents tool, macOS asks whether "Specter" may control "Specter". Allow it. Without this permission the AppleScript call times out after 15 seconds.

### Try it

Start `claude` in a Specter pane, have it call `whoami`, and then have it create one child. If the child appears in the pane below, it works. The steps of a full test are in [docs/03-agents-mcp.md](docs/03-agents-mcp.md).

### specter update

`scripts/specter` is a tool that assumes the author's environment. Running it in another environment is not verified.

- It clones main from GitHub into `~/.specter/release`, builds it, and brings `~/Applications/Specter.app` and `~/.specter/mcp/current` to the same commit.
- It points the specter-agents entry in `~/.claude.json` and `~/.cam/profiles/*/.claude.json` at `~/.specter/mcp/current/src/index.ts`. A file without the entry is skipped.
- If upstream has a newer stable tag, it creates a branch with the tag merged and opens a PR.

The details are in [docs/07-update.md](docs/07-update.md).

## Things to know before you use it

- `ctrl+d` is bound to `new_split_root:right` by default. As it is, you cannot use it for EOF in a shell. To get it back, write `keybind = ctrl+d=unbind` in `~/.config/specter/config.ghostty`.
- Every time you split or close a pane, the panes lined up in the same direction go back to equal sizes.
- There are no automatic updates. To get a new version, build again.
- Configuration goes in `~/.config/specter/config.ghostty`. Specter does not read the official Ghostty's configuration.
- Some things are not renamed. The executable is `Specter.app/Contents/MacOS/ghostty`, `TERM_PROGRAM` is `ghostty`, and `+version` prints `Ghostty`. macOS permission prompts say "within Ghostty".
- Some identifiers still have the same name as in the official Ghostty, for example the pasteboard used for selections. Whether they mix when both apps are used at the same time is not verified.
- specter-agents reads formats that Claude Code does not publish: `~/.claude/sessions/<pid>.json` and the transcripts under `~/.claude/projects/`. It can stop working when Claude Code is updated.
- The Claude Code versions that were checked are as follows. Starting a child, reading the session files and reading the transcripts: 2.1.358 (2026-12-27). The OSC 7501 state display: 2.1.352.
- Children and grandchildren each run as a separate Claude Code. The usage limit applies to the whole account, so the more children you create, the sooner you reach it.
- Anything other than macOS is not verified. specter-agents uses AppleScript, so it only works on macOS.

## Relationship with upstream

Only release tags (`v*`) are taken from upstream. They are merged, not rebased, so that the history of main is not rewritten and no force push is needed. The upstream tag currently merged is v1.4.0, and upstream's latest stable release is also v1.4.0 (2026-12-27). Taking in the next tag has not been done for real yet.

Upstream's `.github/workflows` is deleted and stays deleted when a tag is merged. No issue, PR or push goes to upstream.

The license is still MIT, and the upstream copyright notice in [LICENSE](LICENSE) is kept. `CONTRIBUTING.md`, `HACKING.md`, `AI_POLICY.md` and `PACKAGING.md` are upstream's documents left as they were. They are not Specter's rules.

## Documents

The documents are in Japanese.

| File | Contents |
|---|---|
| [docs/01-build-and-rename.md](docs/01-build-and-rename.md) | What was renamed, the separate configuration, turning off automatic updates, building, signing |
| [docs/02-appearance.md](docs/02-appearance.md) | Icon and colors |
| [docs/03-agents-mcp.md](docs/03-agents-mcp.md) | How specter-agents works, the values you can adjust, test steps |
| [docs/04-troubleshooting.md](docs/04-troubleshooting.md) | Problems that came up and how they were fixed |
| [docs/05-open-items.md](docs/05-open-items.md) | Designs not implemented yet, and things not checked yet |
| [docs/06-notifications.md](docs/06-notifications.md) | How clicking a completion notification returns to the pane |
| [docs/07-update.md](docs/07-update.md) | Development flow, merging upstream tags, `specter update` |

Some parts of docs/ still describe the state at the time they were written. Where they differ from this README, check the code.

## License

MIT. See [LICENSE](LICENSE).
