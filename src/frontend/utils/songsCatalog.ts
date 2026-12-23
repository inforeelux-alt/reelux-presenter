import { get } from "svelte/store"
import { convertText } from "../converters/txt"
import { activePage, activeProject, activeShow, projects, worshipView } from "../stores"
import { loadShows } from "../components/helpers/setShow"
// Bundle full 4,280-song catalog directly into the Vite build so offline / file:// never fails
// @ts-ignore
import bundledCatalog from "../../../public/assets/songs-catalog.json"

export interface CatalogSong {
    slug: string
    title: string
    url: string
    lang: string
    alt?: string
}

const API_BASE = "https://reelux-gallery.vercel.app"

function normalizeCatalogList(rawList: any[]): CatalogSong[] {
    return (rawList || [])
        .filter((s) => s && s.slug && s.title)
        .map((s) => ({
            slug: String(s.slug),
            title: String(s.title),
            url: String(s.url || `https://christianlyricz.com/song/${s.slug}/`),
            lang: String(s.lang || "te"),
            alt: s.alt ? String(s.alt) : undefined
        }))
}

let catalogCache: CatalogSong[] = normalizeCatalogList((bundledCatalog as any)?.songs || [])
let refreshStarted = false

/**
 * Returns the full ChristianLyricz catalog synchronously from the bundled JSON asset
 * (~4,280 Telugu, English, and Hindi songs) and refreshes in the background if online.
 */
export async function getSongsCatalog(): Promise<CatalogSong[]> {
    if (!catalogCache.length && Array.isArray((bundledCatalog as any)?.songs)) {
        catalogCache = normalizeCatalogList((bundledCatalog as any).songs)
    }

    if (!refreshStarted) {
        refreshStarted = true
        fetch(`${API_BASE}/api/presenter/lyrics/search?lang=all&limit=5000`)
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
                const list = Array.isArray(d?.results) ? d.results : Array.isArray(d?.songs) ? d.songs : []
                if (list.length > catalogCache.length) {
                    catalogCache = normalizeCatalogList(list)
                }
            })
            .catch(() => {})
    }

    return catalogCache
}

export async function fetchSongDetails(
    song: string | Pick<CatalogSong, "slug" | "url">,
    linesPerSlide = 4
): Promise<{
    title: string
    author?: string
    sourceUrl?: string
    stanzas: string[]
    lyricsText: string
} | null> {
    const slug = typeof song === "string" ? song : song?.slug
    const songUrl = typeof song === "string" ? `https://christianlyricz.com/song/${song}/` : song?.url || `https://christianlyricz.com/song/${slug}/`
    if (!songUrl) return null

    const qs = new URLSearchParams({ url: songUrl, lines: String(linesPerSlide || 4) })
    const r = await fetch(`${API_BASE}/api/presenter/lyrics/song?${qs.toString()}`)
    if (!r.ok) return null
    const d = await r.json()
    const slides = Array.isArray(d?.slides) ? d.slides : []
    const stanzas = slides.map((s: any) => String(s?.text || "").trim()).filter(Boolean)
    const lyricsText = String(d?.lyrics || stanzas.join("\n\n"))
    if (!stanzas.length && !lyricsText) return null
    return {
        title: String(d?.title || ""),
        author: d?.author ? String(d.author) : undefined,
        sourceUrl: d?.sourceUrl ? String(d.sourceUrl) : songUrl,
        stanzas,
        lyricsText
    }
}

export function groupLyricsText(stanzas: string[], lyricsText: string, linesPerSlide = 4): string {
    const rawBlocks = Array.isArray(stanzas) && stanzas.length ? stanzas : String(lyricsText || "").split(/\n{2,}/)
    const blocks: string[] = []

    for (const block of rawBlocks) {
        const lines = String(block || "")
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
        if (!lines.length) continue
        if (linesPerSlide <= 0 || lines.length <= linesPerSlide) {
            blocks.push(lines.join("\n"))
        } else {
            for (let i = 0; i < lines.length; i += linesPerSlide) {
                blocks.push(lines.slice(i, i + linesPerSlide).join("\n"))
            }
        }
    }

    return blocks.join("\n\n").trim()
}

/**
 * Downloads the full song lyrics, converts multi-line stanzas into slides via convertText,
 * optionally adds to the active service project, and opens it in Live view.
 */
export async function importCatalogSong(
    song: CatalogSong,
    options: { linesPerSlide?: number; addToService?: boolean; openLive?: boolean } = {}
): Promise<string | null> {
    const data = await fetchSongDetails(song, options.linesPerSlide ?? 4)
    if (!data?.lyricsText && !data?.stanzas?.length) return null

    const groupedText = groupLyricsText(data.stanzas || [], data.lyricsText || "", options.linesPerSlide ?? 4)
    if (!groupedText) return null

    const songTitle = data.title || song.title
    const created = convertText({
        name: songTitle,
        text: groupedText,
        noFormatting: false,
        category: "song"
    })
    const showId = created?.id
    if (!showId) return null

    const activeProjId = get(activeProject)
    if (options.addToService !== false && activeProjId) {
        projects.update((p) => {
            const proj = p[activeProjId]
            if (proj) {
                const list = Array.isArray(proj.shows) ? proj.shows : []
                if (!list.some((item: any) => item?.id === showId)) {
                    proj.shows = [...list, { id: showId, type: "show" }]
                    proj.modified = Date.now()
                }
            }
            return p
        })
    }

    await loadShows([showId]).catch(() => {})
    if (options.openLive !== false) {
        activeShow.set({ id: showId, type: "show" })
        activePage.set("show")
        worshipView.set("live")
    }

    return showId
}
