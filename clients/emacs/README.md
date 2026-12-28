# NowSync for Emacs

Open ServiceNow scripts from the browser in Emacs, save them locally, compare them with the instance and push them after a review.

Needs Emacs 28.1 or newer and a `nowsync` program that knows Emacs: 0.2.0 does not. It uses no other packages. Tested with GNU Emacs 31.1 on Linux, plain and in Doom Emacs with evil. Windows and macOS are not tested yet.

## Install

Unpack `nowsync-<version>-emacs.zip` into a folder that can stay, or use `clients/emacs` of the source repository.

**Plain Emacs**, in `init.el`:

```elisp
(add-to-list 'load-path "/path/to/nowsync-emacs")
(require 'nowsync)
(nowsync-mode 1)
(keymap-global-set "C-c n" 'nowsync-command-map)
```

On Emacs 28 use `(global-set-key (kbd "C-c n") 'nowsync-command-map)` for the last line.

**Doom Emacs**, in `config.el`:

```elisp
(add-load-path! "/path/to/nowsync-emacs")
(use-package! nowsync
  :demand t
  :config
  (nowsync-mode 1)
  (map! :leader :desc "NowSync" "S" nowsync-command-map))
```

If Emacs does not find the program, set its full path before `nowsync-mode`:

```elisp
(setq nowsync-command '("/path/to/nowsync"))
```

Make Emacs the default editor. The second line lets NowSync start it when it is not running:

```text
nowsync config set default-editor emacs
nowsync config set editor.emacs emacs {file}
```

An Emacs that is connected is used first, also a daemon. A daemon without a window opens one.

## Use

Connect the instance in the browser, then choose **Open in editor** on a saved record.

| Key after the prefix | Command | Effect |
| --- | --- | --- |
| `p` | `nowsync-push` | Review the saved text, then send it once after a yes |
| `d` | `nowsync-diff` | Compare the file with its base and with the instance. `e` there starts Ediff |
| `r` | `nowsync-refresh` | Read the record again. Local and unsaved edits are kept |
| `c` | `nowsync-conflict` | Keep your text or that of the instance after both have changed |
| `h` | `nowsync-history` | View a saved version |
| `q` | `nowsync-queue` | List the jobs. `RET` checks one with an unknown result |
| `u` | `nowsync-report` | List the records in the current update set |
| `i` | `nowsync-info` | Show the record of this file |
| `e` | `nowsync-explorer` | List the scripts in the workspace with their states |
| `o` | `nowsync-open` | Open a script by name |
| `P` | `nowsync-pull` | Read every supported script of a scope |
| `s` | `nowsync-status` | Show the connection |

`nowsync-start` and `nowsync-stop` control the connection. The mode line shows whether a file is synced, modified or unsaved.

**Saving never pushes.** Allow pushing once per instance with `nowsync push enable <origin>`. An instance that NowSync treats as production is read-only, unless you marked it with `nowsync push not-production <origin>` in a terminal; the review then says so. If only another field of the record changed, the review says that in one line and you can push. In the review press `RET` and answer yes. Any other answer, `q` and closing the buffer cancel it. If a result is unknown, run `nowsync-queue` before you push again.

In the explorer `RET` opens a script, `d` compares it, `r` reads it again from the instance and `g` reads the folders again.

## What it changes in these files

A script must keep every byte that you did not edit, and it is text from the instance. In files of the workspace Emacs therefore

- keeps the line endings and adds no final newline
- ignores `Local Variables`, `-*-` lines and `.dir-locals.el`
- makes no backup and lock files. Auto-save stays on

Your own hooks still run. One that removes trailing spaces, for example, changes the script.

## Tests

```sh
emacs -Q --batch -L clients/emacs -l clients/emacs/tests/nowsync-test.el -f ert-run-tests-batch-and-exit
```

One test builds the real program and plays the browser itself. It uses its own `NOWSYNC_ROOT` and contacts no instance.
