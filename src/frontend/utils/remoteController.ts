import { get as getStore } from "svelte/store"
import { OutputHelper } from "../components/helpers/OutputHelper"
import { clearAll, restoreOutput } from "../components/output/clear"
import { getAllActiveOutputIds, getFirstActiveOutput } from "../components/helpers/output"
import { activeShow, outputs, outputCache, showsCache, special } from "../stores"
import { _show } from "../components/helpers/shows"
import { getSlideText } from "../components/edit/scripts/textStyle"

const CLOUD_RELAY_BASE = "https://reelux-gallery.vercel.app/api/presenter/remote"

const commands: Record<string, (data?: any) => void> = {
    next: () => OutputHelper.advanceOutputs("next"),
    prev: () => OutputHelper.advanceOutputs("previous"),
    previous: () => OutputHelper.advanceOutputs("previous"),
    clear: () => {
        const out = getFirstActiveOutput()
        if (!out?.out?.slide && Object.keys(getStore(outputCache) || {}).length) restoreOutput()
        else clearAll(true)
    },
    black: () => {
        const out = getFirstActiveOutput()
        if (!out?.out?.slide && Object.keys(getStore(outputCache) || {}).length) restoreOutput()
        else clearAll(true)
    },
    goto: (idx: number) => {
        const out = getFirstActiveOutput()
        const outSlide = out?.out?.slide
        const showId = outSlide?.id || getStore(activeShow)?.id
        if (!out?.id || !showId) return
        const show = getStore(showsCache)[showId]
        const layoutId = outSlide?.layout || show?.settings?.activeLayout
        const layoutSlides = show?.layouts?.[layoutId]?.slides || []
        const targetIdx = Math.max(0, Math.min(layoutSlides.length - 1, Number(idx) || 0))
        OutputHelper.playSlide(out.id, { id: showId, layout: layoutId, index: targetIdx })
    }
}

let activeLoopToken = 0
let pollAbort: AbortController | null = null
let unsubOutputs: (() => void) | null = null
let unsubShows: (() => void) | null = null
let unsubActiveShow: (() => void) | null = null
let lastAfterTs = 0
let lastPushSig = ""
let pushInFlight = false
let pushPending = false
let activeCode = ""
const seenCmdIds = new Set<string>()

export function normalizeRemoteCode(id?: string) {
    const clean = String(id || "").replace(/[^a-zA-Z0-9_-]/g, "").toUpperCase().slice(0, 16)
    return clean.length >= 6 ? clean : `RLX${Math.random().toString(36).substring(2, 8).toUpperCase()}`
}

async function pushCloudState(code: string, force = false) {
    if (!code) return
    if (pushInFlight) {
        pushPending = true
        return
    }
    try {
        const out = getFirstActiveOutput()
        const outSlide = out?.out?.slide
        const showId = outSlide?.id || getStore(activeShow)?.id || ""
        const show = showId ? getStore(showsCache)[showId] : null
        const layoutId = outSlide?.layout || show?.settings?.activeLayout || ""
        const layoutSlides = show?.layouts?.[layoutId]?.slides || []
        const slides = layoutSlides.map((ref: any, idx: number) => {
            const slide = show?.slides?.[ref.id]
            const text = slide ? getSlideText(slide) : ""
            return { label: slide?.group || `Slide ${idx + 1}`, text: text || ref.id }
        })
        const slideIdx = Number(outSlide?.index ?? 0)
        const cueTitle = show?.name || "Reelux.presenter"
        const black = !outSlide
        const sig = `${code}|${cueTitle}|${slideIdx}|${slides.length}|${black ? 1 : 0}`
        if (!force && sig === lastPushSig) return
        lastPushSig = sig
        pushInFlight = true
        await fetch(`${CLOUD_RELAY_BASE}/state?code=${encodeURIComponent(code)}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                cueTitle,
                slideIdx,
                slides,
                slide: slides[slideIdx] || null,
                nextSlide: slides[slideIdx + 1] || null,
                black,
                clearText: false,
                cleared: black
            })
        })
    } catch {
        // non-blocking cloud relay sync
    } finally {
        pushInFlight = false
        if (pushPending) {
            pushPending = false
            void pushCloudState(activeCode, true)
        }
    }
}

async function runLongPollLoop(code: string, token: number) {
    while (token === activeLoopToken) {
        const ctrl = new AbortController()
        pollAbort = ctrl
        try {
            const url = `${CLOUD_RELAY_BASE}/cmds?code=${encodeURIComponent(code)}&after=${lastAfterTs}&wait=12000`
            const r = await fetch(url, { signal: ctrl.signal })
            if (token !== activeLoopToken) return
            if (!r.ok) {
                await new Promise((res) => setTimeout(res, 400))
                continue
            }
            const data = await r.json()
            const list = Array.isArray(data?.cmds) ? data.cmds : []
            let executed = false
            for (const cmd of list) {
                const cid = String(cmd?.id || "")
                if (cid && seenCmdIds.has(cid)) continue
                if (cid) {
                    seenCmdIds.add(cid)
                    if (seenCmdIds.size > 200) seenCmdIds.clear()
                }
                if (typeof cmd?.ts === "number" && cmd.ts > lastAfterTs) lastAfterTs = cmd.ts
                const act = String(cmd?.action || "").toLowerCase()
                if (act && commands[act]) {
                    commands[act](cmd?.slideIdx ?? cmd?.index ?? 0)
                    executed = true
                }
            }
            if (executed) void pushCloudState(code, true)
        } catch (err: any) {
            if (ctrl.signal.aborted || token !== activeLoopToken) return
            await new Promise((res) => setTimeout(res, 350))
        }
    }
}

export async function startRemoteController(id?: string) {
    const code = normalizeRemoteCode(id ?? getStore(special).remoteControllerId)
    if (getStore(special).remoteControllerId !== code) {
        special.update((a) => ({ ...a, remoteControllerId: code, remoteController: true }))
    }

    await stopRemoteController()
    activeCode = code
    lastPushSig = ""
    lastAfterTs = Date.now() - 1000
    seenCmdIds.clear()
    const token = ++activeLoopToken

    void pushCloudState(code, true)
    unsubOutputs = outputs.subscribe(() => {
        void pushCloudState(code)
    })
    unsubShows = showsCache.subscribe(() => {
        void pushCloudState(code)
    })
    unsubActiveShow = activeShow.subscribe(() => {
        void pushCloudState(code)
    })

    void runLongPollLoop(code, token)
}

export async function stopRemoteController(_id?: string) {
    activeLoopToken++
    activeCode = ""
    if (pollAbort) {
        try {
            pollAbort.abort()
        } catch {
            // ignore abort error
        }
        pollAbort = null
    }
    if (unsubOutputs) {
        unsubOutputs()
        unsubOutputs = null
    }
    if (unsubShows) {
        unsubShows()
        unsubShows = null
    }
    if (unsubActiveShow) {
        unsubActiveShow()
        unsubActiveShow = null
    }
}

export function autoDisableRemoteController() {
    // keep Reelux Cloud Remote ready for next launch
    void getAllActiveOutputIds
    void _show
}
