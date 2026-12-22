import { get as getStore } from "svelte/store"
import { OutputHelper } from "../components/helpers/OutputHelper"
import { clearAll } from "../components/output/clear"
import { getAllActiveOutputIds, getFirstActiveOutput } from "../components/helpers/output"
import { activeShow, outputs, showsCache, special } from "../stores"
import { _show } from "../components/helpers/shows"
import { getSlideText } from "../components/edit/scripts/textStyle"

const CLOUD_RELAY_BASE = "https://reelux-gallery.vercel.app/api/presenter/remote"

const commands: Record<string, (data?: any) => void> = {
    next: () => OutputHelper.advanceOutputs("next"),
    prev: () => OutputHelper.advanceOutputs("previous"),
    previous: () => OutputHelper.advanceOutputs("previous"),
    clear: () => clearAll(true),
    black: () => clearAll(true),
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

let pollTimer: ReturnType<typeof setInterval> | null = null
let unsubOutputs: (() => void) | null = null
let unsubShows: (() => void) | null = null
let lastAfterTs = 0
let lastPushSig = ""

export function normalizeRemoteCode(id?: string) {
    const clean = String(id || "").replace(/[^a-zA-Z0-9_-]/g, "").toUpperCase().slice(0, 16)
    return clean.length >= 6 ? clean : `RLX${Math.random().toString(36).substring(2, 8).toUpperCase()}`
}

async function pushCloudState(code: string) {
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
        const sig = `${code}|${cueTitle}|${slideIdx}|${slides.length}`
        if (sig === lastPushSig) return
        lastPushSig = sig
        await fetch(`${CLOUD_RELAY_BASE}/state?code=${encodeURIComponent(code)}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cueTitle, slideIdx, slides, cleared: !outSlide })
        })
    } catch {
        // non-blocking cloud relay sync
    }
}

export async function startRemoteController(id?: string) {
    let code = normalizeRemoteCode(id ?? getStore(special).remoteControllerId)
    if (getStore(special).remoteControllerId !== code) {
        special.update((a) => ({ ...a, remoteControllerId: code, remoteController: true }))
    }

    stopRemoteController()
    lastPushSig = ""
    lastAfterTs = Date.now() - 2000

    await pushCloudState(code)
    unsubOutputs = outputs.subscribe(() => {
        pushCloudState(code)
    })
    unsubShows = showsCache.subscribe(() => {
        pushCloudState(code)
    })

    pollTimer = setInterval(async () => {
        try {
            const r = await fetch(`${CLOUD_RELAY_BASE}/cmds?code=${encodeURIComponent(code)}&after=${lastAfterTs}`)
            if (!r.ok) return
            const data = await r.json()
            const list = Array.isArray(data?.cmds) ? data.cmds : []
            for (const cmd of list) {
                if (typeof cmd?.ts === "number" && cmd.ts > lastAfterTs) lastAfterTs = cmd.ts
                const act = String(cmd?.action || "").toLowerCase()
                if (act && commands[act]) {
                    commands[act](cmd?.slideIdx ?? cmd?.index ?? 0)
                    setTimeout(() => pushCloudState(code), 80)
                }
            }
        } catch {
            // ignore transient network errors
        }
    }, 1100)
}

export async function stopRemoteController(_id?: string) {
    if (pollTimer) {
        clearInterval(pollTimer)
        pollTimer = null
    }
    if (unsubOutputs) {
        unsubOutputs()
        unsubOutputs = null
    }
    if (unsubShows) {
        unsubShows()
        unsubShows = null
    }
}

export function autoDisableRemoteController() {
    // keep Reelux Cloud Remote ready for next launch
    void getAllActiveOutputIds
    void _show
}
