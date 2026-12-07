# Voice Tutor — phone app builds

This repository only builds the Android (`.apk`) and iPhone (`.ipa`) apps for the AI English Voice Tutor.
It holds the app's user interface and the GitHub Actions workflow. The tutor server, API keys and all
practice data stay on your own PC.

## Download
Open **Releases → latest**:
- **VoiceTutor.apk** (Android): open it on the phone and allow "Install unknown apps" for your browser or file manager.
- **VoiceTutor-unsigned.ipa** (iPhone/iPad): Apple only installs signed apps. Install it for free with
  [Sideloadly](https://sideloadly.io) or [AltStore](https://altstore.io) and your normal Apple ID. Free signing
  lasts 7 days, after which you re-sign it with the same tool. No paid developer account is needed.

## Use
1. On the PC, double-click `START_TUTOR.bat`.
2. Connect the phone to the same Wi-Fi.
3. Open the app and enter the address shown in the server window or in Settings → Devices, e.g. `http://192.168.0.100:3210`.

## Build
Every push to `main` (or **Actions → Build APK + IPA → Run workflow**) rebuilds both apps and refreshes the `latest` release.
