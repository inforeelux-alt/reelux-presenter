import { app, shell } from "electron"
import crypto from "crypto"
import fs from "fs"
import { readdir, readFile, writeFile, mkdir, rm } from "fs/promises"
import http from "http"
import os from "os"
import path from "path"
import { getMainWindow } from ".."
import { Main } from "../../types/IPC/Main"
import { _store, getStore, storeFilesData } from "../data/store"
import { sendMain } from "../IPC/main"
import { getDataFolderPath } from "../utils/files"

export interface GoogleProfile {
    sub: string
    email: string
    name: string
    picture?: string | null
}

export interface GoogleAuthState {
    signedIn: boolean
    user: GoogleProfile | null
    sync: {
        status: "idle" | "syncing" | "synced" | "error"
        lastSyncAt?: number
        error?: string
        syncedShows?: number
        cloudUpdatedAt?: number
    }
}

interface StoredGoogleAccount {
    user: GoogleProfile
    accessToken: string
    refreshToken: string
    expiresAt: number
    driveFolderId?: string
    lastSyncAt?: number
}

interface GoogleAuthStore {
    currentSub: string | null
    lastWorkspaceOwnerSub: string | null
    accounts: Record<string, StoredGoogleAccount>
}

const GALLERY_BASE = "https://reelux-gallery.vercel.app"
const DRIVE_API = "https://www.googleapis.com/drive/v3"
const DRIVE_UPLOAD_API = "https://www.googleapis.com/upload/drive/v3"

const SYNC_STORES: (keyof typeof storeFilesData)[] = ["PROJECTS", "OVERLAYS", "TEMPLATES", "STAGE", "THEMES", "SYNCED_SETTINGS"]

let currentSyncStatus: GoogleAuthState["sync"] = { status: "idle" }
let syncTimer: NodeJS.Timeout | null = null
let activeSyncPromise: Promise<any> | null = null
let lastUploadedShowModified: Record<string, number> = {}

function escapeHtml(str: string) {
    return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;")
}

function replaceStore(key: keyof typeof storeFilesData, val: any) {
    const st = _store[key]
    if (!st) return
    st.store = val
}

function getAuthFilePath() {
    return path.join(app.getPath("userData"), "reelux-google-auth.json")
}

function getProfilesDir() {
    return path.join(app.getPath("userData"), "google-profiles")
}

function readAuthStore(): GoogleAuthStore {
    try {
        const raw = fs.readFileSync(getAuthFilePath(), "utf8")
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === "object") {
            return {
                currentSub: parsed.currentSub || null,
                lastWorkspaceOwnerSub: parsed.lastWorkspaceOwnerSub || null,
                accounts: parsed.accounts || {}
            }
        }
    } catch {}
    return { currentSub: null, lastWorkspaceOwnerSub: null, accounts: {} }
}

function writeAuthStore(data: GoogleAuthStore) {
    try {
        fs.mkdirSync(path.dirname(getAuthFilePath()), { recursive: true })
        fs.writeFileSync(getAuthFilePath(), JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 })
    } catch (err) {
        console.error("Failed to save Google auth store:", err)
    }
}

export function getGoogleAuthState(): GoogleAuthState {
    const store = readAuthStore()
    const acc = store.currentSub ? store.accounts[store.currentSub] : null
    return {
        signedIn: !!acc?.user?.sub,
        user: acc?.user || null,
        sync: {
            ...currentSyncStatus,
            lastSyncAt: currentSyncStatus.lastSyncAt || acc?.lastSyncAt
        }
    }
}

function emitAuthState() {
    try {
        sendMain(Main.GOOGLE_AUTH_STATE, getGoogleAuthState())
    } catch {}
}

async function ensureValidAccessToken(sub: string): Promise<string | null> {
    const store = readAuthStore()
    const acc = store.accounts[sub]
    if (!acc) return null

    if (acc.accessToken && Date.now() < (acc.expiresAt || 0) - 60_000) {
        return acc.accessToken
    }
    if (!acc.refreshToken) return acc.accessToken || null

    try {
        const resp = await fetch(`${GALLERY_BASE}/api/presenter/auth/refresh`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ refresh_token: acc.refreshToken })
        })
        if (!resp.ok) return acc.accessToken || null
        const data: any = await resp.json()
        if (data?.access_token) {
            acc.accessToken = data.access_token
            acc.expiresAt = Date.now() + Number(data.expires_in || 3600) * 1000
            store.accounts[sub] = acc
            writeAuthStore(store)
            return acc.accessToken
        }
    } catch (err) {
        console.error("Google token refresh failed:", err)
    }
    return acc.accessToken || null
}

async function snapshotWorkspaceToProfile(sub: string) {
    if (!sub) return
    const profileDir = path.join(getProfilesDir(), sub)
    const showsOutDir = path.join(profileDir, "shows")
    await mkdir(showsOutDir, { recursive: true })

    const snapshotStores: Record<string, any> = {
        SHOWS: getStore("SHOWS")
    }
    for (const key of SYNC_STORES) {
        snapshotStores[key] = getStore(key)
    }
    await writeFile(path.join(profileDir, "stores.json"), JSON.stringify(snapshotStores), "utf8")

    const showsPath = getDataFolderPath("shows")
    try {
        const files = await readdir(showsPath)
        await Promise.all(
            files
                .filter((f) => f.endsWith(".show"))
                .map(async (f) => {
                    const content = await readFile(path.join(showsPath, f), "utf8")
                    await writeFile(path.join(showsOutDir, f), content, "utf8")
                })
        )
    } catch {}
}

async function clearAndLoadProfileWorkspace(sub: string) {
    const showsPath = getDataFolderPath("shows")
    await mkdir(showsPath, { recursive: true })

    // Remove previous account's show files from active workspace before loading new user's workspace
    try {
        const existingFiles = await readdir(showsPath)
        await Promise.all(existingFiles.filter((f) => f.endsWith(".show")).map((f) => rm(path.join(showsPath, f), { force: true })))
    } catch {}

    const profileDir = path.join(getProfilesDir(), sub)
    if (fs.existsSync(path.join(profileDir, "stores.json"))) {
        try {
            const raw = await readFile(path.join(profileDir, "stores.json"), "utf8")
            const stores = JSON.parse(raw)
            if (stores.SHOWS) replaceStore("SHOWS", stores.SHOWS)
            for (const key of SYNC_STORES) {
                if (stores[key]) replaceStore(key, stores[key])
            }
            const profileShowsDir = path.join(profileDir, "shows")
            if (fs.existsSync(profileShowsDir)) {
                const files = await readdir(profileShowsDir)
                await Promise.all(
                    files
                        .filter((f) => f.endsWith(".show"))
                        .map(async (f) => {
                            const content = await readFile(path.join(profileShowsDir, f), "utf8")
                            await writeFile(path.join(showsPath, f), content, "utf8")
                        })
                )
            }
            return
        } catch {}
    }

    // Fresh local slate for this Google user before pulling from their Google Drive
    replaceStore("SHOWS", {})
    replaceStore("PROJECTS", { projects: {}, folders: {}, projectTemplates: {} })
    replaceStore("OVERLAYS", {})
    replaceStore("TEMPLATES", {})
    replaceStore("STAGE", {})
}

async function findOrCreateDriveFolder(token: string, sub: string, cachedFolderId?: string): Promise<string> {
    if (cachedFolderId) {
        try {
            const check = await fetch(`${DRIVE_API}/files/${encodeURIComponent(cachedFolderId)}?fields=id,trashed`, {
                headers: { Authorization: `Bearer ${token}` }
            })
            if (check.ok) {
                const f: any = await check.json()
                if (f?.id && !f.trashed) return f.id
            }
        } catch {}
    }

    const folderName = `Reelux.presenter Cloud (${sub.slice(0, 12)})`
    const q = `mimeType='application/vnd.google-apps.folder' and name='${folderName.replace(/'/g, "\\'")}' and trashed=false`
    const searchResp = await fetch(`${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=5`, {
        headers: { Authorization: `Bearer ${token}` }
    })
    if (searchResp.ok) {
        const searchData: any = await searchResp.json()
        if (searchData?.files?.[0]?.id) return searchData.files[0].id
    }

    const createResp = await fetch(`${DRIVE_API}/files`, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            name: folderName,
            mimeType: "application/vnd.google-apps.folder",
            description: "Reelux.presenter automatic multi-device cloud sync workspace"
        })
    })
    const created: any = await createResp.json()
    if (!createResp.ok || !created?.id) throw new Error(created?.error?.message || "Failed to create Google Drive folder")
    return created.id
}

async function listFolderFiles(token: string, folderId: string): Promise<Map<string, { id: string; name: string; modifiedTime: string }>> {
    const map = new Map<string, { id: string; name: string; modifiedTime: string }>()
    let pageToken = ""
    do {
        const q = `'${folderId}' in parents and trashed=false`
        const url = `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=nextPageToken,files(id,name,modifiedTime)&pageSize=500${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`
        const resp = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
        if (!resp.ok) break
        const data: any = await resp.json()
        for (const f of data?.files || []) {
            if (f?.name && f?.id) map.set(f.name, f)
        }
        pageToken = data?.nextPageToken || ""
    } while (pageToken)
    return map
}

async function downloadDriveJson(token: string, fileId: string): Promise<any | null> {
    const resp = await fetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`, {
        headers: { Authorization: `Bearer ${token}` }
    })
    if (!resp.ok) return null
    return await resp.json()
}

async function upsertDriveJson(token: string, folderId: string, existingFileId: string | undefined, fileName: string, payloadObj: any): Promise<string> {
    const boundary = `-------reelux${crypto.randomBytes(8).toString("hex")}`
    const metadata = existingFileId ? { name: fileName } : { name: fileName, parents: [folderId] }
    const body =
        `--${boundary}\r\n` +
        `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
        `${JSON.stringify(metadata)}\r\n` +
        `--${boundary}\r\n` +
        `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
        `${JSON.stringify(payloadObj)}\r\n` +
        `--${boundary}--`

    const url = existingFileId
        ? `${DRIVE_UPLOAD_API}/files/${encodeURIComponent(existingFileId)}?uploadType=multipart&fields=id`
        : `${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id`

    const resp = await fetch(url, {
        method: existingFileId ? "PATCH" : "POST",
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": `multipart/related; boundary=${boundary}`
        },
        body
    })
    const json: any = await resp.json()
    if (!resp.ok) throw new Error(json?.error?.message || `Failed to upload ${fileName}`)
    return json.id
}

function mergeKeyRecords(localObj: Record<string, any>, cloudObj: Record<string, any>, preferCloudKeys = false) {
    const merged: Record<string, any> = preferCloudKeys ? { ...localObj, ...cloudObj } : { ...cloudObj, ...localObj }
    for (const key of new Set([...Object.keys(localObj || {}), ...Object.keys(cloudObj || {})])) {
        const l = localObj?.[key]
        const c = cloudObj?.[key]
        if (l && c && typeof l === "object" && typeof c === "object") {
            const lMod = Number(l.modified || l.timestamps?.modified || 0)
            const cMod = Number(c.modified || c.timestamps?.modified || 0)
            if (cMod > lMod) merged[key] = c
            else if (lMod > cMod) merged[key] = l
        }
    }
    return merged
}

export async function googleSignIn(): Promise<{ success: boolean; state: GoogleAuthState; error?: string }> {
    return new Promise((resolve) => {
        const nonce = crypto.randomBytes(16).toString("hex")
        let settled = false

        const server = http.createServer(async (req, res) => {
            try {
                const reqUrl = new URL(req.url || "/", "http://127.0.0.1")
                if (reqUrl.pathname !== "/callback") {
                    res.writeHead(404)
                    res.end("Not found")
                    return
                }

                let errParam = reqUrl.searchParams.get("error")
                let payloadParam = reqUrl.searchParams.get("payload")

                if (req.method === "POST" && !payloadParam) {
                    const chunks: Buffer[] = []
                    for await (const ch of req) chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch))
                    const rawBody = Buffer.concat(chunks).toString("utf8")
                    if (rawBody.trim().startsWith("{")) {
                        try {
                            const j = JSON.parse(rawBody)
                            if (j?.payload) payloadParam = j.payload
                        } catch {}
                    } else {
                        const params = new URLSearchParams(rawBody)
                        payloadParam = params.get("payload") || payloadParam
                        errParam = params.get("error") || errParam
                    }
                }

                if (errParam || !payloadParam) {
                    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
                    res.end(`<!doctype html><html><body style="font-family:system-ui;background:#0f172a;color:#fff;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>Google Sign-In Cancelled</h2><p>${escapeHtml(errParam || "Missing payload")}</p></div></body></html>`)
                    if (!settled) {
                        settled = true
                        clearTimeout(timeout)
                        server.close()
                        resolve({ success: false, state: getGoogleAuthState(), error: errParam || "Sign-in cancelled" })
                    }
                    return
                }

                const parsed = JSON.parse(Buffer.from(payloadParam, "base64url").toString("utf8"))
                if (parsed?.nonce !== nonce || !parsed?.user?.sub || !parsed?.tokens?.access_token) {
                    res.writeHead(400, { "Content-Type": "text/plain" })
                    res.end("Invalid OAuth response")
                    return
                }

                const user: GoogleProfile = {
                    sub: String(parsed.user.sub),
                    email: String(parsed.user.email || ""),
                    name: String(parsed.user.name || parsed.user.email || "Google User"),
                    picture: parsed.user.picture || null
                }

                const store = readAuthStore()
                const prevOwner = store.lastWorkspaceOwnerSub

                if (prevOwner && prevOwner !== user.sub) {
                    await snapshotWorkspaceToProfile(prevOwner)
                    await clearAndLoadProfileWorkspace(user.sub)
                    lastUploadedShowModified = {}
                }

                const prevAcc = store.accounts[user.sub]
                store.accounts[user.sub] = {
                    user,
                    accessToken: parsed.tokens.access_token,
                    refreshToken: parsed.tokens.refresh_token || prevAcc?.refreshToken || "",
                    expiresAt: Date.now() + Number(parsed.tokens.expires_in || 3600) * 1000,
                    driveFolderId: prevAcc?.driveFolderId,
                    lastSyncAt: prevAcc?.lastSyncAt
                }
                store.currentSub = user.sub
                store.lastWorkspaceOwnerSub = user.sub
                writeAuthStore(store)

                res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
                res.end(
                    `<!doctype html><html><body style="font-family:-apple-system,system-ui;background:#0b1120;color:#f8fafc;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center;padding:32px;border:1px solid #334155;border-radius:16px;background:#111827;max-width:420px"><div style="font-size:40px;margin-bottom:8px">✓</div><h2 style="margin:0 0 8px">Signed in to Reelux.presenter</h2><p style="color:#94a3b8;margin:0">${escapeHtml(user.email)}</p><p style="color:#64748b;font-size:13px;margin-top:16px">You can close this tab and return to Reelux.presenter.</p></div></body></html>`
                )

                const win = getMainWindow()
                if (win && !win.isDestroyed()) {
                    if (win.isMinimized()) win.restore()
                    win.show()
                    win.focus()
                }

                emitAuthState()
                await googleSyncNow("merge").catch(() => {})

                if (!settled) {
                    settled = true
                    clearTimeout(timeout)
                    server.close()
                    resolve({ success: true, state: getGoogleAuthState() })
                }
            } catch (e: any) {
                if (!settled) {
                    settled = true
                    clearTimeout(timeout)
                    server.close()
                    resolve({ success: false, state: getGoogleAuthState(), error: e?.message || "Google sign-in failed" })
                }
            }
        })

        const timeout = setTimeout(() => {
            if (!settled) {
                settled = true
                server.close()
                resolve({ success: false, state: getGoogleAuthState(), error: "Sign-in timed out. Please try again." })
            }
        }, 3 * 60 * 1000)

        server.listen(0, "127.0.0.1", () => {
            const addr = server.address() as any
            const port = addr?.port
            if (!port) {
                settled = true
                clearTimeout(timeout)
                server.close()
                resolve({ success: false, state: getGoogleAuthState(), error: "Failed to start OAuth callback listener" })
                return
            }
            const startUrl = `${GALLERY_BASE}/api/auth/google/start?app=presenter&port=${port}&nonce=${nonce}`
            shell.openExternal(startUrl)
        })
    })
}

export async function googleSignOut(): Promise<GoogleAuthState> {
    const store = readAuthStore()
    if (store.currentSub) {
        await snapshotWorkspaceToProfile(store.currentSub).catch(() => {})
    }
    store.currentSub = null
    writeAuthStore(store)
    currentSyncStatus = { status: "idle" }
    emitAuthState()
    return getGoogleAuthState()
}

export function scheduleGoogleSync(delayMs = 5000) {
    const store = readAuthStore()
    if (!store.currentSub) return
    if (syncTimer) clearTimeout(syncTimer)
    syncTimer = setTimeout(() => {
        syncTimer = null
        googleSyncNow("merge").catch((err) => console.error("Auto Google sync failed:", err))
    }, delayMs)
}

export async function googleSyncNow(mode: "merge" | "upload" | "download" = "merge"): Promise<{ success: boolean; state: GoogleAuthState; changed?: boolean; error?: string }> {
    if (activeSyncPromise) return await activeSyncPromise

    activeSyncPromise = (async () => {
        const store = readAuthStore()
        const sub = store.currentSub
        if (!sub || !store.accounts[sub]) {
            return { success: false, state: getGoogleAuthState(), error: "Not signed in with Google" }
        }

        currentSyncStatus = { ...currentSyncStatus, status: "syncing", error: undefined }
        emitAuthState()

        try {
            const token = await ensureValidAccessToken(sub)
            if (!token) throw new Error("Google session expired. Please sign in again.")

            const acc = store.accounts[sub]
            const folderId = await findOrCreateDriveFolder(token, sub, acc.driveFolderId)
            if (acc.driveFolderId !== folderId) {
                acc.driveFolderId = folderId
                store.accounts[sub] = acc
                writeAuthStore(store)
            }

            const filesMap = await listFolderFiles(token, folderId)
            const metaFile = filesMap.get(`workspace-meta-${sub}.json`)
            const cloudMeta: any = metaFile && mode !== "upload" ? await downloadDriveJson(token, metaFile.id) : null

            const showsPath = getDataFolderPath("shows")
            await mkdir(showsPath, { recursive: true })

            const localShowsIndex = { ...(getStore("SHOWS") || {}) } as Record<string, any>
            const localShowDataMap = new Map<string, any>()
            try {
                const showFiles = await readdir(showsPath)
                await Promise.all(
                    showFiles
                        .filter((f) => f.endsWith(".show"))
                        .map(async (f) => {
                            try {
                                const parsed = JSON.parse(await readFile(path.join(showsPath, f), "utf8"))
                                if (Array.isArray(parsed) && parsed[0] && parsed[1]) {
                                    localShowDataMap.set(parsed[0], { fileName: f, data: parsed[1] })
                                }
                            } catch {}
                        })
                )
            } catch {}

            let changedLocally = false
            const mergedShowIndex: Record<string, any> = { ...localShowsIndex }
            const cloudShowIndex: Record<string, any> = cloudMeta?.showIndex || {}

            // 1. Download new or newer shows from Google Drive
            const toDownload: string[] = []
            for (const [id, cMeta] of Object.entries(cloudShowIndex)) {
                const lMeta = localShowsIndex[id]
                const cMod = Number((cMeta as any)?.timestamps?.modified || (cMeta as any)?.timestamps?.created || 0)
                const lMod = Number(lMeta?.timestamps?.modified || lMeta?.timestamps?.created || 0)
                if (!lMeta || !localShowDataMap.has(id) || mode === "download" || cMod > lMod) {
                    toDownload.push(id)
                }
            }

            const BATCH = 6
            for (let i = 0; i < toDownload.length; i += BATCH) {
                const chunk = toDownload.slice(i, i + BATCH)
                await Promise.all(
                    chunk.map(async (id) => {
                        const driveEntry = filesMap.get(`show-${id}.json`)
                        if (!driveEntry) return
                        const payload = await downloadDriveJson(token, driveEntry.id)
                        if (!Array.isArray(payload) || !payload[1]) return
                        const showObj = payload[1]
                        const oldEntry = localShowDataMap.get(id)
                        const safeName = String(showObj.name || id).replace(/[/\\?%*:|"<>]/g, "_")
                        const conflictingOther = Array.from(localShowDataMap.entries()).some(([otherId, e]) => otherId !== id && e.fileName === `${safeName}.show`)
                        const outName = conflictingOther ? `${safeName}_${id.slice(0, 6)}.show` : `${safeName}.show`
                        if (oldEntry?.fileName && oldEntry.fileName !== outName) {
                            await rm(path.join(showsPath, oldEntry.fileName), { force: true }).catch(() => {})
                        }
                        await writeFile(path.join(showsPath, outName), JSON.stringify([id, showObj]), "utf8")
                        localShowDataMap.set(id, { fileName: outName, data: showObj })
                        mergedShowIndex[id] = cloudShowIndex[id] || {
                            name: showObj.name || id,
                            category: showObj.category || null,
                            timestamps: showObj.timestamps || {}
                        }
                        lastUploadedShowModified[id] = Number(showObj?.timestamps?.modified || showObj?.timestamps?.created || 1)
                        changedLocally = true
                    })
                )
            }

            // 2. Upload new or newer local shows to Google Drive
            if (mode !== "download") {
                const toUpload: { id: string; showObj: any; mod: number }[] = []
                for (const [id, entry] of localShowDataMap.entries()) {
                    const showObj = entry.data
                    const lMod = Number(showObj?.timestamps?.modified || showObj?.timestamps?.created || 1)
                    const cMeta = cloudShowIndex[id]
                    const cMod = Number(cMeta?.timestamps?.modified || cMeta?.timestamps?.created || 0)
                    if (!cMeta || !filesMap.has(`show-${id}.json`) || (lMod > cMod && lastUploadedShowModified[id] !== lMod)) {
                        toUpload.push({ id, showObj, mod: lMod })
                    }
                }

                for (let i = 0; i < toUpload.length; i += BATCH) {
                    const chunk = toUpload.slice(i, i + BATCH)
                    await Promise.all(
                        chunk.map(async ({ id, showObj, mod }) => {
                            const fName = `show-${id}.json`
                            const existing = filesMap.get(fName)
                            const newId = await upsertDriveJson(token, folderId, existing?.id, fName, [id, showObj])
                            filesMap.set(fName, { id: newId, name: fName, modifiedTime: new Date().toISOString() })
                            lastUploadedShowModified[id] = mod
                        })
                    )
                }
            }

            if (changedLocally) {
                replaceStore("SHOWS", mergedShowIndex)
            }

            // 3. Merge & sync structured stores (projects, folders, templates, overlays, stage, themes, scriptures, categories)
            const localStoresPayload: Record<string, any> = {}
            const mergedStoresPayload: Record<string, any> = {}

            const cloudNewerThanLocalSync = Number(cloudMeta?.updatedAt || 0) > Number(acc.lastSyncAt || 0)

            for (const key of SYNC_STORES) {
                const localVal = getStore(key) || {}
                localStoresPayload[key] = localVal
                const cloudVal = cloudMeta?.stores?.[key]
                if (!cloudVal || mode === "upload") {
                    mergedStoresPayload[key] = localVal
                } else if (mode === "download") {
                    mergedStoresPayload[key] = cloudVal
                    replaceStore(key, cloudVal)
                    changedLocally = true
                } else if (key === "PROJECTS") {
                    const mergedProjects = {
                        projects: mergeKeyRecords(localVal.projects || {}, cloudVal.projects || {}, cloudNewerThanLocalSync),
                        folders: cloudNewerThanLocalSync ? { ...(localVal.folders || {}), ...(cloudVal.folders || {}) } : { ...(cloudVal.folders || {}), ...(localVal.folders || {}) },
                        projectTemplates: cloudNewerThanLocalSync ? { ...(localVal.projectTemplates || {}), ...(cloudVal.projectTemplates || {}) } : { ...(cloudVal.projectTemplates || {}), ...(localVal.projectTemplates || {}) }
                    }
                    mergedStoresPayload[key] = mergedProjects
                    if (JSON.stringify(mergedProjects) !== JSON.stringify(localVal)) {
                        replaceStore(key, mergedProjects)
                        changedLocally = true
                    }
                } else if (key === "SYNCED_SETTINGS") {
                    const nextSynced = { ...localVal }
                    for (const subKey of ["categories", "scriptures", "styles", "groups", "overlayCategories", "templateCategories", "timers", "variables"]) {
                        if (cloudVal[subKey] || localVal[subKey]) {
                            nextSynced[subKey] = cloudNewerThanLocalSync
                                ? { ...(localVal[subKey] || {}), ...(cloudVal[subKey] || {}) }
                                : { ...(cloudVal[subKey] || {}), ...(localVal[subKey] || {}) }
                        }
                    }
                    mergedStoresPayload[key] = nextSynced
                    if (JSON.stringify(nextSynced) !== JSON.stringify(localVal)) {
                        replaceStore(key, nextSynced)
                        changedLocally = true
                    }
                } else {
                    const mergedObj = mergeKeyRecords(localVal, cloudVal, cloudNewerThanLocalSync)
                    mergedStoresPayload[key] = mergedObj
                    if (JSON.stringify(mergedObj) !== JSON.stringify(localVal)) {
                        replaceStore(key, mergedObj)
                        changedLocally = true
                    }
                }
            }

            // 4. Push updated workspace manifest to Google Drive
            const nextMeta = {
                sub,
                email: acc.user.email,
                updatedAt: Date.now(),
                updatedByDevice: os.hostname(),
                showIndex: mergedShowIndex,
                stores: mergedStoresPayload
            }
            if (mode !== "download") {
                await upsertDriveJson(token, folderId, metaFile?.id, `workspace-meta-${sub}.json`, nextMeta)
            }

            await snapshotWorkspaceToProfile(sub).catch(() => {})

            const syncedCount = Object.keys(mergedShowIndex).length
            acc.lastSyncAt = Date.now()
            store.accounts[sub] = acc
            writeAuthStore(store)

            currentSyncStatus = {
                status: "synced",
                lastSyncAt: acc.lastSyncAt,
                syncedShows: syncedCount,
                cloudUpdatedAt: cloudMeta?.updatedAt || acc.lastSyncAt
            }
            emitAuthState()

            if (changedLocally) {
                sendMain(Main.GOOGLE_SYNC_RELOAD, {
                    SHOWS: mergedShowIndex,
                    PROJECTS: getStore("PROJECTS"),
                    OVERLAYS: getStore("OVERLAYS"),
                    TEMPLATES: getStore("TEMPLATES"),
                    STAGE: getStore("STAGE"),
                    THEMES: getStore("THEMES"),
                    SYNCED_SETTINGS: getStore("SYNCED_SETTINGS")
                })
            }

            return { success: true, state: getGoogleAuthState(), changed: changedLocally }
        } catch (err: any) {
            currentSyncStatus = {
                status: "error",
                lastSyncAt: currentSyncStatus.lastSyncAt,
                error: err?.message || "Sync failed"
            }
            emitAuthState()
            return { success: false, state: getGoogleAuthState(), error: err?.message || "Sync failed" }
        } finally {
            activeSyncPromise = null
        }
    })()

    return await activeSyncPromise
}
