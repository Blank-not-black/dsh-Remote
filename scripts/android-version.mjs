import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const RELEASE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-rc\.[1-9]\d*(?:-dev\.[1-9]\d*)?)?$(?![\s\S])/

// Android's upgrade counter is independent of the user-facing semantic version.
export function androidVersion(version, versionCode) {
  if (typeof version !== 'string' || !RELEASE_VERSION.test(version)) throw new Error('Invalid Android release version: ' + version)
  if (!Number.isInteger(versionCode) || versionCode <= 0 || versionCode > 2100000000) throw new Error('androidVersionCode must be an integer in 1..2100000000')
  // Keep the exact compound prerelease for NativeUpdate, preserving the historical plain RC name.
  return { versionName: version.includes('-dev.') ? version : version.replace('-', '.'), versionCode }
}

export function releaseAndroidVersion(pkg, targetVersion) {
  androidVersion(pkg.version, pkg.androidVersionCode)
  return androidVersion(targetVersion, pkg.androidVersionCode + (targetVersion === pkg.version ? 0 : 1))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(androidVersion(process.argv[2], /^\d+$/.test(process.argv[3] || '') ? Number(process.argv[3]) : NaN))) }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}
