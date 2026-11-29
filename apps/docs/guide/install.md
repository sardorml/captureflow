# Install the app

The CaptureFlow **native desktop recorder** is a macOS app (it relies on macOS
screen, window, and cursor APIs via bundled Swift helpers). Apple Silicon and
Intel are both supported.

> [!NOTE]
> The native desktop recorder is macOS-only today. The **web backend,
> dashboard, recording pages, Chrome extension, and local MCP agent** are
> cross-platform. On Windows or Linux, use the
> [Chrome extension](https://captureflow.dev/chrome-extension) or
> [record with your AI agent](/guide/local-agent). Browser recording works on
> Linux including Wayland; screen and window recording needs X11.

## Option A — download the native app

If your instance publishes builds, grab the latest `.dmg` from the
[Releases page](https://github.com/sardorml/captureflow/releases), open it, and
drag **CaptureFlow** into `/Applications`. The app auto-updates via
`electron-updater` when new releases are published.

## Option B — build the native app yourself

From a checkout of the repo:

```bash
pnpm install
pnpm --filter @captureflow/desktop dev     # run the recorder in dev
# or produce a packaged build:
pnpm --filter @captureflow/desktop build
```

See [Build from source](/developer/build) for prerequisites (Node 24, pnpm 10).

## Grant macOS permissions

On first launch macOS will ask for a few permissions. CaptureFlow can't capture
without them — grant each, then relaunch if prompted:

| Permission                          | Why it's needed                                                   |
| ----------------------------------- | ----------------------------------------------------------------- |
| **Screen & System Audio Recording** | Capture the screen (and system audio). Required.                  |
| **Accessibility**                   | Track the cursor and global hotkeys for smooth cursor + controls. |
| **Camera**                          | Only if you enable the webcam bubble.                             |
| **Microphone**                      | Only if you record your voice.                                    |

You can review or re-grant these any time under **System Settings → Privacy &
Security**. If a toggle was already on but capture fails, toggle it off and on
again (a known macOS quirk) and restart the app.

## Sign in

The native app needs an account on a CaptureFlow backend to upload and create
recording links.

- **Managed hosting:** sign in with the account from your provider.
- **Self-hosted:** the desktop app points at `https://captureflow.dev` by
  default. To target your own deployment, see
  [Point the desktop app at your backend](/self-hosting/desktop).

Signing in happens through your browser and hands the session back to the app
via a `captureflow://` deep link.

Next: [Record your screen](/guide/recording).
