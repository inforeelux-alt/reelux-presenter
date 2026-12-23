<script lang="ts">
    import { onMount } from "svelte"
    // import VirtualList from "@sveltejs/svelte-virtual-list"
    // import VirtualList from "./VirtualList2.svelte"
    import type { ShowList } from "../../../../types/Show"
    import { ShowObj } from "../../../classes/Show"
    import { activeEdit, activeFocus, activePopup, activeProfile, activeProject, activeShow, activeTagFilter, categories, drawer, focusedArea, focusMode, labelsDisabled, shows, sorted, sortedShowsList } from "../../../stores"
    import { translateText } from "../../../utils/language"
    import { convertText } from "../../../converters/txt"
    import { getAccess } from "../../../utils/profile"
    import { formatSearch, showSearch } from "../../../utils/search"
    import Icon from "../../helpers/Icon.svelte"
    import T from "../../helpers/T.svelte"
    import { clone } from "../../helpers/array"
    import { history } from "../../helpers/history"
    import { updateShowsList } from "../../helpers/show"
    import { dateToString } from "../../helpers/time"
    import FloatingInputs from "../../input/FloatingInputs.svelte"
    import MaterialButton from "../../inputs/MaterialButton.svelte"
    import ShowButton from "../../inputs/ShowButton.svelte"
    import Autoscroll from "../../system/Autoscroll.svelte"
    import Center from "../../system/Center.svelte"
    import SelectElem from "../../system/SelectElem.svelte"
    import VirtualList from "../VirtualList.svelte"

    export let active: string | null
    export let searchValue: string

    $: query = searchValue.trim()
    $: isSearching = formatSearch(query).trim().length > 1
    $: showsSorted = $sortedShowsList

    // // don't update unless it's changed
    // let updatedSorted: typeof showsSorted = []
    // $: if (showsSorted) updateSorted()
    // function updateSorted() {
    //     if (JSON.stringify(updateSorted) !== JSON.stringify(updatedSorted)) updatedSorted = clone(showsSorted)
    // }

    $: profile = $activeProfile ? getAccess("shows") : {}
    $: readOnly = profile.global === "read"

    let filteredShows: ShowList[] = []
    let filteredStored: ShowList[] = []
    $: filteredStored = filteredShows =
        active === "all"
            ? showsSorted.filter((a) => !$categories[a?.category || ""]?.isArchive && profile[a?.category || ""] !== "none")
            : // : active === "number" ? sortByNameAndNumber(showsSorted.filter((a) => a.quickAccess?.number), "asc")
              active === "locked"
              ? showsSorted.filter((a) => a.locked)
              : showsSorted.filter((s) => profile[s?.category || ""] !== "none" && (active === s.category || (active === "unlabeled" && (s.category === null || !$categories[s.category]))))

    export let firstMatch: null | any = null

    $: drawerIsClosed = $drawer.height <= 40
    let shouldUpdate = false
    // update when drawer is opened if it has changes
    $: if (shouldUpdate && !drawerIsClosed) search()

    // reduce lag by only refreshing full list when not typing for 100 ms
    let isTyping: NodeJS.Timeout | null = null
    $: largeList = filteredStored.length > 300
    $: if (searchValue && largeList) typing()
    function typing() {
        if (isTyping) clearTimeout(isTyping)
        isTyping = setTimeout(() => {
            isTyping = null
            search()
        }, 100)
    }

    // let scrolledToTop = ""
    let createFromSearch = false
    let lastQuery = ""
    $: if (query !== undefined || filteredStored || $activeTagFilter) search()
    function search() {
        if (isTyping) return
        // don't update if drawer is closed
        // updates to this lags the editor when moving/resizing items, if many shows in list
        if (drawerIsClosed) {
            shouldUpdate = true
            return
        }
        shouldUpdate = false

        const queryChanged = query !== lastQuery
        lastQuery = query

        if (isSearching) {
            filteredShows = showSearch(query, filterByTags(filteredStored, $activeTagFilter))

            // a new query starts the keyboard selection over at the top result
            if (queryChanged) clearSearchSelection()
            else if ($activeShow?.data?.searchInput && !filteredShows.some((a) => a.id === $activeShow?.id)) clearSearchSelection()

            firstMatch = filteredShows[0] || null

            // if nothing matches (or match confidence is very low on long search)
            if (!showLoading && (!filteredShows.length || (active === "all" && query.length > 5 && (firstMatch?.match || 0) < 48))) {
                firstMatch = "SEARCH_CREATE"
                createFromSearch = true
            } else {
                createFromSearch = false
            }

            // scroll to top
            if (queryChanged) setTimeout(() => document.querySelector(".drawer svelte-virtual-list-viewport")?.scrollTo(0, 0))
        } else {
            filteredShows = filterByTags(clone(filteredStored), $activeTagFilter)
            firstMatch = null
            createFromSearch = false
            clearSearchSelection()
        }
    }

    function clearSearchSelection() {
        if (!$activeShow?.data?.searchInput) return
        activeShow.update((a) => {
            delete a!.data
            return a
        })
    }

    function filterByTags(shows, tags: string[]) {
        if (!tags.length) return shows

        return shows.filter((a) => {
            return !tags.find((tagId) => !a.quickAccess?.tags?.includes(tagId))
        })
    }

    let showLoading = false
    function keydown(e: KeyboardEvent) {
        if (e.target?.closest?.(".drawer_search")) {
            // get preview of shows
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault()
                createFromSearch = false
                let currentIndex = filteredShows.findIndex((a) => a.id === $activeShow?.id)
                let newIndex = 0
                if (currentIndex < 0) newIndex = e.key === "ArrowDown" ? 0 : filteredShows.length - 1
                else newIndex = e.key === "ArrowDown" ? currentIndex + 1 : currentIndex - 1
                if (newIndex < 0 || newIndex >= filteredShows.length) return

                activeShow.set({ id: filteredShows[newIndex].id, type: "show", data: { searchInput: true } })

                showLoading = true
                setTimeout(() => (showLoading = false), 500)
            }
            return
        }

        if (e.target?.closest?.("input") || e.target?.closest?.(".edit") || (!e.ctrlKey && !e.metaKey) || !filteredShows?.length) return
        if ($activeEdit.items.length) return

        let id = ""
        if (e.key === "ArrowRight") {
            if (!$activeShow || ($activeShow.type !== undefined && $activeShow.type !== "show")) id = filteredShows[0].id
            else {
                let currentIndex: number = filteredShows.findIndex((a) => a.id === $activeShow!.id)
                if (currentIndex < filteredShows.length - 1) id = filteredShows[currentIndex + 1].id
            }
        } else if (e.key === "ArrowLeft") {
            if (!$activeShow || ($activeShow.type !== undefined && $activeShow.type !== "show")) id = filteredShows[filteredShows.length - 1].id
            else {
                let currentIndex: number = filteredShows.findIndex((a) => a.id === $activeShow!.id)
                if (currentIndex > 0) id = filteredShows[currentIndex - 1].id
            }
        }

        if (id) {
            if ($focusMode) activeFocus.set({ id, type: "show" })
            else activeShow.set({ id, type: "show" })
        }
    }

    $: showWithNumber = filteredShows.some((a) => a.quickAccess?.number)
    $: sortType = $sorted.shows?.type || "name"
    $: modifiedType = ["modified", "created", "used"].includes(sortType.replace("_old", "")) ? sortType.replace("_old", "") : "modified"
    // All sortable columns share the same metadata so the UI + store stay in sync
    $: sortHeaders = [{ id: "name", style: "flex: 1;", label: translateText("show.name"), asc: "name", desc: "name_des", default: "asc" }, ...(showWithNumber ? [{ id: "number", style: "min-width: var(--number-width);", label: translateText("meta.number"), asc: "number", desc: "number_des", default: "asc" }] : []), { id: "modified", style: "min-width: var(--modified-width);", label: translateText(`info.${modifiedType}`), asc: `${modifiedType}_old`, desc: modifiedType, default: "desc" }]

    function toggleSort(columnId: string) {
        const definition = sortHeaders.find((header) => header.id === columnId)
        if (!definition) return

        const currentType = $sorted.shows?.type || "name"
        let nextType: string = definition.default === "desc" ? definition.desc : definition.asc
        if (currentType === definition.asc) nextType = definition.desc
        else if (currentType === definition.desc) nextType = definition.asc

        sorted.update((state) => {
            if (!state.shows) state.shows = {}
            state.shows.type = nextType
            return state
        })

        updateShowsList($shows)
    }

    function createShow(e: any, border = false) {
        if (border && e.target?.closest("button")) return

        const { ctrl } = e.detail
        if (ctrl) {
            let show = new ShowObj()
            const selectedIndex = $activeShow?.index === undefined ? undefined : $activeShow.index + 1
            history({ id: "UPDATE", newData: { data: show, remember: { project: $activeProject, index: selectedIndex } }, location: { page: "show", id: "show" } })
        } else {
            activePopup.set("show")
        }
    }

    // let listElem: HTMLElement | null = null
    // let scrollElem: HTMLElement | null = null
    // $: if (listElem && active) setTimeout(updateScrollElem)
    // function updateScrollElem() {
    //     scrollElem = listElem?.querySelector("svelte-virtual-list-viewport") || null
    // }

    $: showWithNonExistentCategory = active === "unlabeled" && filteredStored.some((s) => s.category)
    function createNonExistentCategories() {
        const nonexistentCategories = [...new Set(filteredStored.map((s) => s.category))] as string[]

        categories.update((a) => {
            nonexistentCategories.forEach((id) => {
                if (a[id]) return
                a[id] = { name: translateText("main.unnamed") }
            })
            return a
        })
    }

    let activeIsSearch = true
    let lyricsOpen = false
    let lyricsQuery = ""
    let lyricsLang = "all"
    let lyricsLoading = false
    let lyricsImporting = ""
    let catalogCache: { title: string; url: string; lang: string }[] = []
    let lyricsResults: { title: string; url: string; lang: string }[] = []

    async function ensureCatalog() {
        if (catalogCache.length) return catalogCache
        try {
            const { getSongsCatalog } = await import("../../../utils/songsCatalog")
            const bundled = await getSongsCatalog()
            if (bundled.length) {
                catalogCache = bundled
                return catalogCache
            }
        } catch {}
        try {
            const r = await fetch("./assets/songs-catalog.json")
            if (r.ok) {
                const data = await r.json()
                catalogCache = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : []
            }
        } catch {
            // fallback to cloud catalog
        }
        if (!catalogCache.length) {
            try {
                const r = await fetch("https://reelux-gallery.vercel.app/api/presenter/lyrics/search?lang=all")
                if (r.ok) {
                    const data = await r.json()
                    catalogCache = data?.items || []
                }
            } catch {}
        }
        return catalogCache
    }

    async function runLyricsSearch() {
        lyricsLoading = true
        const list = await ensureCatalog()
        const q = lyricsQuery.trim().toLowerCase()
        lyricsResults = list
            .filter((s) => (lyricsLang === "all" || s.lang === lyricsLang) && (!q || s.title.toLowerCase().includes(q)))
            .slice(0, 60)
        lyricsLoading = false
    }

    async function openCatalogModal() {
        lyricsOpen = !lyricsOpen
        if (lyricsOpen) await runLyricsSearch()
    }

    async function importChristianSong(item: { title: string; url: string; lang: string }) {
        if (lyricsImporting) return
        lyricsImporting = item.url
        try {
            const r = await fetch(`https://reelux-gallery.vercel.app/api/presenter/lyrics/song?url=${encodeURIComponent(item.url)}&lines=4`)
            if (r.ok) {
                const data = await r.json()
                const rawSlides = Array.isArray(data?.slides) ? data.slides : []
                const slideTexts = rawSlides
                    .map((s: any) => (typeof s === "string" ? s : s?.text || ""))
                    .map((t: string) => t.trim())
                    .filter(Boolean)

                // Group any single-line paragraphs into multi-line stanzas (converter-compatible)
                const grouped: string[] = []
                let singleBuf: string[] = []
                for (const t of slideTexts) {
                    const lines = t.split("\n").map((l) => l.trim()).filter(Boolean)
                    if (lines.length === 1) {
                        if (/^\d+[.)]\s+/.test(lines[0]) && singleBuf.length >= 2) {
                            grouped.push(singleBuf.join("\n"))
                            singleBuf = []
                        }
                        singleBuf.push(lines[0])
                        if ((/\|\|[^|]+\|\|\s*$/.test(lines[0]) && singleBuf.length >= 2) || singleBuf.length >= 4) {
                            grouped.push(singleBuf.join("\n"))
                            singleBuf = []
                        }
                    } else {
                        if (singleBuf.length) {
                            grouped.push(singleBuf.join("\n"))
                            singleBuf = []
                        }
                        grouped.push(lines.join("\n"))
                    }
                }
                if (singleBuf.length) {
                    if (singleBuf.length === 1 && grouped.length) grouped[grouped.length - 1] += `\n${singleBuf[0]}`
                    else grouped.push(singleBuf.join("\n"))
                }

                const bodyText = grouped.length ? grouped.join("\n\n") : String(data?.lyrics || "").trim()
                if (bodyText) {
                    const metaLines: string[] = []
                    if (data?.title || item.title) metaLines.push(`Title=${data?.title || item.title}`)
                    if (data?.author) metaLines.push(`Artist=${data.author}`)
                    const text = metaLines.length ? `${metaLines.join("\n")}\n\n${bodyText}` : bodyText
                    const cat = active === "all" || active === "unlabeled" || active === "locked" ? null : active
                    convertText({ name: data?.title || item.title, category: cat, text, open: true })
                    lyricsOpen = false
                }
            }
        } finally {
            lyricsImporting = ""
        }
    }

    onMount(() => {
        const searchInput = document.querySelector(".drawer")?.querySelector(".search")
        searchInput?.addEventListener("focus", () => (activeIsSearch = true))
        searchInput?.addEventListener("blur", () => (activeIsSearch = false))
    })
</script>

<svelte:window on:keydown={keydown} />

<Autoscroll style="overflow-y: auto;flex: 1;">
    <!-- bind:this={listElem} -->
    <div class="column {readOnly ? '' : 'context #drawer_show'}" on:mouseup={() => focusedArea.set("show_drawer")}>
        {#if createFromSearch && isSearching && activeIsSearch}
            <div class="warning">
                <!-- role="none" on:click={createNew} -->
                <p style="padding: 6px 8px;"><T id="show.enter_create" />: <span style="color: var(--secondary);font-weight: bold;">{query[0]?.toUpperCase() + query.slice(1)}</span></p>
            </div>
        {/if}

        {#if filteredShows.length}
            <div class="sort-header" role="group">
                {#each sortHeaders as header}
                    {@const direction = sortType === header.asc ? "asc" : sortType === header.desc ? "desc" : ""}
                    {@const isActive = direction !== ""}

                    <MaterialButton style="{header.style}justify-content: {header.id === 'name' ? 'flex-start' : 'center'};" {isActive} on:click={() => toggleSort(header.id)} title={header.label}>
                        <p>{header.label}</p>
                        {#if direction}
                            <span class="sort-indicator">
                                <Icon id={direction === "asc" ? "arrow_down" : "arrow_up"} size={1.3} white />
                            </span>
                        {/if}
                    </MaterialButton>
                {/each}
            </div>

            <!-- reload list when changing category or sort -->
            {#key `${active}_${sortType}`}
                <VirtualList items={filteredShows} let:item={show} activeIndex={!isSearching || $activeShow?.data?.searchInput ? filteredShows.findIndex((a) => a.id === $activeShow?.id) : -1}>
                    <SelectElem id="show_drawer" data={{ id: show.id }} shiftRange={filteredShows} draggable>
                        {#if !isSearching || show.match}
                            <ShowButton id={show.id} {show} data={dateToString(show.timestamps?.[sortType.replace("_old", "")] || show.timestamps?.modified || show.timestamps?.created || "", true)} class="#drawer_show_button" match={show.match || null} searchValue={query} isFirst={firstMatch?.id === show.id && activeIsSearch} />
                        {/if}
                    </SelectElem>
                </VirtualList>
            {/key}
        {:else if isSearching}
            <Center size={1.2} faded><T id="empty.search" /></Center>
        {:else}
            <Center size={1.2} faded><T id="empty.shows" /></Center>
        {/if}
    </div>
</Autoscroll>

{#if showWithNonExistentCategory}
    <FloatingInputs side="left" onlyOne>
        <MaterialButton on:click={createNonExistentCategories}>
            <Icon id="autofill" gradient />
            <T id="category.create_nonexistent" />
        </MaterialButton>
    </FloatingInputs>
{:else if active === "all" && !searchValue && filteredShows.length < 20}
    <FloatingInputs side="left" onlyOne>
        <MaterialButton variant="outlined" title="actions.import [Ctrl+I]" on:click={() => activePopup.set("import")}>
            <Icon id="import" />
            <T id="actions.import" />
        </MaterialButton>
    </FloatingInputs>
{/if}

{#if lyricsOpen}
    <div class="cl-modal" role="dialog">
        <div class="cl-head">
            <strong>ChristianLyricz Catalog (4,280+ Telugu / English / Hindi)</strong>
            <MaterialButton icon="close" on:click={() => (lyricsOpen = false)} />
        </div>
        <div class="cl-controls">
            <input type="text" placeholder="Search song title (TE / EN / HI)..." bind:value={lyricsQuery} on:input={runLyricsSearch} />
            <select bind:value={lyricsLang} on:change={runLyricsSearch}>
                <option value="all">All</option>
                <option value="te">Telugu</option>
                <option value="en">English</option>
                <option value="hi">Hindi</option>
            </select>
        </div>
        <div class="cl-list">
            {#if lyricsLoading}
                <p style="padding:10px;opacity:0.7;">Loading song catalog...</p>
            {:else if !lyricsResults.length}
                <p style="padding:10px;opacity:0.7;">No matching songs found.</p>
            {:else}
                {#each lyricsResults as item}
                    <button type="button" class="cl-item" disabled={!!lyricsImporting} on:click={() => importChristianSong(item)}>
                        <span>{item.title}</span>
                        <span class="cl-badge">{lyricsImporting === item.url ? "Adding..." : item.lang.toUpperCase()}</span>
                    </button>
                {/each}
            {/if}
        </div>
    </div>
{/if}

<FloatingInputs gradient>
    <MaterialButton variant="outlined" title="ChristianLyricz (TE / EN / HI · 4,280+ Songs)" on:click={openCatalogModal}>
        <Icon id="song" />
        <span>Lyrics (TE/EN/HI)</span>
    </MaterialButton>
    <div role="none" class="overflow-interact" on:click={(e) => createShow(e, true)}>
        <MaterialButton id="newShowBtn" icon="add" class="context #drawer_new_show" title="tooltip.show [Ctrl+N]" disabled={readOnly} on:click={createShow} white>
            {#if !$labelsDisabled}<T id="new.show" />{/if}
        </MaterialButton>
    </div>
</FloatingInputs>

<style>
    .column {
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        background-color: var(--primary-darker);
        height: 100%;

        --number-width: 100px;
        --modified-width: 120px;
    }

    .warning {
        display: flex;
        justify-content: space-between;
        background-color: var(--primary-darkest);
    }

    .column :global(svelte-virtual-list-viewport) {
        padding-bottom: 60px;
    }

    /* THIS don't work with virtual list */
    /* .column :global(svelte-virtual-list-contents:nth-child(even) button) {
        background-color: var(--primary-darkest);
    } */

    /* SORT HEADER */

    .sort-header {
        display: flex;
        height: 28px;
        border-radius: 4px;
        background-color: var(--primary-darker);
        /* box-shadow: 0 3px 8px rgb(0 0 0 / 0.2); */
        border-bottom: 1px solid var(--primary-lighter);
    }

    .sort-header :global(button) {
        font-size: 0.72em;
        opacity: 0.7;
    }
    .sort-header :global(button:not(:last-child)) {
        border-right: 1px solid var(--primary-lighter) !important;
    }
    .sort-header :global(button.isActive) {
        background-color: var(--primary-darkest) !important;
        border-bottom: 0 !important;
    }

    .sort-indicator {
        font-size: 0.85rem;
        line-height: 1;
        position: absolute;
        top: 0;
        left: 50%;
        transform: translate(-50%, -38%);
        opacity: 0.7;
    }

    .cl-modal {
        position: absolute;
        left: 10px;
        right: 10px;
        top: 10px;
        bottom: 54px;
        z-index: 50;
        background: var(--primary-darkest);
        border: 1px solid var(--secondary);
        border-radius: 10px;
        display: flex;
        flex-direction: column;
        padding: 10px;
        gap: 8px;
        box-shadow: 0 12px 32px rgb(0 0 0 / 0.65);
    }
    .cl-head {
        display: flex;
        justify-content: space-between;
        align-items: center;
    }
    .cl-controls {
        display: flex;
        gap: 8px;
    }
    .cl-controls input,
    .cl-controls select {
        background: var(--primary-darker);
        color: var(--text);
        border: 1px solid var(--primary-lighter);
        border-radius: 6px;
        padding: 6px 10px;
        font-size: 0.9em;
    }
    .cl-controls input {
        flex: 1;
    }
    .cl-list {
        flex: 1;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 4px;
    }
    .cl-item {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 7px 10px;
        background: var(--primary-darker);
        color: var(--text);
        border: 1px solid transparent;
        border-radius: 6px;
        cursor: pointer;
        text-align: left;
    }
    .cl-item:hover {
        border-color: var(--secondary);
        background: var(--primary);
    }
    .cl-badge {
        font-size: 0.75em;
        opacity: 0.85;
        padding: 2px 6px;
        border-radius: 4px;
        background: var(--secondary);
        color: var(--secondary-text);
    }
</style>
