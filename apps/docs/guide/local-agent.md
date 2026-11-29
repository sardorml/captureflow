# Record with your AI agent

CaptureFlow's local MCP server lets an AI agent (OpenCode, Claude Code, Codex,
Cursor, or any MCP client) record videos on your own computer: the web app
you're running on `localhost`, your whole screen, or one app's window. It can
add title slides and a voiceover, then hands you a link you can share with
anyone.

Everything runs on your machine: the browser, the screen capture and the voice.
OpenCode is a first-class client: the setup below connects the MCP server and
can install its `/captureflow` command.

## Set it up

You need Node.js 20 or newer.

**Claude Code**

```sh
claude mcp add captureflow -- npx -y @captureflow/mcp
```

**OpenCode**

```sh
opencode mcp add captureflow -- npx -y @captureflow/mcp
```

Check the connection with `opencode mcp list`. Add `--global` before `--` to
make the server available in every project; without it, OpenCode adds it to the
current project only.

**Codex**

```sh
codex mcp add captureflow -- npx -y @captureflow/mcp
```

**Cursor, Windsurf and other MCP clients**: add a stdio server to the client's
MCP config:

```json
{
  "mcpServers": {
    "captureflow": { "command": "npx", "args": ["-y", "@captureflow/mcp"] }
  }
}
```

The first time the agent records, a browser tab opens so you can sign in to
CaptureFlow. To sign in ahead of time, run `npx @captureflow/mcp login`.

## Ask for a recording

Talk to your agent the way you'd ask a teammate:

- "Record a demo of the new signup flow on localhost:3000, with a voiceover."
- "Run the test suite and record the terminal while it runs."
- "Record a walkthrough of the settings page, then write a short report on what changed."
- "Make a clip of example.com being rebuilt by a swarm of agents, with a title slide."

## What it can record

| What                               | How the agent records it                                                                                                                                                                   |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **A web app**, including localhost | Runs a hidden browser in the background and drives it: clicks, typing, scrolling, navigating. You keep using your computer. Only the actions are recorded, not the agent's thinking time.  |
| **Your screen**                    | Records a whole display as it is, while the agent works with its own tools.                                                                                                                |
| **One app's window**               | Records just that window, like Terminal, VS Code or Figma, on a dark backdrop.                                                                                                             |
| **A website being rebuilt**        | Opens the page, hides everything on it, then a swarm of agent cursors types, drags and traces each heading, picture and button back into place on a design canvas until the page is whole. |

The agent can cut to a full-screen slide (a title, a list of steps, a closing
line) between scenes. Every slide and page becomes a chapter viewers can jump
to.

## Reports

After a recording, the agent can write a report on it: a short summary above
the video of what it did, what it checked and anything that failed, plus
chapters. You can edit both on the recording's page.

## Record a pull request or a bug

Install the `/captureflow` skill once, for Claude Code or OpenCode:

```sh
npx -y @captureflow/mcp install-skill            # Claude Code
npx -y @captureflow/mcp install-skill --opencode # OpenCode
```

For Claude Code it goes into `~/.claude/skills/captureflow`. For OpenCode it
writes `~/.config/opencode/skills/captureflow/SKILL.md` and adds the
`/captureflow` command at `~/.config/opencode/commands/captureflow.md` (or
under `$XDG_CONFIG_HOME/opencode` when that variable is set). Add
`--project` to install into the repository instead: `.claude/skills` for
Claude Code, or `.opencode/skills` and `.opencode/commands` for OpenCode. Use
`--dir <skills folder>` for another location.

If `/captureflow` doesn't appear in OpenCode, run `opencode reload` or start a
new session.

Then, on a branch:

| Type                                | What you get                                                                                                |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `/captureflow`                      | A demo of the branch's changes: a slide per change, the change on screen, and the checks that ran.          |
| `/captureflow bug <issue or words>` | The bug reproduced step by step, posted as a comment on the issue.                                          |
| `/captureflow fix <recording link>` | The agent reads a recorded bug report, fixes it and records the fix.                                        |
| `voice`, `no voice`, `no slides`    | Add to any of them. Without one, the agent narrates only when the change can't be followed from the screen. |
| `no-attach`                         | Leaves the pull request and issue alone.                                                                    |

The recording's summary lists the commit it was recorded at, the pull request
or issue, each change, the checks, and what the video doesn't show. The agent adds one "Demo" block to
the pull request description and replaces it when you record again, so the
description always says which commit the demo is from.

You need the [GitHub CLI](https://cli.github.com) signed in for the agent to
read and update the pull request.

## Voiceover

Narration is free on every plan and runs on your computer.

- **Default**: the Kokoro voice. The first narration downloads it once (about
  500 MB on disk, a minute or two); after that a sentence takes a couple of
  seconds. Ask the agent to say it'll narrate when it starts, and the download
  runs while it sets up.
- **Your own voice server**: point `CAPTUREFLOW_TTS_URL` at any server with an
  OpenAI-style `/audio/speech` endpoint, such as Kokoro-FastAPI running locally
  or OpenAI itself (set `CAPTUREFLOW_TTS_KEY`). `CAPTUREFLOW_TTS_MODEL` and
  `CAPTUREFLOW_TTS_VOICE` pick the model and voice.
- **The system voice**: set `CAPTUREFLOW_TTS=system` to use macOS speech, Windows
  speech, or `espeak-ng` on Linux.

Pass settings to the server in your client's config, for example
`claude mcp add captureflow -e CAPTUREFLOW_TTS=system -- npx -y @captureflow/mcp`.

## Platform support

The MCP server runs wherever Node.js runs. What it can capture depends on the
operating system:

| Target                       | macOS | Windows | Linux                    |
| ---------------------------- | ----- | ------- | ------------------------ |
| Browser, including localhost | Yes   | Yes     | Yes, including Wayland   |
| Whole screen                 | Yes   | Yes     | X11 only                 |
| One app's window             | Yes   | Yes     | X11 only, needs `wmctrl` |
| Native desktop app           | Yes   | No      | No                       |

Browser recording uses a hidden Chromium, so it does not need screen-recording
permissions. Screen and window recording use the desktop session directly.

### Permissions by platform

**macOS**: browser recordings need nothing extra. The first screen or window
recording asks you to allow **Screen & System Audio Recording** for the app
running your agent (your terminal or editor). Turn it on in System Settings →
Privacy & Security, restart that app, and ask again. While it's allowed, that
app can record your screen, so only grant it to apps you trust.

**Windows**: no prompt. Screen and window recordings start right away.

**Linux**: screen and window recordings need an X11 session (on Ubuntu, pick
"Ubuntu on Xorg" at the login screen) and `xrandr`; install `wmctrl` to record a
single window. Wayland sessions can still record the browser.

A screen recording films everything visible on that display, including
notifications. Close anything private first.

## Save files instead of uploading

Add `--save-dir <folder>` to save each recording as an MP4 in that folder, with
its report as a Markdown file beside it. Nothing is uploaded and you don't need
to sign in.

## Options

| Option / variable      | What it does                                                        |
| ---------------------- | ------------------------------------------------------------------- |
| `--show-browser`       | Show the browser window while recording (hidden by default).        |
| `--save-dir <folder>`  | Save MP4 files instead of uploading.                                |
| `CAPTUREFLOW_VIEWPORT` | The video's size, `1920x1080` by default.                           |
| `CAPTUREFLOW_ZOOM`     | How much larger the page is drawn, `1` to `3`, `1.3` by default.    |
| `CAPTUREFLOW_MUSIC`    | A music file played under website rebuilds, speeding up with them.  |
| `CAPTUREFLOW_FFMPEG`   | Path to ffmpeg. Otherwise the one on your PATH, or a bundled build. |

## Limits

Recordings stop at 30 minutes; browser recordings also stop after 5 minutes
without an action. Uploaded recordings count toward your plan like any other
recording. They don't use your plan's agent recording minutes, which are for
presentations made in the cloud.

To disconnect a computer, run `npx @captureflow/mcp logout` and revoke its token
on the [Devices](https://captureflow.dev/devices) page.

## Troubleshooting

**OpenCode doesn't list the CaptureFlow tools.** Run `opencode mcp list`; the
server should say `connected`. If it doesn't, re-run the setup command from the
project where OpenCode is running. A local server started by a desktop launcher
may not inherit `HOME` or `XDG_CONFIG_HOME`; add them explicitly to the MCP
entry if sign-in works in a terminal but not in OpenCode.

**`/captureflow` doesn't appear in OpenCode.** Run `opencode reload` or start a
new session. Confirm `~/.config/opencode/commands/captureflow.md` exists, or
reinstall with `npx -y @captureflow/mcp install-skill --opencode`.

**Sign-in loops, or the agent can't see a recording it just made.** Run
`npx @captureflow/mcp status` and `npx @captureflow/mcp login` in a terminal.
Credentials live in `~/.config/captureflow/credentials.json`; keep `HOME` and
`XDG_CONFIG_HOME` consistent between the terminal and the MCP process.

**Linux screen recording fails.** Check `echo $XDG_SESSION_TYPE`. Wayland is not
supported for screen or window capture, so log in with an X11 session, install
`xrandr` and `wmctrl`, and make sure `DISPLAY` points at that session. Browser
recording works on either session type.

**No voice on Linux.** Install `espeak-ng`, or set `CAPTUREFLOW_TTS=system`.
