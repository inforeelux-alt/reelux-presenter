import { get } from "svelte/store"
import { Main } from "../../types/IPC/Main"
import { receiveMain, requestMain, sendMain } from "../IPC/main"
import { categories, folders, googleAuthUser, groups, overlayCategories, overlays, projectTemplates, projects, scriptures, shows, showsCache, stageShows, styles, templateCategories, templates, themes, timers, variables } from "../stores"
import { newToast } from "./common"
import { ensureBuiltinScriptures } from "../components/drawer/bible/scripture"
import { loadShows } from "../components/helpers/setShow"

let initialized = false
let syncInterval: any = null

export function initGoogleAuthFrontend() {
    if (initialized) return
    initialized = true

    receiveMain(Main.GOOGLE_AUTH_STATE, (state: any) => {
        if (state && typeof state === "object") {
            googleAuthUser.set(state)
        }
    })

    receiveMain(Main.GOOGLE_SYNC_RELOAD, async (payload: any) => {
        if (!payload) return
        if (payload.SHOWS) {
            shows.set(payload.SHOWS)
            showsCache.set({})
        }
        if (payload.PROJECTS) {
            if (payload.PROJECTS.projects) projects.set(payload.PROJECTS.projects)
            if (payload.PROJECTS.folders) folders.set(payload.PROJECTS.folders)
            if (payload.PROJECTS.projectTemplates) projectTemplates.set(payload.PROJECTS.projectTemplates)
        }
        if (payload.OVERLAYS) overlays.set(payload.OVERLAYS)
        if (payload.TEMPLATES) templates.set(payload.TEMPLATES)
        if (payload.STAGE) stageShows.set(payload.STAGE)
        if (payload.THEMES) themes.set(payload.THEMES)
        if (payload.SYNCED_SETTINGS) {
            const s = payload.SYNCED_SETTINGS
            if (s.categories) categories.set(s.categories)
            if (s.overlayCategories) overlayCategories.set(s.overlayCategories)
            if (s.templateCategories) templateCategories.set(s.templateCategories)
            if (s.scriptures) scriptures.set(s.scriptures)
            if (s.styles) styles.set(s.styles)
            if (s.groups) groups.set(s.groups)
            if (s.timers) timers.set(s.timers)
            if (s.variables) variables.set(s.variables)
        }
        if (payload.SHOWS) {
            const ids = Object.keys(payload.SHOWS).slice(0, 30)
            if (ids.length) await loadShows(ids).catch(() => {})
        }
        ensureBuiltinScriptures()
    })

    requestMain(Main.GOOGLE_AUTH_STATE).then((state: any) => {
        if (state) googleAuthUser.set(state)
        if (state?.signedIn) {
            sendMain(Main.GOOGLE_SYNC_NOW, { mode: "merge" })
        }
    })

    if (!syncInterval) {
        syncInterval = setInterval(() => {
            if (get(googleAuthUser).signedIn) {
                sendMain(Main.GOOGLE_SYNC_NOW, { mode: "merge" })
            }
        }, 90_000)
    }
}

export async function triggerGoogleSignIn() {
    googleAuthUser.update((a) => ({ ...a, loading: true }))
    try {
        const res: any = await requestMain(Main.GOOGLE_SIGN_IN, undefined, undefined, 180_000)
        if (res?.state) googleAuthUser.set(res.state)
        if (res?.success) {
            newToast(`Signed in: ${res.state?.user?.email || "Google"}`)
        } else if (res?.error) {
            newToast(res.error)
        }
        return res
    } finally {
        googleAuthUser.update((a) => ({ ...a, loading: false }))
    }
}

export async function triggerGoogleSyncNow() {
    const res: any = await requestMain(Main.GOOGLE_SYNC_NOW, { mode: "merge" }, undefined, 120_000)
    if (res?.state) googleAuthUser.set(res.state)
    if (res?.success) newToast("Google Cloud synced!")
    else if (res?.error) newToast(res.error)
    return res
}

export async function triggerGoogleSignOut() {
    const state: any = await requestMain(Main.GOOGLE_SIGN_OUT)
    if (state) googleAuthUser.set(state)
    newToast("Signed out of Google")
}
