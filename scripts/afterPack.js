const { execFileSync } = require('node:child_process');
const path = require('node:path');

/**
 * Ensures macOS bundles keep a valid ad-hoc signature seal after Info.plist,
 * app icon, and bundle name modifications so Gatekeeper never flags "is damaged".
 */
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const appName = `${context.packager.appInfo.productFilename}.app`;
  const appPath = path.join(context.appOutDir, appName);
  try {
    execFileSync('xattr', ['-cr', appPath], { stdio: 'inherit' });
  } catch {
    // Ignore if no extended attributes exist
  }
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' });
};
