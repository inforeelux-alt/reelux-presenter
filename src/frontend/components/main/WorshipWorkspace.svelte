<script lang="ts">
    import { onMount } from "svelte"
    import { uid } from "uid"
    import {
        activePage,
        activePopup,
        activeProject,
        activeScripture,
        activeShow,
        drawerTabsData,
        folders,
        googleAuthUser,
        media,
        projects,
        scriptureSettings,
        scriptures,
        shows,
        showsCache,
        templates,
        worshipView
    } from "../../stores"
    import { newToast } from "../../utils/common"
    import { triggerGoogleSignIn, triggerGoogleSyncNow } from "../../utils/googleAuth"
    import { getSongsCatalog, importCatalogSong, fetchSongDetails, groupLyricsText, type CatalogSong } from "../../utils/songsCatalog"
    import { ensureBuiltinScriptures, loadJsonBible, playScripture } from "../drawer/bible/scripture"
    import { createCategory } from "../../converters/importHelpers"
    import { history } from "../helpers/history"
    import { setOutput } from "../helpers/output"
    import { loadShows } from "../helpers/setShow"
    import { checkName } from "../helpers/show"
    import { ShowObj } from "../../classes/Show"

    // Shared quick search states
    let serviceSearch = ""
    let songSearch = ""
    let songLang: "all" | "te" | "en" | "hi" = "all"
    let songLinesPerSlide = 4
    let catalogSongs: CatalogSong[] = []
    let catalogLoading = false
    let selectedCatalogSong: CatalogSong | null = null
    let previewStanzas: string[] = []
    let previewLoading = false
    let importingSlug = ""

    let slidesSearch = ""
    let slidesSort: "name" | "modified" = "modified"
    let mediaSearch = ""
    let newServiceName = ""
    let showNewServiceInput = false

    // Scripture Workspace state
    let biblePassageQuery = ""
    let selectedBibleKey = ""
    let selectedBookNum = 43 // John
    let selectedChapterNum = 3
    let selectedVersesList: number[] = [16]
    let scriptureBooks: { number: number; name: string; abbreviation: string }[] = []
    let scriptureChapters: number[] = []
    let scriptureVerses: { number: number; text: string; secondaryText?: string }[] = []
    let scriptureLoading = false
    let scriptureSlideBreak: "verse" | "2" | "3" | "4" | "auto" = "verse"
    let scriptureFontFamily = "Noto Sans Telugu"
    let fontCustomized = false

    const TELUGU_FONTS = [
        "Noto Sans Telugu",
        "Noto Serif Telugu",
        "Kohinoor Telugu",
        "NTR",
        "Mandali",
        "Potti Sreeramulu",
        "Arial",
        "CMGSans"
    ]

    onMount(async () => {
        ensureBuiltinScriptures()
        catalogLoading = true
        try {
            catalogSongs = await getSongsCatalog()
        } finally {
            catalogLoading = false
        }

        const keys = Object.keys($scriptures || {})
        if (!selectedBibleKey) {
            selectedBibleKey =
                $drawerTabsData?.scripture?.activeSubTab ||
                (keys.includes("telugu_english_dual") ? "telugu_english_dual" : keys.includes("telugu_irv") ? "telugu_irv" : keys[0] || "")
        }
        if (selectedBibleKey) await loadBibleBooksAndChapter()
    })

    // Sync selectedBibleKey when drawer subtab or scriptures store updates
    $: bibleEntries = Object.entries($scriptures || {}).map(([key, val]: [string, any]) => ({
        key,
        name: val.customName || val.name || key,
        isCollection: !!val.collection
    }))
    $: if (!selectedBibleKey && bibleEntries.length) {
        selectedBibleKey =
            bibleEntries.find((b) => b.key === "telugu_english_dual")?.key ||
            bibleEntries.find((b) => b.key === "telugu_irv")?.key ||
            bibleEntries[0]?.key ||
            ""
    }

    async function selectBibleVersion(key: string) {
        selectedBibleKey = key
        drawerTabsData.update((d) => ({
            ...d,
            scripture: { enabled: true, ...(d.scripture || {}), activeSubTab: key }
        }))
        await loadBibleBooksAndChapter()
    }

    async function loadBibleBooksAndChapter() {
        if (!selectedBibleKey) return
        scriptureLoading = true
        try {
            const bibleMeta = $scriptures[selectedBibleKey]
            const primaryId = bibleMeta?.collection?.versions?.[0] || selectedBibleKey
            const secondaryId = bibleMeta?.collection?.versions?.[1] || ""

            const primaryInstance = await loadJsonBible(primaryId)
            if (!primaryInstance) {
                scriptureBooks = []
                scriptureVerses = []
                return
            }

            scriptureBooks = primaryInstance.getBooksData().map((b: any) => ({
                number: Number(b.number),
                name: b.name,
                abbreviation: b.abbreviation || b.name
            }))

            if (!scriptureBooks.find((b) => b.number === selectedBookNum)) {
                selectedBookNum = scriptureBooks[0]?.number || 1
            }

            const bookObj = await primaryInstance.getBook(selectedBookNum)
            const totalCh = Math.max(1, bookObj.data?.chapters?.length || 1)
            scriptureChapters = Array.from({ length: totalCh }, (_, i) => i + 1)
            if (selectedChapterNum > totalCh) selectedChapterNum = 1

            const chObj = await bookObj.getChapter(selectedChapterNum)
            const pVerses = chObj.data?.verses || []

            let sVersesMap = new Map<number, string>()
            if (secondaryId) {
                try {
                    const secInstance = await loadJsonBible(secondaryId)
                    if (secInstance) {
                        const secBook = await secInstance.getBook(selectedBookNum)
                        const secCh = await secBook.getChapter(selectedChapterNum)
                        for (const sv of secCh.data?.verses || []) {
                            sVersesMap.set(Number(sv.number), secCh.getVerse(sv.number).getHTML())
                        }
                    }
                } catch {}
            }

            scriptureVerses = pVerses.map((v: any) => ({
                number: Number(v.number),
                text: chObj.getVerse(v.number).getHTML(),
                secondaryText: sVersesMap.get(Number(v.number)) || ""
            }))
        } catch (err) {
            console.error("Failed loading scripture in WorshipWorkspace:", err)
        } finally {
            scriptureLoading = false
        }
    }

    async function handlePassageSearch() {
        const q = biblePassageQuery.trim().toLowerCase()
        if (!q) return
        // Match e.g. "John 3:16", "Genesis 1:1", "యొహాను 3:16", "Ps 23"
        const match = q.match(/^(.+?)\s+(\d+)(?::(\d+))?/)
        const bookQuery = (match ? match[1] : q).trim()
        const ch = match ? Number(match[2]) : selectedChapterNum
        const vs = match?.[3] ? Number(match[3]) : 1

        const matchedBook =
            scriptureBooks.find(
                (b) =>
                    b.name.toLowerCase().includes(bookQuery) ||
                    b.abbreviation.toLowerCase() === bookQuery
            ) || scriptureBooks[0]

        if (matchedBook) {
            selectedBookNum = matchedBook.number
            selectedChapterNum = Math.max(1, ch)
            selectedVersesList = [Math.max(1, vs)]
            await loadBibleBooksAndChapter()
            await projectSelectedVerse(Math.max(1, vs))
        }
    }

    async function projectSelectedVerse(verseNum: number, addMulti = false) {
        if (addMulti) {
            if (selectedVersesList.includes(verseNum)) {
                selectedVersesList = selectedVersesList.filter((v) => v !== verseNum)
                if (!selectedVersesList.length) selectedVersesList = [verseNum]
            } else {
                selectedVersesList = [...selectedVersesList, verseNum].sort((a, b) => a - b)
            }
        } else {
            selectedVersesList = [verseNum]
        }

        // Apply font choice only if user explicitly picked a custom font in Scripture tab
        if (fontCustomized && scriptureFontFamily) {
            const tplId = $scriptureSettings?.template || "scripture"
            templates.update((t) => {
                if (t[tplId]?.items?.[0]) {
                    t[tplId].items = t[tplId].items.map((it: any) => ({
                        ...it,
                        style: `${(it.style || "").replace(/font-family:[^;]+;?/gi, "")}font-family:${scriptureFontFamily};`
                    }))
                }
                return t
            })
        }

        drawerTabsData.update((d) => ({
            ...d,
            scripture: { enabled: true, ...(d.scripture || {}), activeSubTab: selectedBibleKey }
        }))
        activeScripture.set({
            reference: {
                book: selectedBookNum,
                chapters: [selectedChapterNum],
                verses: [selectedVersesList]
            }
        })
        await playScripture()
    }

    function applyScriptureBreakSetting(mode: string) {
        const nextMode = (mode === "2" || mode === "3" || mode === "4" || mode === "auto" ? mode : "verse") as typeof scriptureSlideBreak
        scriptureSlideBreak = nextMode
        scriptureSettings.update((s) => ({
            ...s,
            versesPerSlide: nextMode === "verse" ? 1 : nextMode === "auto" ? 3 : Number(nextMode),
            splitLongVerses: nextMode === "auto" || nextMode === "2",
            splitLongVersesChars: nextMode === "2" ? 90 : nextMode === "3" ? 140 : 180
        }))
    }

    function applyScriptureFont(fontName: string) {
        scriptureFontFamily = fontName
        fontCustomized = true
        const tplId = $scriptureSettings?.template || "scripture"
        templates.update((t) => {
            if (t[tplId]?.items) {
                t[tplId].items = t[tplId].items.map((it: any) => ({
                    ...it,
                    style: `${(it.style || "").replace(/font-family:[^;]+;?/gi, "")}font-family:${fontName};`
                }))
            }
            return t
        })
        newToast(`Font set to ${fontName}`)
    }

    // Derived lists
    $: serviceList = Object.entries($projects || {})
        .filter(([, p]: [string, any]) => p && !p.deleted)
        .map(([id, p]: [string, any]) => ({
            id,
            name: p.name || "Untitled Service",
            created: p.created || 0,
            modified: p.modified || p.created || 0,
            showsCount: Array.isArray(p.shows) ? p.shows.length : 0,
            type: p.parent && $folders[p.parent] ? $folders[p.parent].name : "Service"
        }))
        .filter((s) => !serviceSearch.trim() || s.name.toLowerCase().includes(serviceSearch.trim().toLowerCase()))
        .sort((a, b) => (b.modified || b.created) - (a.modified || a.created))

    $: localShowsList = Object.entries($shows || {})
        .map(([id, s]: [string, any]) => ({ id, ...s }))
        .filter((s: any) => s && s.name)

    $: localSongs = localShowsList
        .filter((s: any) => !s.category || s.category === "song" || $showsCache[s.id]?.category === "song")
        .filter((s: any) => !songSearch.trim() || s.name.toLowerCase().includes(songSearch.trim().toLowerCase()))

    $: filteredCatalog = catalogSongs
        .filter((s) => songLang === "all" || (s.lang || "te") === songLang)
        .filter((s) => {
            const q = songSearch.trim().toLowerCase()
            if (!q) return true
            return s.title.toLowerCase().includes(q) || (s.alt || "").toLowerCase().includes(q) || s.slug.toLowerCase().includes(q)
        })
        .slice(0, 120)

    $: filteredSlides = localShowsList
        .filter((s: any) => !slidesSearch.trim() || s.name.toLowerCase().includes(slidesSearch.trim().toLowerCase()))
        .sort((a: any, b: any) => {
            if (slidesSort === "name") return String(a.name).localeCompare(String(b.name))
            return Number(b.timestamps?.modified || b.timestamps?.created || 0) - Number(a.timestamps?.modified || a.timestamps?.created || 0)
        })

    $: mediaItems = Object.entries($media || {})
        .filter(([, m]: [string, any]) => m && (m.name || m.path))
        .map(([pathKey, m]: [string, any]) => ({
            path: pathKey,
            name: m.name || pathKey.split(/[\\/]/).pop() || pathKey,
            type: m.type || (/\.(mp4|mov|webm|mkv)$/i.test(pathKey) ? "video" : "image")
        }))
        .filter((m) => !mediaSearch.trim() || m.name.toLowerCase().includes(mediaSearch.trim().toLowerCase()))
        .slice(0, 100)

    async function openService(serviceId: string) {
        activeProject.set(serviceId)
        const proj = $projects[serviceId]
        const firstShowId = proj?.shows?.find((s: any) => s.id && (!s.type || s.type === "show"))?.id
        if (firstShowId) {
            await loadShows([firstShowId]).catch(() => {})
            activeShow.set({ id: firstShowId, type: "show" })
        } else {
            activeShow.set(null)
        }
        worshipView.set("live")
        activePage.set("show")
    }

    function createNewService() {
        const name = (newServiceName || `Service ${new Date().toLocaleDateString()}`).trim()
        const id = uid()
        const now = Date.now()
        projects.update((a) => {
            a[id] = {
                name,
                created: now,
                modified: now,
                parent: Object.keys($folders || {})[0] || "/",
                shows: []
            }
            return a
        })
        activeProject.set(id)
        newServiceName = ""
        showNewServiceInput = false
        newToast(`Service "${name}" created`)
    }

    async function openShowInLive(showId: string) {
        await loadShows([showId]).catch(() => {})
        activeShow.set({ id: showId, type: "show" })
        worshipView.set("live")
        activePage.set("show")
    }

    async function previewCatalog(song: CatalogSong) {
        selectedCatalogSong = song
        previewLoading = true
        previewStanzas = []
        try {
            const details = await fetchSongDetails(song, songLinesPerSlide)
            if (details) {
                const grouped = groupLyricsText(details.stanzas || [], details.lyricsText || "", songLinesPerSlide)
                previewStanzas = grouped.split(/\n{2,}/).filter(Boolean)
            }
        } finally {
            previewLoading = false
        }
    }

    async function handleImportAndPlaySong(song: CatalogSong, addToService = true) {
        importingSlug = song.slug
        try {
            const id = await importCatalogSong(song, { linesPerSlide: songLinesPerSlide, addToService, openLive: true })
            if (id) newToast(`Loaded "${song.title}"`)
            else newToast("Could not fetch song lyrics — check internet connection")
        } finally {
            importingSlug = ""
        }
    }

    async function createBlankSongOrSlide(category: "song" | "presentation") {
        if (category === "song") createCategory("song")
        const id = uid()
        const show = new ShowObj(false, category === "song" ? "song" : null)
        show.name = checkName(category === "song" ? "New Song" : "New Presentation")
        history({ id: "UPDATE", newData: { data: show, remember: { project: $activeProject } }, oldData: { id }, location: { page: "show", id: "show" } })
        await loadShows([id]).catch(() => {})
        activeShow.set({ id, type: "show" })
        activePage.set("edit")
    }

    function playMediaLive(item: { path: string; name: string; type: string }) {
        setOutput("background", { path: item.path, type: item.type as any, loop: true, muted: false })
        newToast(`Playing: ${item.name}`)
    }

    function formatDate(ts: number) {
        if (!ts) return "—"
        try {
            return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
        } catch {
            return "—"
        }
    }

    const QUICK_TILES: { id: "services" | "songs" | "slides" | "media" | "scripture" | "stage"; label: string; desc: string; color: string; icon: string }[] = [
        { id: "services", label: "Services", desc: "Build & organize worship services", color: "#3b82f6", icon: "📋" },
        { id: "songs", label: "Songs", desc: "4,280+ Telugu, English & Hindi lyrics", color: "#10b981", icon: "🎵" },
        { id: "slides", label: "Slides", desc: "Presentations, announcements & sermons", color: "#8b5cf6", icon: "🖥️" },
        { id: "media", label: "Media", desc: "Background videos, images & audio", color: "#f59e0b", icon: "🎬" },
        { id: "scripture", label: "Scripture", desc: "Telugu, English KJV & Dual Bible", color: "#06b6d4", icon: "📖" },
        { id: "stage", label: "Stage Display", desc: "Configure stage monitor & clock", color: "#ec4899", icon: "🕒" }
    ]
</script>

<div class="worship-root">
    {#if $worshipView === "live"}
        <div class="live-hub">
            <div class="hub-header">
                <div>
                    <h2>Welcome to Reelux.presenter</h2>
                    <p>Full Worship Presenter + Pro Stage, Multi-Output, NDI &amp; Cloud Sync</p>
                </div>
                <div class="hub-actions">
                    {#if !$googleAuthUser.signedIn}
                        <button class="btn-google" on:click={triggerGoogleSignIn} disabled={$googleAuthUser.loading}>
                            <span class="g-dot">G</span>
                            {$googleAuthUser.loading ? "Connecting..." : "Sign in with Google to Sync"}
                        </button>
                    {:else}
                        <div class="sync-pill">
                            <span class="dot" class:syncing={$googleAuthUser.sync?.status === "syncing"}></span>
                            <span>{$googleAuthUser.user?.email}</span>
                            <button class="mini-link" on:click={triggerGoogleSyncNow}>Sync Now</button>
                        </div>
                    {/if}
                    <button class="btn-primary" on:click={() => (showNewServiceInput = !showNewServiceInput)}>+ New Service</button>
                </div>
            </div>

            {#if showNewServiceInput}
                <div class="inline-create">
                    <input bind:value={newServiceName} placeholder="Service name (e.g. Sunday Morning Worship)" on:keydown={(e) => e.key === "Enter" && createNewService()} />
                    <button class="btn-primary" on:click={createNewService}>Create</button>
                </div>
            {/if}

            <div class="section-label">Quick Start</div>
            <div class="tiles-grid">
                {#each QUICK_TILES as tile}
                    <button
                        class="tile-card"
                        style="--accent: {tile.color}"
                        on:click={() => {
                            if (tile.id === "stage") activePage.set("stage")
                            else {
                                worshipView.set(tile.id)
                                activePage.set("show")
                            }
                        }}
                    >
                        <div class="tile-icon">{tile.icon}</div>
                        <div class="tile-title">{tile.label}</div>
                        <div class="tile-desc">{tile.desc}</div>
                    </button>
                {/each}
            </div>

            <div class="upcoming-header">
                <div class="section-label">Upcoming Services</div>
                <button class="btn-ghost" on:click={() => worshipView.set("services")}>View All →</button>
            </div>
            <div class="table-wrap">
                <table>
                    <thead>
                        <tr>
                            <th>Date</th>
                            <th>Type</th>
                            <th>Service Title</th>
                            <th>Items</th>
                            <th>Action</th>
                        </tr>
                    </thead>
                    <tbody>
                        {#each serviceList.slice(0, 8) as srv}
                            <tr class:active-row={srv.id === $activeProject} on:click={() => openService(srv.id)}>
                                <td>{formatDate(srv.created)}</td>
                                <td><span class="badge">{srv.type}</span></td>
                                <td class="strong">{srv.name}</td>
                                <td>{srv.showsCount} cues</td>
                                <td><button class="btn-sm" on:click|stopPropagation={() => openService(srv.id)}>Open Live</button></td>
                            </tr>
                        {:else}
                            <tr>
                                <td colspan="5" class="empty">No services yet — click + New Service to start planning.</td>
                            </tr>
                        {/each}
                    </tbody>
                </table>
            </div>
        </div>

    {:else if $worshipView === "services"}
        <div class="panel">
            <div class="toolbar">
                <h2>Services</h2>
                <input class="search" bind:value={serviceSearch} placeholder="Search services..." />
                <div class="spacer"></div>
                <input class="compact-input" bind:value={newServiceName} placeholder="New service title..." on:keydown={(e) => e.key === "Enter" && createNewService()} />
                <button class="btn-primary" on:click={createNewService}>+ New Service</button>
            </div>
            <div class="table-wrap">
                <table>
                    <thead>
                        <tr>
                            <th>Date</th>
                            <th>Type</th>
                            <th>Title</th>
                            <th>Last Modified</th>
                            <th>Action</th>
                        </tr>
                    </thead>
                    <tbody>
                        {#each serviceList as srv}
                            <tr class:active-row={srv.id === $activeProject} on:click={() => openService(srv.id)}>
                                <td>{formatDate(srv.created)}</td>
                                <td><span class="badge">{srv.type}</span></td>
                                <td class="strong">{srv.name} ({srv.showsCount})</td>
                                <td>{formatDate(srv.modified)}</td>
                                <td><button class="btn-sm" on:click|stopPropagation={() => openService(srv.id)}>Go Live</button></td>
                            </tr>
                        {/each}
                    </tbody>
                </table>
            </div>
        </div>

    {:else if $worshipView === "songs"}
        <div class="panel songs-split">
            <div class="songs-left">
                <div class="toolbar">
                    <h2>Songs ({catalogSongs.length} Built-in + {localSongs.length} My Songs)</h2>
                    <input class="search" bind:value={songSearch} placeholder="Search Telugu, English, Hindi songs..." />
                    <select bind:value={songLang}>
                        <option value="all">All Languages</option>
                        <option value="te">Telugu (తెలుగు)</option>
                        <option value="en">English</option>
                        <option value="hi">Hindi (हिन्दी)</option>
                    </select>
                    <select bind:value={songLinesPerSlide} on:change={() => selectedCatalogSong && previewCatalog(selectedCatalogSong)}>
                        <option value={2}>2 lines / slide</option>
                        <option value={4}>4 lines / slide</option>
                        <option value={0}>Full stanza</option>
                    </select>
                    <button class="btn-primary" on:click={() => createBlankSongOrSlide("song")}>+ Add Song</button>
                </div>

                {#if localSongs.length}
                    <div class="subhead">My Saved Songs ({localSongs.length})</div>
                    <div class="chip-grid">
                        {#each localSongs.slice(0, 24) as song}
                            <button class="song-chip" on:click={() => openShowInLive(song.id)}>
                                <span class="song-title">{song.name}</span>
                                <span class="tag-local">Saved</span>
                            </button>
                        {/each}
                    </div>
                {/if}

                <div class="subhead">Built-in ChristianLyricz Catalog ({filteredCatalog.length} showing)</div>
                {#if catalogLoading}
                    <div class="empty">Loading song catalog...</div>
                {:else}
                    <div class="catalog-list">
                        {#each filteredCatalog as song}
                            <button
                                type="button"
                                class="catalog-row"
                                class:selected={selectedCatalogSong?.slug === song.slug}
                                on:click={() => previewCatalog(song)}
                            >
                                <div class="row-main">
                                    <span class="lang-pill">{(song.lang || "te").toUpperCase()}</span>
                                    <span class="song-name">{song.title}</span>
                                    {#if song.alt && song.alt !== song.title}
                                        <span class="song-alt">{song.alt}</span>
                                    {/if}
                                </div>
                                <span
                                    role="button"
                                    tabindex="0"
                                    class="btn-sm"
                                    on:click|stopPropagation={() => handleImportAndPlaySong(song, true)}
                                    on:keydown|stopPropagation={(e) => e.key === "Enter" && handleImportAndPlaySong(song, true)}
                                >
                                    {importingSlug === song.slug ? "Adding..." : "Add & Go Live"}
                                </span>
                            </button>
                        {/each}
                    </div>
                {/if}
            </div>

            <div class="songs-preview">
                {#if selectedCatalogSong}
                    <div class="preview-head">
                        <h3>{selectedCatalogSong.title}</h3>
                        <button
                            class="btn-primary"
                            disabled={importingSlug === selectedCatalogSong.slug}
                            on:click={() => selectedCatalogSong && handleImportAndPlaySong(selectedCatalogSong, true)}
                        >
                            Add to Service &amp; Open
                        </button>
                    </div>
                    {#if previewLoading}
                        <div class="empty">Fetching multi-line lyrics...</div>
                    {:else}
                        <div class="stanzas-preview">
                            {#each previewStanzas as stanza, idx}
                                <div class="stanza-card">
                                    <div class="stanza-idx">Slide {idx + 1}</div>
                                    <pre>{stanza}</pre>
                                </div>
                            {:else}
                                <div class="empty">Click a song to preview verses before adding.</div>
                            {/each}
                        </div>
                    {/if}
                {:else}
                    <div class="empty">Select any Telugu, English, or Hindi song from the list to preview multi-line stanzas and add it straight to your service.</div>
                {/if}
            </div>
        </div>

    {:else if $worshipView === "slides"}
        <div class="panel">
            <div class="toolbar">
                <h2>Slides &amp; Presentations ({filteredSlides.length})</h2>
                <input class="search" bind:value={slidesSearch} placeholder="Search slides &amp; shows..." />
                <select bind:value={slidesSort}>
                    <option value="modified">Recently Modified</option>
                    <option value="name">Name A–Z</option>
                </select>
                <div class="spacer"></div>
                <button class="btn-ghost" on:click={() => activePopup.set("import")}>Import PPT / PDF / Text</button>
                <button class="btn-primary" on:click={() => createBlankSongOrSlide("presentation")}>+ Add Slides</button>
            </div>
            <div class="cards-grid">
                {#each filteredSlides as slideShow}
                    <button class="media-card" on:click={() => openShowInLive(slideShow.id)}>
                        <div class="card-thumb">🎞️</div>
                        <div class="card-title">{slideShow.name}</div>
                        <div class="card-meta">{formatDate(slideShow.timestamps?.modified || slideShow.timestamps?.created)}</div>
                    </button>
                {:else}
                    <div class="empty">No presentations found — click + Add Slides to create one.</div>
                {/each}
            </div>
        </div>

    {:else if $worshipView === "media"}
        <div class="panel">
            <div class="toolbar">
                <h2>Media Library ({mediaItems.length})</h2>
                <input class="search" bind:value={mediaSearch} placeholder="Search backgrounds, videos, images..." />
                <div class="spacer"></div>
                <button class="btn-primary" on:click={() => activePopup.set("import")}>+ Import Media</button>
            </div>
            <div class="cards-grid">
                {#each mediaItems as item}
                    <button class="media-card" on:click={() => playMediaLive(item)}>
                        <div class="card-thumb">{item.type === "video" ? "🎬" : "🖼️"}</div>
                        <div class="card-title">{item.name}</div>
                        <div class="card-meta">Click to project background</div>
                    </button>
                {:else}
                    <div class="empty">No media indexed yet — use the left Media drawer or click + Import Media.</div>
                {/each}
            </div>
        </div>

    {:else if $worshipView === "scripture"}
        <div class="panel scripture-layout">
            <div class="toolbar">
                <h2>Scripture ({bibleEntries.length} Versions Ready)</h2>
                <input
                    class="search"
                    bind:value={biblePassageQuery}
                    placeholder="Jump to passage (e.g. John 3:16 or Genesis 1:1)..."
                    on:keydown={(e) => e.key === "Enter" && handlePassageSearch()}
                />
                <button class="btn-sm" on:click={handlePassageSearch}>Go</button>
                <select value={selectedBibleKey} on:change={(e) => selectBibleVersion(e.currentTarget.value)}>
                    {#each bibleEntries as b}
                        <option value={b.key}>{b.name}</option>
                    {/each}
                </select>
                <button class="btn-ghost" on:click={() => activePopup.set("import_scripture")}>+ More Bibles</button>
            </div>

            <div class="scripture-controls">
                <label class="ctrl">
                    <span>Break</span>
                    <select value={scriptureSlideBreak} on:change={(e) => applyScriptureBreakSetting(e.currentTarget.value)}>
                        <option value="verse">Every verse</option>
                        <option value="2">Split 2 lines</option>
                        <option value="3">Split 3 lines</option>
                        <option value="4">Split 4 lines</option>
                        <option value="auto">Autoflow</option>
                    </select>
                </label>

                <label class="ctrl">
                    <span>Font</span>
                    <select value={scriptureFontFamily} on:change={(e) => applyScriptureFont(e.currentTarget.value)}>
                        {#each TELUGU_FONTS as f}
                            <option value={f}>{f}</option>
                        {/each}
                    </select>
                </label>

                <label class="ctrl chk">
                    <input
                        type="checkbox"
                        checked={!!$scriptureSettings.verseNumbers}
                        on:change={(e) => scriptureSettings.update((s) => ({ ...s, verseNumbers: e.currentTarget.checked }))}
                    />
                    <span>Verse numbers</span>
                </label>

                <label class="ctrl chk">
                    <input
                        type="checkbox"
                        checked={!!$scriptureSettings.splitLongVerses}
                        on:change={(e) => scriptureSettings.update((s) => ({ ...s, splitLongVerses: e.currentTarget.checked }))}
                    />
                    <span>Split long verses</span>
                </label>
            </div>

            <div class="scripture-columns">
                <div class="col books">
                    {#each scriptureBooks as bk}
                        <button
                            class="list-btn"
                            class:active={bk.number === selectedBookNum}
                            on:click={async () => {
                                selectedBookNum = bk.number
                                selectedChapterNum = 1
                                await loadBibleBooksAndChapter()
                            }}
                        >
                            {bk.name}
                        </button>
                    {/each}
                </div>

                <div class="col chapters">
                    {#each scriptureChapters as ch}
                        <button
                            class="ch-btn"
                            class:active={ch === selectedChapterNum}
                            on:click={async () => {
                                selectedChapterNum = ch
                                await loadBibleBooksAndChapter()
                            }}
                        >
                            {ch}
                        </button>
                    {/each}
                </div>

                <div class="col verses">
                    {#if scriptureLoading}
                        <div class="empty">Loading chapter...</div>
                    {:else}
                        {#each scriptureVerses as v}
                            <button
                                class="verse-btn"
                                class:active={selectedVersesList.includes(v.number)}
                                on:click={(e) => projectSelectedVerse(v.number, e.shiftKey || e.metaKey || e.ctrlKey)}
                            >
                                <span class="v-num">{v.number}</span>
                                <div class="v-body">
                                    <div class="v-primary">{v.text}</div>
                                    {#if v.secondaryText}
                                        <div class="v-secondary">{v.secondaryText}</div>
                                    {/if}
                                </div>
                            </button>
                        {:else}
                            <div class="empty">No verses loaded yet. Select a Bible version above.</div>
                        {/each}
                    {/if}
                </div>
            </div>
        </div>
    {/if}
</div>

<style>
    .worship-root {
        display: flex;
        flex-direction: column;
        flex: 1;
        height: 100%;
        width: 100%;
        overflow: hidden;
        background: var(--primary-darker);
        color: var(--text);
        padding: 16px;
        gap: 14px;
    }

    .live-hub,
    .panel {
        display: flex;
        flex-direction: column;
        gap: 14px;
        height: 100%;
        overflow: hidden;
    }

    .hub-header,
    .toolbar,
    .upcoming-header {
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
    }

    .hub-header {
        justify-content: space-between;
    }

    .hub-header h2,
    .toolbar h2 {
        margin: 0;
        font-size: 1.25em;
        font-weight: 700;
    }

    .hub-header p {
        margin: 2px 0 0;
        opacity: 0.65;
        font-size: 0.85em;
    }

    .hub-actions {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .btn-primary {
        background: var(--secondary);
        color: var(--secondary-text);
        border: none;
        border-radius: 7px;
        padding: 7px 14px;
        font-weight: 600;
        cursor: pointer;
    }

    .btn-ghost {
        background: var(--primary-lighter);
        color: var(--text);
        border: 1px solid var(--primary-lighter);
        border-radius: 7px;
        padding: 6px 12px;
        cursor: pointer;
    }

    .btn-sm {
        background: var(--primary-lighter);
        color: var(--text);
        border: none;
        border-radius: 6px;
        padding: 5px 10px;
        font-size: 0.85em;
        cursor: pointer;
    }

    .btn-sm:hover,
    .btn-primary:hover {
        filter: brightness(1.1);
    }

    .btn-google {
        display: flex;
        align-items: center;
        gap: 8px;
        background: #ffffff;
        color: #111827;
        border: none;
        border-radius: 7px;
        padding: 7px 13px;
        font-weight: 600;
        cursor: pointer;
    }

    .g-dot {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 18px;
        height: 18px;
        border-radius: 50%;
        background: #4285f4;
        color: #fff;
        font-weight: 800;
        font-size: 0.8em;
    }

    .sync-pill {
        display: flex;
        align-items: center;
        gap: 8px;
        background: var(--primary);
        padding: 5px 10px;
        border-radius: 8px;
        font-size: 0.85em;
        border: 1px solid var(--primary-lighter);
    }

    .sync-pill .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #22c55e;
    }

    .sync-pill .dot.syncing {
        background: #f59e0b;
    }

    .mini-link {
        background: transparent;
        border: none;
        color: var(--secondary);
        font-weight: 600;
        cursor: pointer;
        padding: 0 4px;
    }

    .section-label,
    .subhead {
        font-size: 0.8em;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        opacity: 0.65;
    }

    .tiles-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
        gap: 10px;
    }

    .tile-card {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 6px;
        text-align: left;
        background: var(--primary);
        border: 1px solid var(--primary-lighter);
        border-top: 3px solid var(--accent);
        border-radius: 10px;
        padding: 14px;
        color: var(--text);
        cursor: pointer;
        transition: transform 0.12s ease, background 0.12s ease;
    }

    .tile-card:hover {
        transform: translateY(-2px);
        background: var(--primary-lighter);
    }

    .tile-icon {
        font-size: 1.5em;
    }

    .tile-title {
        font-weight: 700;
        font-size: 1em;
    }

    .tile-desc {
        font-size: 0.78em;
        opacity: 0.7;
    }

    .inline-create {
        display: flex;
        gap: 8px;
        background: var(--primary);
        padding: 10px;
        border-radius: 8px;
    }

    .inline-create input,
    .search,
    .compact-input,
    select {
        background: var(--primary);
        color: var(--text);
        border: 1px solid var(--primary-lighter);
        border-radius: 7px;
        padding: 7px 10px;
        font-size: 0.9em;
    }

    .search {
        flex: 1;
        min-width: 220px;
    }

    .spacer {
        flex: 1;
    }

    .table-wrap {
        flex: 1;
        overflow: auto;
        background: var(--primary);
        border-radius: 10px;
        border: 1px solid var(--primary-lighter);
    }

    table {
        width: 100%;
        border-collapse: collapse;
        font-size: 0.9em;
    }

    th,
    td {
        text-align: left;
        padding: 10px 12px;
        border-bottom: 1px solid var(--primary-lighter);
    }

    th {
        font-size: 0.8em;
        opacity: 0.7;
        position: sticky;
        top: 0;
        background: var(--primary-darkest);
    }

    tr {
        cursor: pointer;
    }

    tr:hover,
    tr.active-row {
        background: var(--primary-lighter);
    }

    .badge {
        background: var(--primary-darkest);
        padding: 2px 8px;
        border-radius: 12px;
        font-size: 0.8em;
    }

    .strong {
        font-weight: 600;
    }

    .songs-split {
        display: grid;
        grid-template-columns: 1.35fr 0.9fr;
        gap: 14px;
    }

    .songs-left {
        display: flex;
        flex-direction: column;
        gap: 10px;
        overflow: hidden;
    }

    .chip-grid {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        max-height: 92px;
        overflow-y: auto;
    }

    .song-chip {
        display: flex;
        align-items: center;
        gap: 6px;
        background: var(--primary);
        border: 1px solid var(--primary-lighter);
        border-radius: 6px;
        padding: 5px 9px;
        color: var(--text);
        cursor: pointer;
        font-size: 0.85em;
    }

    .tag-local {
        font-size: 0.72em;
        opacity: 0.7;
    }

    .catalog-list {
        flex: 1;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding-right: 4px;
    }

    .catalog-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        background: var(--primary);
        color: var(--text);
        border: none;
        width: 100%;
        text-align: left;
        font: inherit;
        padding: 8px 10px;
        border-radius: 8px;
        cursor: pointer;
    }

    .catalog-row:hover,
    .catalog-row.selected {
        background: var(--primary-lighter);
    }

    .row-main {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1;
    }

    .lang-pill {
        background: var(--primary-darkest);
        padding: 2px 6px;
        border-radius: 4px;
        font-size: 0.72em;
        font-weight: 700;
    }

    .song-name {
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .song-alt {
        opacity: 0.6;
        font-size: 0.82em;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .songs-preview {
        background: var(--primary);
        border-radius: 10px;
        border: 1px solid var(--primary-lighter);
        padding: 12px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        overflow: hidden;
    }

    .preview-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }

    .preview-head h3 {
        margin: 0;
        font-size: 1em;
    }

    .stanzas-preview {
        flex: 1;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 8px;
    }

    .stanza-card {
        background: var(--primary-darker);
        padding: 10px;
        border-radius: 8px;
        border-left: 3px solid var(--secondary);
    }

    .stanza-idx {
        font-size: 0.72em;
        opacity: 0.65;
        margin-bottom: 4px;
    }

    .stanza-card pre {
        margin: 0;
        white-space: pre-wrap;
        font-family: inherit;
        line-height: 1.45;
    }

    .cards-grid {
        flex: 1;
        overflow-y: auto;
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
        gap: 10px;
        align-content: start;
    }

    .media-card {
        background: var(--primary);
        border: 1px solid var(--primary-lighter);
        border-radius: 10px;
        padding: 12px;
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 6px;
        color: var(--text);
        cursor: pointer;
        text-align: left;
    }

    .media-card:hover {
        background: var(--primary-lighter);
    }

    .card-thumb {
        width: 100%;
        height: 76px;
        display: flex;
        align-items: center;
        justify-content: center;
        background: var(--primary-darkest);
        border-radius: 6px;
        font-size: 2em;
    }

    .card-title {
        font-weight: 600;
        font-size: 0.9em;
        width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .card-meta {
        font-size: 0.75em;
        opacity: 0.6;
    }

    .scripture-controls {
        display: flex;
        align-items: center;
        gap: 14px;
        flex-wrap: wrap;
        background: var(--primary);
        padding: 8px 12px;
        border-radius: 8px;
    }

    .ctrl {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 0.85em;
    }

    .scripture-columns {
        flex: 1;
        display: grid;
        grid-template-columns: 200px 100px 1fr;
        gap: 10px;
        overflow: hidden;
    }

    .col {
        background: var(--primary);
        border-radius: 10px;
        border: 1px solid var(--primary-lighter);
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        padding: 6px;
        gap: 4px;
    }

    .col.chapters {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        align-content: start;
    }

    .list-btn,
    .ch-btn,
    .verse-btn {
        background: transparent;
        color: var(--text);
        border: none;
        border-radius: 6px;
        padding: 7px 9px;
        text-align: left;
        cursor: pointer;
    }

    .ch-btn {
        text-align: center;
        font-weight: 600;
    }

    .list-btn:hover,
    .ch-btn:hover,
    .verse-btn:hover {
        background: var(--primary-lighter);
    }

    .list-btn.active,
    .ch-btn.active,
    .verse-btn.active {
        background: var(--secondary);
        color: var(--secondary-text);
    }

    .verse-btn {
        display: flex;
        gap: 10px;
        align-items: flex-start;
        line-height: 1.5;
    }

    .v-num {
        font-weight: 700;
        opacity: 0.7;
        min-width: 24px;
    }

    .v-body {
        display: flex;
        flex-direction: column;
        gap: 4px;
    }

    .v-secondary {
        opacity: 0.8;
        font-size: 0.9em;
    }

    .empty {
        padding: 24px;
        text-align: center;
        opacity: 0.6;
        font-size: 0.9em;
    }
</style>
