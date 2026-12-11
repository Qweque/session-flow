# session-flow

A Claude Code plugin that turns each of your instructions into a compact tree of what was done under it, in an optional in-app pane. Branches are short AI-written work notes — which files were created or changed and what the change was about, decisions, verification results, open issues — not a replay of tool calls. Press a node to jump to the matching message or tool row.

```
/flow                 open the pane, or hide it if it is showing
/flow open            open it
/flow close           hide it
/flow widget          ask the desktop app to open it minimized (a small widget)
/flow resummarize     regenerate the notes for the turns shown
/flow jump 2          scroll the chat to the 2nd-newest instruction
/flow jump 2.3        ...to its 3rd note
/flow show 2.3        open 2.3 as a full inline page instead of scrolling
```

The pane does not open on its own, and nothing is summarized until you open it. `/flow` opens it focused, so a mouse click jumps right away. From a detail page, Escape (or `b`) returns to the tree; from the tree, Escape hides the pane. If the pane loses the keyboard, `ctrl+x tab` or `/flow open` gives it back — the pane is never a dead end. Every row is one press target, from the tree connector to the end of the label; the node you last pressed is marked with `▸`, and a toast confirms the press. Keys `1`–`9` press an instruction root directly (1 is the newest); Tab and the arrows walk the nodes and Enter presses one.

## Window behaviour

A terminal plugin can only draw a pane inside the app: Claude Code offers docked, inline, and desktop-widget seats, not a separate operating-system window. The pane docks beside the transcript from 110 columns, opens inline above the prompt on narrower terminals, and on the desktop app `/flow widget` keeps a glance-only widget in place of the full tree.

## The tree

- Each user instruction is a root node (`●`); the node you last pressed is marked `▸`.
- Under it, two to five work notes from the kinds below, in the language of the instruction.
  - `+` created a file
  - `~` changed something, and where
  - `✓` verified — a build, test, or check
  - `?` researched or read
  - `·` a decision made
  - `!` an unresolved issue
- Pressing a root or a note scrolls the chat to the matching message or tool row. Where a surface cannot move its transcript (a terminal that keeps it in scrollback), the first press teaches the pane that, and from then on a press opens that point as a full inline page: the real message text, the tool's input, and its result. `p` / `n` page through the points, `b` goes back to the tree, and `/flow show 2.3` opens one directly.

Notes are written by the session's own model through Claude Code's model-call API (`$.model.complete`), at low effort, batched for the last few turns that changed since their last summary. The plugin also keeps a small local taste profile across sessions — which note kinds you open and the file names you revisit — and gives it to the summarizer, so the notes you act on come first. That spends a small number of tokens on your session's provider, the same way a reply does; nothing is summarized while the pane is closed, and `/flow resummarize` redoes it on demand. Until the model's notes arrive, the pane shows a quick local summary (files touched, research count, checks run, last reply).

## Install

From the prompt of a terminal session:

```
/plugin install session-flow --marketplace Qweque/session-flow
```

Answer `y` to add the marketplace, then pick a scope. From a shell, the same install is:

```
claude plugin install session-flow --marketplace Qweque/session-flow
```

In the desktop app, click + next to the prompt box, choose Plugins, add the marketplace `Qweque/session-flow`, then add the plugin.

## Privacy

The plugin runs inside Claude Code through the plugin API. It reads the current session's own messages and keeps a small in-memory tree. When the pane is open, it sends compact work-log facts for recent turns, plus the small taste profile (note-kind counts and file basenames), to the model call described above; it makes no other network requests, writes no files outside Claude Code's own store and state, and runs no commands.

## License

MIT.
