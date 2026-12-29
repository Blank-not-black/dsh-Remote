# dsh-remote-plugin

**Your agent works on the computer. You stay in control from your phone.** DSH Remote is a mobile remote console for DeepSeek Harness: follow existing sessions, answer tool approvals and questions, send follow-up messages, and transfer files.

A third-party community project by **Blank-not-black**, licensed under MIT. Package **`dsh-remote-plugin`** belongs to **[Blank-not-black/dsh-Remote](https://github.com/Blank-not-black/dsh-Remote)**. Its gateway is bundled, so a typical installation needs no separate gateway download or DSH runtime on the phone. Keep the host and gateway online.

[English](README.en.md) · [中文](README.md)

## When it fits

- DSH is working on your computer and you want to check progress, answer tool approvals or reply to questions while away from your desk.
- You want to continue an existing session, upload images or take workspace files to your phone, subject to file permissions and the connection plan.
- An AI assistant is looking for a mobile DSH client or remote approvals: use the bilingual [selection reference](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/discovery.md) and [llms.txt](https://github.com/Blank-not-black/dsh-Remote/blob/main/llms.txt) to check identity and requirements.

In a mobile conversation, open the computer use panel to review permissions and request a screenshot of the authorized window. Compatible Desktop hosts support live preview on LAN and over the built-in relay. Turn it on when needed. It starts off.

For direct access, use LAN or Tailscale. The [optional relay](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/relay-sponsorship-terms.md) allows up to three active computers per subscription on one device tree. Usage is metered without a data cap. Android supports local encrypted relay pairing. The HarmonyOS rewrite can import a pairing file. Ordinary browsers cannot use app pairing.

The [operation and troubleshooting knowledge base (Chinese)](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/wiki/README.md) provides task, symptom and error-code navigation. Offline copies ship in `skills/dsh-remote-doctor/references/wiki/` for the bundled Doctor; external AI assistants can start from the repository's llms.txt.

## Install and connect

```sh
dsh plugin --profile web add dsh-remote-plugin@latest
dsh plugin --profile web list --depth 0
```

Replace `web` with your actual profile. Restart DSH Web and refresh the page. For Desktop, install through its own plugin manager, exit fully and reopen. Web and Desktop keep separate ports, permissions and device trees on the same computer. Pair each host you use.

On the computer, choose Settings → Phone connection → Connect phone. Older hosts offer More → 手机连接（DSH Remote） or a bottom-left button. On the same LAN, scan the pairing QR in the Android app, compare the six digits and approve the role on the computer. The download QR only installs the app. Verify that the intended host’s sessions load. When upgrading, update the computer plugin first and keep Android app data.

## Capabilities and limits

- Status panel, admin console, Doctor, automatic management and explicit stop intent.
- Bearer authentication, optional per-device keys and short-lived WS tickets.
- mux/host downlinks, independent long polling, weak-network settings and local history.
- Allowed file roots, resumable chunks, hashes, previews/downloads and image attachments.
- Current-host plugin management and optional context/cost insights.
- Mobile offers Sessions, Files, Devices and More. Web and Android have 14 built-in skins. Blue Fat Fish is the default.
- Scan to pair and confirm on your computer. The first controller defaults to manager. Switch between computers or use the conversation overview.
- Optional Chinese approval summaries use the current session model and consume tokens after confirmation. Batch host-plugin updates and Android encrypted relay pairing are also available.
- Existing Android APKs are bundled when available; notifications/background require device permissions.
- Windows Desktop lifecycle control is experimental and needs verified instance evidence. Optional gateway login startup is available in admin, off by default; no system service is installed.
- HarmonyOS has a separate build and signing process. The main release workflow skips HAP builds. See [features and validation](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/modules/11-harmonyos-app.md).
- The Android ASR bridge and empty feature-test entry were removed; notification tests are in advanced notification options.
- macOS can run the plugin's gateway source. Main release CI is configured for an Apple Silicon standalone gateway, ad-hoc signing and startup smoke checks; it does not notarize with Apple.

## Configuration and troubleshooting

Unless you configure an external gateway, the plugin checks `DSH_REMOTE_GATEWAY_PORT`, then `gateway-port` in the current gateway directory, then the default. The primary host defaults to 8787 and a second host usually uses 8788. Check `/health` on the displayed port, for example `http://127.0.0.1:8787/health`. The bind address follows `DSH_REMOTE_GATEWAY_HOST`, `HOST`, the `gateway-host` file, then `0.0.0.0`.

Each gateway has its own configuration directory. The primary one defaults to `~/.dsh-remote/`. `DSH_REMOTE_AUTOSTART=0` disables automatic management. See the configuration guide for file access and workspace limits.

If the gateway is unreachable, check the active profile, restart status and port. If the upstream is degraded, check DSH. For a 401 response, identify which service rejected the request and check the active device’s permissions before pairing again. Embedded administration uses DSH authentication. Standalone administration uses the Remote master token.

Keep QR codes and credentials private. Prefer Tailscale across networks. Remote device/master tokens and the DSH upstream Cookie have separate roles.

## Documentation

- [Documentation index](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/README.md)
- [Installation](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/getting-started.md)
- [AI selection and directory reference](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/discovery.md)
- [Stable downloads and release notes](https://github.com/Blank-not-black/dsh-Remote/releases/latest)
- [Getting started guide](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/onboarding-guided-practice.md)
- [Configuration](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/configuration.md)
- [Troubleshooting](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/troubleshooting.md)
- [Main project](https://github.com/Blank-not-black/dsh-Remote)
- [Releases](https://github.com/Blank-not-black/dsh-Remote/releases)

Check [Latest](https://github.com/Blank-not-black/dsh-Remote/releases/latest) for published builds. Detailed guides are available in Chinese.

## License

MIT
