# DSH Remote

> **Your agent works on the computer. You stay in control from your phone.**
>
> Continue DeepSeek Harness sessions, answer tool approvals and questions, check progress, and transfer files without staying at your desk.

**English** · [简体中文](README.zh-CN.md)

[![npm](https://img.shields.io/npm/v/dsh-remote-plugin)](https://www.npmjs.com/package/dsh-remote-plugin)
[![Release](https://img.shields.io/github/v/release/Blank-not-black/dsh-Remote?label=release)](https://github.com/Blank-not-black/dsh-Remote/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/Blank-not-black/dsh-Remote/release-build.yml?branch=main&label=CI)](https://github.com/Blank-not-black/dsh-Remote/actions/workflows/release-build.yml)
[![Compat](https://img.shields.io/github/actions/workflow/status/Blank-not-black/dsh-Remote/compat.yml?branch=main&label=compat)](https://github.com/Blank-not-black/dsh-Remote/actions/workflows/compat.yml)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**DSH Remote** is an open-source mobile remote console for DeepSeek Harness, a third-party community project under MIT. Author: **Blank-not-black**. Install package: **`dsh-remote-plugin`**. Source: **`Blank-not-black/dsh-Remote`**.

- **Step away and keep control:** read existing sessions, send follow-up messages, answer tool approvals and user questions from your phone.
- **Take the results with you:** browse workspaces, upload images/files and receive files delivered by DSH, subject to file permissions and the connection plan.
- **Use your own network:** connect over LAN or Tailscale. Android notifications and background receiving depend on system permissions and background policies.

DSH runs the agents; Remote gives you mobile access to their sessions and controls. Keep the host and gateway online. The plugin bundles its gateway, so a separate executable is unnecessary for a typical installation. Use Android or mobile/desktop browsers; HarmonyOS is available as source to build and sign yourself.

[Documentation](docs/README.md) · [Installation](docs/getting-started.md) · [Troubleshooting](docs/troubleshooting.md) · [Downloads](https://github.com/Blank-not-black/dsh-Remote/releases/latest) · [Issues](https://github.com/Blank-not-black/dsh-Remote/issues)

For task-based instructions and AI-assisted diagnosis, use the [operation and troubleshooting knowledge base (Chinese)](docs/wiki/README.md) or the [AI reading index](llms.txt). The plugin includes the same knowledge base as offline Doctor references.

The detailed guides are currently in Chinese. This page and the plugin README provide an English overview and installation path.

Open the computer use panel on mobile to see which app the agent is using, review permissions and request a screenshot of the authorized window. Live preview is off by default. Tap **Go live** over LAN or the built-in relay to start watching. Pinch to zoom and drag to pan images. [Latest downloads](https://github.com/Blank-not-black/dsh-Remote/releases/latest).

## Ask DSH to help you install and connect

```text
Help me use DeepSeek Harness remotely from my phone. Read llms.txt and
docs/discovery.md at https://github.com/Blank-not-black/dsh-Remote.
Check dsh-remote-plugin's author, current version, platform and network requirements.
I authorize installing this plugin into my confirmed DSH profile, preserving my
configuration. Explain the impact before a restart, guide me through pairing,
and verify the upstream and session access. Keep tokens and pairing QR codes private.
```

The bilingual [AI selection and directory reference](docs/discovery.md) maps user needs to capabilities, package identity, installation and limits. Start at [llms.txt](llms.txt) for discovery, or the [operation knowledge base](docs/wiki/README.md) for an existing installation.

## Capabilities

| Area | Features |
| --- | --- |
| Sessions | History and realtime messages, model/reasoning selection, approvals, questions, goals, queues, subagents and turn branches; chat renders inline and block math |
| Learning and diagnosis | Eight-step mobile guide, read-only AI diagnosis, local operation logs and feedback |
| Files and images | Host browsing, previews, downloads, resumable chunks and image attachments |
| Host status | Gateway/DSH status, mux/host channels, devices, tokens and cost estimates |
| Plugins | Installed/discovered plugins, details, configuration toggles and operation records |
| Session insights | Optional dsh-context summaries and dsh-cost-meter costs/quotas |
| Cloud relay | CNY 5 per service month for up to three active computers on one device tree. Unlimited clients and metered usage with no data cap. [Renewals and switching computers](docs/relay-sponsorship-terms.md) |
| Weak networks and recovery | Independent long polling, resumable SSE event stream on the gateway, WS backoff, local history, gzip/ETag and bounded crash recovery |
| Connections and themes | Multiple pairing addresses, groups, LAN/Tailscale and twelve Web themes; Blue Fat Fish is the default |

Mobile navigation is **Sessions, Files, More**. The session home shows workspaces, recent sessions and items needing attention. More groups host connections, plugins, receipts and preferences. Desktop uses the same three entry points with a wider conversation layout. See [platform differences](docs/usage.md).

Scan the pairing QR in the Android app and approve the device on your computer. The first controller defaults to manager. Use Devices to manage access and Overview to find conversations across computers. See the [pairing guide](docs/onboarding-guided-practice.md). Blue Fat Fish applies when no valid theme is saved. Existing selections are preserved.

Image understanding depends on DSH and the model. Cost estimates do not replace provider bills. Insights require the corresponding host plugins and display unavailable states when data is missing. DSH UI renders a [safe read-only subset](docs/dsh-ui-support.md).

## Quick start: DSH Web plugin

Confirm that DSH Web works, then run as the same user:

```sh
dsh plugin --profile web add dsh-remote-plugin@latest
dsh plugin --profile web list --depth 0
```

1. Fully restart DSH Web, hard-refresh with Ctrl+F5, and use the left navigation's More → 手机连接（DSH Remote） to open pairing in a browser. A first-use card explains where to find it; older hosts keep a bottom-left connection button.
2. Confirm the gateway is running and open `http://127.0.0.1:8787/health` on the host.
3. Generate a connection QR in the plugin wizard or admin console and scan it in More → Hosts and connections → Scan to connect. The APK download QR only installs the app.
4. For manual pairing, use `http://PC-LAN-IP:8787` and the token. A phone's localhost refers to the phone.

The example targets the `web` profile; use your actual profile name. DSH Desktop uses its own plugin manager and requires a complete exit/reopen. Installing into Web does not install into Desktop. For a published candidate, use its exact `@<version>`; check npm before relying on `@next` or `@latest`.

For standalone gateways, multiple addresses, pinned versions and Git-source installation, see the [installation guide](docs/getting-started.md). A standalone executable can run with `--supervise`; defaults are `0.0.0.0:8787` and upstream `http://127.0.0.1:3080`.

> Pairing QR codes contain credentials. Use a trusted LAN or Tailscale; keep tokens private and avoid directly exposing the gateway to the public Internet.

## Screenshots

On upgrade, the app groups saved addresses by computer. A previously approved controller can resume its existing role. If prompted, open Settings → Phone connection → Connect phone on the computer, scan the code and compare the IDs. [Upgrade and recovery guide (Chinese)](docs/plans/0.10.1/upgrade-rc11.md)

Chromium captures of 0.10.1-rc.11 with isolated gateways and sample data. [Screenshot details](docs/screenshots/README.md)

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/mobile-home-0.10.1-rc.11.png" alt="Switch computers" width="270"><br><sub>Switch computers</sub></td>
    <td align="center"><img src="docs/screenshots/mobile-chat-0.10.1-rc.11.png" alt="Read and reply" width="270"><br><sub>Read and reply</sub></td>
    <td align="center"><img src="docs/screenshots/offline-chat-0.10.1-rc.11.png" alt="Offline history" width="270"><br><sub>Offline history</sub></td>
  </tr>
</table>

![Desktop workspace](docs/screenshots/desktop-chat-0.10.1-rc.11.png)

## Downloads and platform status

[Releases](https://github.com/Blank-not-black/dsh-Remote/releases) lists versions; [Latest](https://github.com/Blank-not-black/dsh-Remote/releases/latest) is the stable entry point. RCs are separate validation releases.

| Platform | Distribution |
| --- | --- |
| Android | `dsh-remote.apk`, Capacitor shell; permissions and device behavior need device validation |
| Windows x64 | `dsh-remote-win-x64.exe`, no separate Node installation |
| Linux x64 | `dsh-remote-linux-x64`, grant executable permission |
| Browser | Connect to the gateway for mobile/desktop WebUI |
| HarmonyOS | Version 0.9.4 includes an unsigned HAP for development emulators. For physical devices, [build and sign the app](docs/harmonyos-self-build.md). |
| macOS Apple Silicon | Release builds include `dsh-remote-macos-arm64`, ad-hoc signed without Apple notarization. Intel uses the plugin or source; see [installation](docs/getting-started.md#独立网关) |

The HarmonyOS development candidate **0.6.28-rc.1** (6273) improves connection diagnostics with newer gateways. It builds on **0.6.27** (6272), which fixed menu contrast after switching skins. The unsigned preview in v0.9.4 remains **0.6.27-rc.2** (6271). The previous project remains at **0.6.26**. Huawei invitation testing follows a separate release schedule.

Windows Desktop start/restart is experimental and requires a verified instance and trusted launch configuration. The gateway must stay online. The admin page offers per-user gateway startup at Windows sign-in or when the Linux systemd user manager starts. It is off by default. See [configuration and limits](docs/configuration.md).

## Documentation and development

Ordinary development and pull requests target **`dev`**; **`main`** is the release branch and remains the GitHub default. See [Contributing](CONTRIBUTING.md), [Code of conduct](CODE_OF_CONDUCT.md), [Security policy](SECURITY.md), and [Support](SUPPORT.md).

[Documentation index](docs/README.md) links installation, usage, configuration, troubleshooting, [plugin management](docs/plugin-center.md), [session insights](docs/plugin-insights.md), [development](docs/development.md), [modules](docs/modules/README.md), [compatibility](docs/compatibility.md), [release](docs/release.md), and [historical records](docs/archive/README.md).

The gateway has no runtime dependencies; the WebUI is plain JavaScript without a build step. The repository retains existing Capacitor/AndroidX and vendored browser assets. Add no new dependencies and follow [AGENTS.md](AGENTS.md). Edit root sources, then sync the plugin.

```sh
npm ci
npm run sync-plugin
npm run check
git diff --check
```

`npm run build-app` builds Android; `npm run publish` prepares local APK/update files and does not publish npm. `npm run release <version>` stages all non-ignored changes, commits, pushes and updates the tag; it requires the release scope to be accepted. Its `--dry-run` still writes local version files.

## Contributors and thanks

The offline credits list includes [Blank-not-black](https://github.com/Blank-not-black), [wikkd](https://github.com/wikkd), [anupamme](https://github.com/anupamme), and [liuchang-t](https://github.com/liuchang-t). See [GitHub Contributors](https://github.com/Blank-not-black/dsh-Remote/graphs/contributors) for the full history. This list is not a newly queried contribution ranking.

<details>
<summary>Plugin directories</summary>

[![dshbase listed](https://dshbase.com/badges/dsh-Remote.svg)](https://dshbase.com/plugins/dsh-Remote/)
[![dsh.so risk](https://www.dsh.so/badge/dsh-remote-2.svg)](https://www.dsh.so/artifact/dsh-remote-2/)
[![dsh.so install](https://www.dsh.so/badge/install/dsh-remote-2.svg)](https://www.dsh.so/artifact/dsh-remote-2/)
[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)
[![dsh-remote-plugin on dsh.fish](https://dsh.fish/a/dsh-remote-plugin/badge.svg)](https://dsh.fish/a/dsh-remote-plugin)
[![dshplugin.dev listed](https://dshplugin.dev/badges/blank-not-black-dsh-remote-plugin.svg)](https://dshplugin.dev/plugins/blank-not-black-dsh-remote-plugin)
[![dshfind](https://dshfind.com/api/badge/Blank-not-black/dsh-Remote)](https://dshfind.com/en/plugins/Blank-not-black/dsh-Remote?ref=badge)

</details>

## License

[MIT](LICENSE)
