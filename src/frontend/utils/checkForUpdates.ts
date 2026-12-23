import { get } from "svelte/store"
import { activePopup, alertUpdates, isDev, popupData, special } from "./../stores"

interface UpdateData {
    latestVersion: string
    changelog: string
    hasUpdate: boolean
}

function parseSemver(ver: string): [number, number, number, string] | null {
    const cleaned = String(ver || "").trim().replace(/^v/i, "")
    const m = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/)
    if (!m) return null
    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] || ""]
}

function isNewerVersion(candidate: string, current: string): boolean {
    const a = parseSemver(candidate)
    const b = parseSemver(current)
    if (!a || !b) return false
    for (let i = 0; i < 3; i++) {
        if ((a[i] as number) > (b[i] as number)) return true
        if ((a[i] as number) < (b[i] as number)) return false
    }
    // Same numeric x.y.z: stable (empty prerelease) > prerelease
    if (!a[3] && b[3]) return true
    return false
}

export async function getUpdateData(currentVersion: string, includeBeta: boolean): Promise<UpdateData> {
    const response = await fetch("https://api.github.com/repos/inforeelux-alt/reelux-presenter/releases", { signal: AbortSignal.timeout(15_000) })
    const data = await response.json()
    if (!Array.isArray(data)) return { latestVersion: "", changelog: "", hasUpdate: false }

    // Ignore rolling "latest" non-semver tags so it never displays "vatest"
    const semverReleases = data.filter((a: any) => a && a.draft === false && parseSemver(a.tag_name || ""))
    if (!semverReleases.length) {
        return { latestVersion: "", changelog: "", hasUpdate: false }
    }

    const latestAll = semverReleases[0]
    const latestRelease = semverReleases.find((a: any) => a.prerelease === false) || latestAll

    const latestVersionAll = String(latestAll?.tag_name || "").replace(/^v/i, "")
    const latestVersionStable = String(latestRelease?.tag_name || "").replace(/^v/i, "") || latestVersionAll
    const latestVersion = includeBeta ? latestVersionAll : latestVersionStable
    const changelog = includeBeta ? latestAll?.body || "" : latestRelease?.body || latestAll?.body || ""

    return {
        latestVersion,
        changelog,
        hasUpdate: isNewerVersion(latestVersion, currentVersion)
    }
}

export function checkForUpdates(currentVersion: string) {
    if (get(isDev) || get(alertUpdates) === false) return
    const includeBeta = currentVersion.includes("-beta") || get(special).betaVersionAlert

    getUpdateData(currentVersion, includeBeta)
        .then(({ latestVersion, changelog, hasUpdate }) => {
            if (get(activePopup) !== null) return
            if (!hasUpdate) return

            popupData.set({ changelog, latestVersion })
            activePopup.set("new_update")
        })
        .catch((error) => {
            console.warn(error)
        })
}
