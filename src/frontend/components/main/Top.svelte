<script lang="ts">
    import { slide } from "svelte/transition"
    import { activeEdit, activePage, activePopup, activeProfile, activeProject, activeShow, cloudUsers, dictionary, drawSettings, drawTool, googleAuthUser, os, outputDisplay, outputs, paintCache, popupData, profiles, saved, settingsTab, showProDrawer, shows, special, worshipView } from "../../stores"
    import { startRemoteController } from "../../utils/remoteController"
    import { getCloudUsers } from "../../utils/cloudSync"
    import { triggerGoogleSignIn, triggerGoogleSignOut, triggerGoogleSyncNow } from "../../utils/googleAuth"
    import { translateText } from "../../utils/language"
    import { DEFAULT_DISPLAY_NAME } from "../../utils/SocketHelper"
    import { settingsTabs } from "../../values/tabs"
    import Icon from "../helpers/Icon.svelte"
    import { toggleOutputs } from "../helpers/output"
    import T from "../helpers/T.svelte"
    import Button from "../inputs/Button.svelte"
    import TopButton from "../inputs/TopButton.svelte"

    export let isWindows = false

    function selectWorshipTab(tabId: "live" | "services" | "songs" | "slides" | "media" | "scripture") {
        if (tabId === "live" && $activePage === "show" && $worshipView === "live" && $activeShow) {
            activeShow.set(null)
        } else {
            worshipView.set(tabId)
            activePage.set("show")
        }
    }

    const WORSHIP_TABS: { id: "live" | "services" | "songs" | "slides" | "media" | "scripture"; label: string }[] = [
        { id: "live", label: "Live" },
        { id: "services", label: "Services" },
        { id: "songs", label: "Songs" },
        { id: "slides", label: "Slides" },
        { id: "media", label: "Media" },
        { id: "scripture", label: "Scripture" }
    ]

    $: show = $shows[$activeShow?.id || ""]
    $: showProfile = profile?.access.shows || {}
    $: isLocked = show?.locked || showProfile.global === "read" || showProfile[show?.category || ""] === "read"

    // && !$editHistory.length
    $: editDisabled = $activeEdit.id && ($activeEdit.type || "show") !== "show" ? false : $activeShow && ($activeShow?.type || "show") === "show" ? isLocked : $activeShow?.type === "pdf" || !$activeShow?.id
    $: physicalOutputWindows = Object.values($outputs).filter((a) => a.enabled && !a.invisible)

    let confirm = false
    let disableClick = false
    let cancelConfirmTimeout: NodeJS.Timeout | null = null
    function toggleOutput(e: any) {
        if (cancelConfirmTimeout) clearTimeout(cancelConfirmTimeout)

        const forceKey = e.ctrlKey || e.metaKey

        if (!$outputDisplay || confirm) {
            if (confirm) {
                // prevent displaying just after close
                disableClick = true
                setTimeout(() => (disableClick = false), 800)
            }

            confirm = false
            toggleOutputs(null, { force: forceKey })
            return
        }

        if (forceKey) return

        confirm = true
        cancelConfirmTimeout = setTimeout(() => {
            confirm = false
        }, 1800)
    }

    function openOutputSettings() {
        settingsTab.set("display_settings")
        activePage.set("settings")
    }

    function openCloudRemote() {
        special.update((a) => ({ ...a, remoteController: true }))
        startRemoteController($special.remoteControllerId)
        popupData.set({ remoteController: true })
        activePopup.set("connect")
    }

    // disabled tabs

    let settingsDisabled = false
    $: profile = $profiles[$activeProfile || ""]
    $: settingsDisabled = Object.keys(profile?.access.settings || {}).length >= settingsTabs.length

    $: noPhysicalOutputWindows = (!$outputDisplay && !physicalOutputWindows.length) || disableClick

    $: users = getCloudUsers($cloudUsers)
    function goToUser(user: { [key: string]: any }) {
        if (user.activePage) activePage.set(user.activePage as any)
        if (user.activeProject) activeProject.set(user.activeProject)
        if (user.activeShow) {
            activeShow.set(user.activeShow)

            if (user.activeShow.type === "image" || user.activeShow.type === "video") activeEdit.set({ id: user.activeShow.id, type: "media", items: [] })
            else activeEdit.set({ type: "show", slide: 0, items: [], showId: user.activeShow.id })
        }
    }
</script>

{#if users.length}
    <div class="users" style="{isWindows ? 'top: 25px;' : ''}width: calc(17px + ((22px - 5px) * {users.length}));" data-title={translateText("settings.connections")}>
        {#each users as user, i}
            {@const isSameArea = $activeShow && user.activeShow?.id === $activeShow?.id}
            {@const name = user.displayName || DEFAULT_DISPLAY_NAME}

            <div class="user" class:isSameArea data-title={name} style="background-color: {user.color};transform: translateX(-{5 * i}px);" role="none" on:click={() => goToUser(user)}>
                {#if name === DEFAULT_DISPLAY_NAME}
                    <Icon id="profiles" size={1.2} white />
                {:else}
                    {name.charAt(0)}
                {/if}
            </div>
        {/each}
    </div>
{/if}

<div class="top" class:drag={!isWindows}>
    <!-- {#if !isWindows}
    <div class="dragZone" />
    {/if} -->
    <span style="width: var(--navigation-width);">
        {#if !$saved && $os.platform !== "win32"}
            <div class="unsaved" />
        {/if}
        <!-- logo -->
        <div class="logo" style="display:flex;align-items:center;justify-content:center;gap:8px;width:100%;padding:0 10px;">
            <img style="height: 24px;border-radius:6px;" src="./icon.png" alt="Reelux.presenter" draggable={false} />
            <h1 style="font-size: 1.25em;font-weight:700;letter-spacing:-0.01em;color:var(--text);">Reelux.presenter</h1>
        </div>
    </span>
    <span class="worship-nav-wrap">
        <div class="worship-tabs">
            {#each WORSHIP_TABS as tab}
                <button
                    type="button"
                    class="wtab"
                    class:active={$activePage === "show" && $worshipView === tab.id}
                    on:click={() => selectWorshipTab(tab.id)}
                >
                    {tab.label}
                </button>
            {/each}
        </div>
        <div class="pro-tabs">
            <TopButton id="edit" disabled={editDisabled} />
            <TopButton id="stage" />
            <button
                type="button"
                class="wtab"
                class:active={$showProDrawer}
                title="Toggle Pro Tools Drawer (Overlays, Templates, Timers, Audio, Actions)"
                on:click={() => showProDrawer.update((v) => !v)}
            >
                Tools
            </button>
        </div>
        <div class="google-auth-bar">
            {#if $googleAuthUser.signedIn && $googleAuthUser.user}
                <button
                    type="button"
                    class="google-chip"
                    title="Synced to Google Drive ({$googleAuthUser.user.email}) — Click to Sync Now"
                    on:click={triggerGoogleSyncNow}
                >
                    {#if $googleAuthUser.user.picture}
                        <img class="g-avatar" src={$googleAuthUser.user.picture} alt="" />
                    {:else}
                        <span class="g-initial">{($googleAuthUser.user.name || "G")[0].toUpperCase()}</span>
                    {/if}
                    <span class="g-email">{$googleAuthUser.user.name || $googleAuthUser.user.email}</span>
                    <span class="g-status" class:syncing={$googleAuthUser.sync?.status === "syncing"} class:error={$googleAuthUser.sync?.status === "error"}>
                        {$googleAuthUser.sync?.status === "syncing" ? "Syncing" : $googleAuthUser.sync?.status === "error" ? "Retry" : "Synced"}
                    </span>
                </button>
                <button type="button" class="g-signout" title="Switch or Sign Out Google Account" on:click={triggerGoogleSignOut}>Sign out</button>
            {:else}
                <button type="button" class="google-signin-btn" disabled={$googleAuthUser.loading} on:click={triggerGoogleSignIn}>
                    <span class="g-badge">G</span>
                    {$googleAuthUser.loading ? "Signing in..." : "Sign in"}
                </button>
            {/if}
        </div>
    </span>
    <span style="width: var(--navigation-width);justify-content: flex-end;">
        <Button title="QR Phone Remote (Any Network: 4G/5G/Wi-Fi)" on:click={openCloudRemote} style="padding:0 10px;display:flex;align-items:center;gap:5px;">
            <Icon id="connection" size={1.2} />
            <span style="font-size:0.78em;font-weight:700;letter-spacing:0.02em;">QR Remote</span>
        </Button>
        <TopButton id="draw" red={$drawTool === "fill" || ($drawTool === "zoom" && $drawSettings.zoom?.size !== 100) || !!($drawTool === "paint" && $paintCache?.length)} hideLabel />
        {#if !settingsDisabled}
            <TopButton id="settings" hideLabel />
        {/if}

        <!-- <MaterialButton id="output_window_button" class="context #output display {$outputDisplay ? 'on' : 'off'}" title="menu.{$outputDisplay ? (confirm ? 'again_confirm' : '_title_display_stop') : '_title_display'} [Ctrl+O]" style={$outputDisplay || disableClick ? "" : "border-bottom: 2px solid var(--secondary);"} on:click={toggleOutput} disabled={(!$outputDisplay && !physicalOutputWindows.length) || disableClick} red={$outputDisplay}>
            {#if $outputDisplay}
                {#if confirm}
                    <Icon id="close" size={1.6} white />
                {:else}
                    <Icon id="cancelDisplay" size={1.6} white />
                {/if}
            {:else}
                <Icon id="outputs" size={1.6} white />
            {/if}

            {#if $outputDisplay && confirm}
                <div class="click_again" transition:slide>
                    <T id="menu.again_confirm" />
                </div>
            {/if}
        </MaterialButton> -->
        <Button id="output_window_button" title={translateText(`menu.${$outputDisplay ? (confirm ? "again_confirm" : "_title_display_stop") : "_title_display"} [Ctrl+O]`, $dictionary)} style={$outputDisplay || disableClick ? "" : "border-bottom: 2px solid var(--secondary);"} on:click={toggleOutput} class="context #output display {$outputDisplay ? 'on' : 'off'}" red={$outputDisplay} disabled={noPhysicalOutputWindows}>
            {#if $outputDisplay}
                {#if confirm}
                    <Icon id="close" size={1.6} white />
                {:else}
                    <Icon id="cancelDisplay" size={1.6} white />
                {/if}
            {:else}
                <Icon id="outputs" size={1.6} white />
            {/if}

            {#if $outputDisplay && confirm}
                <div class="click_again" transition:slide>
                    <T id="menu.again_confirm" />
                </div>
            {/if}
        </Button>
        {#if !$outputDisplay && !physicalOutputWindows.length}
            <div data-title={translateText("No 'physical' outputs available!")} style="position: absolute;top: 0;inset-inline-end: 0;height: 100%;width: 60px;" role="none" on:click={openOutputSettings} />
        {/if}
    </span>
</div>

<style>
    .top {
        position: relative;
        display: flex;
        justify-content: space-between;
        z-index: 30;
        min-height: 40px;
        height: 40px;

        box-shadow: 0 0 4px rgb(0 0 0 / 0.4);

        /* disabled because it's causing unexpected behaviour in Windows 11 */
        /* -webkit-app-region: drag; */
    }
    .top span {
        display: flex;
    }

    .top.drag {
        -webkit-app-region: drag;
    }

    .top.drag :global(button) {
        -webkit-app-region: no-drag;
    }

    /* .dragZone {
        position: absolute;

        display: flex;
        justify-content: space-between;
        background-color: var(--primary-darker);
        width: 100%;
        height: 3px;

        z-index: 2;
        -webkit-app-region: drag;
    } */

    div :global(button.display) {
        display: flex;
        justify-content: center;
        min-width: 60px;
    }

    .unsaved {
        position: absolute;
        left: 0;
        height: 100%;
        width: 5px;
        background-color: var(--red);
    }

    /* .logo {
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 0px 10px;
        width: 100%;
        gap: 10px;
    } */

    @media screen and (max-width: 580px) {
        .top span:first-child {
            display: none;
        }
    }

    .click_again {
        position: absolute;
        bottom: 0;
        inset-inline-end: 0;
        transform: translateY(100%);

        font-size: 1.1em;
        padding: 4px 10px;
        font-weight: normal;
        background-color: var(--primary-darker);
        color: var(--text);

        border: 2px solid var(--secondary);
        border-top: none;
        border-inline-end: none;
    }

    /* USERS */

    .users {
        position: absolute;
        top: 0;
        left: 0;
        height: calc(40px - 4px);

        display: flex;
        align-items: center;
        /* gap: 2px; */
        margin: 2px 0;
        padding: 0 5px;

        background-color: var(--primary-darker);
        border: 1px solid var(--primary-lighter);
        border-left: none;
        border-top-right-radius: 5px;
        border-bottom-right-radius: 5px;

        z-index: 31;
    }

    .user {
        width: 22px;
        min-width: 22px;
        height: 22px;

        background-color: var(--secondary);
        color: var(--textInvert);
        border: 1px solid var(--primary-lighter);
        border-radius: 50%;

        font-size: 0.8em;
        font-weight: bold;

        display: flex;
        align-items: center;
        justify-content: center;
    }
    .user:hover {
        filter: brightness(0.9);
    }
    .user.isSameArea {
        box-shadow: 0 0 0 2px var(--secondary);
    }

    .worship-nav-wrap {
        display: flex;
        align-items: center;
        gap: 8px;
        flex: 1;
        justify-content: center;
        min-width: 0;
    }

    .worship-tabs {
        display: flex;
        align-items: center;
        gap: 2px;
        background: var(--primary-darker);
        padding: 3px;
        border-radius: 8px;
        border: 1px solid var(--primary-lighter);
    }

    .wtab {
        background: transparent;
        color: var(--text);
        border: none;
        border-radius: 6px;
        padding: 5px 11px;
        font-size: 0.85em;
        font-weight: 600;
        cursor: pointer;
        opacity: 0.78;
        transition: background 0.12s ease, opacity 0.12s ease;
        white-space: nowrap;
    }

    .wtab:hover {
        background: var(--primary-lighter);
        opacity: 1;
    }

    .wtab.active {
        background: var(--secondary);
        color: var(--secondary-text);
        opacity: 1;
    }

    .pro-tabs {
        display: flex;
        align-items: center;
    }

    .google-auth-bar {
        display: flex;
        align-items: center;
        gap: 4px;
        margin-left: 4px;
    }

    .google-signin-btn,
    .google-chip,
    .g-signout {
        display: flex;
        align-items: center;
        gap: 6px;
        border-radius: 7px;
        padding: 4px 10px;
        font-size: 0.8em;
        font-weight: 600;
        cursor: pointer;
        border: 1px solid var(--primary-lighter);
        background: var(--primary-darker);
        color: var(--text);
        white-space: nowrap;
    }

    .google-signin-btn:hover,
    .google-chip:hover {
        background: var(--primary-lighter);
    }

    .g-badge,
    .g-initial {
        width: 18px;
        height: 18px;
        border-radius: 50%;
        background: #4285f4;
        color: #fff;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-weight: 800;
        font-size: 0.78em;
    }

    .g-avatar {
        width: 18px;
        height: 18px;
        border-radius: 50%;
        object-fit: cover;
    }

    .g-email {
        max-width: 120px;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .g-status {
        font-size: 0.75em;
        padding: 1px 6px;
        border-radius: 10px;
        background: rgba(34, 197, 94, 0.2);
        color: #4ade80;
    }

    .g-status.syncing {
        background: rgba(245, 158, 11, 0.2);
        color: #fbbf24;
    }

    .g-status.error {
        background: rgba(239, 68, 68, 0.2);
        color: #f87171;
    }

    .g-signout {
        opacity: 0.75;
        padding: 4px 7px;
    }
    .g-signout:hover {
        opacity: 1;
        background: var(--primary-lighter);
    }
</style>
