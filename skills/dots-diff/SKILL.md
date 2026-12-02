---
name: dots-diff
description: "Show a worktree's changes in the dots-diff viewer beside your Rex pane. Use when a worker finishes, you integrate work for review, or the user asks to see a diff in Rex; do not use outside Rex or for raw `git diff` output."
---

# dots-diff

`dots-diff` shows every worktree of a repository against its base, live as
files change: the branch it builds on when it tracks another local or remote
branch, else the nearer of the local `main` and each remote's default branch.
File headers are images in terminals with
kitty graphics, such as Rex. In Rex it runs in a split beside a
pane, one viewer per pane; the user toggles it with Ctrl+S then D.

## Show work for review

From your own Rex terminal (`REX_BLOCK` set), open the viewer
beside your pane without taking focus, or point the one already there:

```sh
rex do diff_toggle show=true path=/abs/worktree
rex do diff_toggle show=true path=/abs/worktree file=src/changed.rs
```

`path` is the worktree to show; `file`, a path within it or an absolute path,
scrolls to that file. Verify the viewer opened on the expected worktree with
`dots-diff ctl list`, then tell the user in chat what to look at; the viewer
does not explain itself. Use `show=true` always: without it the action
toggles, and closes a viewer the user has open.

The viewer runs on the host of the pane, with that host's `dots-diff`,
worktrees and agents; a pane on another Rex host opens the viewer there.

## Worker attribution and switcher

The viewer automatically lists active worktrees, worker labels, and status
markers (`?` for pending questions). A clear, specific worker label helps the
user more than opening the viewer for each worker.

To keep per-agent file attribution working, edit files with the `edit` and
`write` tools (or plain shell writes) rather than opaque generator scripts.
Reviews sent from a worker's worktree arrive in the owning interactive session;
forward them to the worker with `message` when it should address them.

## Steer a running viewer

```sh
dots-diff ctl list                      # pane and worktree of each viewer
dots-diff ctl worktree /abs/worktree    # show another worktree
dots-diff ctl file /abs/worktree/a.rs   # scroll to a file, switching worktree
dots-diff ctl --block ID refresh        # one viewer, by its pane
```

Without `--block`, `ctl` picks the viewer showing the path's repository, or the
only one running, and lists the candidates when that is ambiguous.

## Explain changes with notes

Pin a short note to the lines you want the user to look at; it shows inline
until the file changes or you clear it:

```sh
dots-diff ctl note --file /abs/worktree/src/a.rs --line 42 --end 48 "Why this loop now saturates"
dots-diff ctl note --file /abs/worktree/src/a.rs --line 7 --side old "Removed: callers moved to b.rs"
dots-diff ctl note --clear [--file /abs/worktree/src/a.rs]
```

Lines are the file's own line numbers, on the new side unless `--side old`.
Without `--line` the note is about the whole file; without `--file`, the review.

## Reviews from the user

The user comments in the viewer and sends the batch to the Pi session in the
pane the viewer was opened from, or one they pick. It arrives as a user
message headed "Review of `branch`": numbered comments with file, line, type,
an excerpt and optional suggested code. Address each, then reply with which
you changed and which you did not, and why. The viewer then shows the user
only what changed since that send.

## Constraints and error recovery

- The viewer never stages, commits or starts Git daemons; it writes only its
  review state under the repository's Git directory.

| Failure | Action |
|---|---|
| `REX_BLOCK` unset or `dots-diff` missing on `PATH` | Stop and tell the user; do not open a substitute viewer. |
| `dots-diff ctl list` shows no viewer after `rex do diff_toggle` | Check `rex whoami --json` and retry once with an absolute worktree path; stop and report if `rex do` errors. |
| `dots-diff ctl` reports ambiguous viewers | Read `dots-diff ctl list` and pass `--block <ID>` explicitly. |
| Path is not a Git worktree or file does not exist | Verify with `git -C <path> rev-parse --show-toplevel` and retry with the exact path. |
