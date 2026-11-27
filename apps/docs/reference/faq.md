# FAQ

## Is CaptureFlow really free and open source?

Yes — it's [AGPL-3.0-only](https://github.com/sardorml/captureflow/blob/main/LICENSE)
and fully self-hostable, with the reusable capture engine
([`packages/engine`](https://github.com/sardorml/captureflow/tree/main/packages/engine))
available under the more permissive [MIT license](https://github.com/sardorml/captureflow/blob/main/packages/engine/LICENSE).
**Every feature ships in the open-source build.** There is an optional
managed-hosting tier for people who'd rather not run their own infrastructure,
but it doesn't unlock any extra features — it's just hosting.

## Do viewers need an account to watch?

No, not for **public** recordings — they play in any browser. **Private** and
**workspace** recordings require the viewer to sign in (or request access). See
[Sharing & visibility](/guide/sharing#visibility).

## What platforms does the recorder run on?

It depends on which recorder you use:

- **Native desktop app**: macOS only (Apple Silicon and Intel).
- **Chrome extension**: Chrome on macOS, Windows and Linux.
- **Local MCP agent** (OpenCode, Claude Code, Codex, Cursor): browser recording
  on macOS, Windows and Linux, including Wayland. Screen and window recording
  works on Linux with X11; Wayland can still record the browser.
- **Dashboard and share/screenshot pages**: any modern browser on any OS.

See [Record with your AI agent](/guide/local-agent) for the agent setup.

## Where are my recordings stored?

On a self-hosted instance, in **your** Cloudflare account: video/poster/screenshot
files in **R2**, metadata in **D1**. Nothing goes to a third party you didn't
configure.

## How is the share link ready so fast?

The recording uploads **while you record**, in small pieces every couple of
seconds, so by the time you stop almost every byte is already in storage and
only the last few seconds and a quick finalize step remain. See [How it works](/guide/how-it-works).

## Can I use my own domain?

Yes. The defaults assume `captureflow.dev`, but you can point the Worker and CDN
at any domain you control — edit the vars in `apps/web/wrangler.jsonc`. See
[Deploy to Cloudflare](/self-hosting/cloudflare).

## What's a "screenshot"?

A screenshot that shares exactly like a recording — capture, get an instant link,
done. See [Screenshots](/guide/screenshots).

## Do I need a Cloudflare paid plan?

Not to start. The free tiers cover light usage, though R2 requires a card on file
even on the free tier, and a video-heavy workload will reach R2 limits first. See
[Storage & limits](/reference/limits).

## How do I self-host it?

Follow [Self-Hosting → Overview](/self-hosting/overview) and the
[Deploy to Cloudflare](/self-hosting/cloudflare) runbook. The only required
secret is `BETTER_AUTH_SECRET`.

## How do I contribute?

See [Contributing](/developer/contributing).
