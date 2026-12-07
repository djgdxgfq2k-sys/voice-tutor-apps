// Adds microphone + local-network permissions to the generated native projects.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// ---------- Android ----------
const manifest = path.join(here, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
if (fs.existsSync(manifest)) {
  let m = fs.readFileSync(manifest, 'utf8');
  for (const perm of ['android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS', 'android.permission.INTERNET', 'android.permission.ACCESS_NETWORK_STATE']) {
    if (!m.includes(perm)) m = m.replace('</manifest>', `    <uses-permission android:name="${perm}" />\n</manifest>`);
  }
  if (!m.includes('usesCleartextTraffic')) m = m.replace('<application', '<application\n        android:usesCleartextTraffic="true"');
  fs.writeFileSync(manifest, m);
  console.log('Android manifest patched');
}

// ---------- iOS ----------
const plist = path.join(here, 'ios', 'App', 'App', 'Info.plist');
if (fs.existsSync(plist)) {
  let p = fs.readFileSync(plist, 'utf8');
  const add = (key, xml) => { if (!p.includes(`<key>${key}</key>`)) p = p.replace(/<\/dict>\s*<\/plist>\s*$/, `\t<key>${key}</key>\n\t${xml}\n</dict>\n</plist>\n`); };
  add('NSMicrophoneUsageDescription', '<string>Voice Tutor listens to you so you can practise speaking English.</string>');
  add('NSLocalNetworkUsageDescription', '<string>Voice Tutor connects to the tutor running on your computer in your home network.</string>');
  add('NSAppTransportSecurity', '<dict>\n\t\t<key>NSAllowsArbitraryLoads</key>\n\t\t<true/>\n\t\t<key>NSAllowsLocalNetworking</key>\n\t\t<true/>\n\t</dict>');
  fs.writeFileSync(plist, p);
  console.log('iOS Info.plist patched');
}
