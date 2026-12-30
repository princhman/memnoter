<script lang="ts">
    import { Download, Paperclip } from "@lucide/svelte";
    import * as Dialog from "$lib/components/ui/dialog";
    import type { SharedFile } from "$lib/utils/conversations";

    let { files }: { files: SharedFile[] } = $props();

    const IMAGES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
    const VIDEOS = ["video/mp4", "video/quicktime", "video/webm"];
    // Ones the browser could not show fall back to a plain download.
    let broken = $state<Record<string, boolean>>({});
    let large = $state<SharedFile | null>(null);
    let open = $state(false);

    const kind = (file: SharedFile) =>
        IMAGES.includes(file.type) && !broken[file.url] ? "image" : VIDEOS.includes(file.type) ? "video" : "other";
    const download =
        "flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-11";
</script>

{#each files as file (file.url)}
    {#if kind(file) === "image"}
        <div class="flex items-end gap-1">
            <!-- The frame is there before the picture, so nothing moves when it arrives. -->
            <button
                type="button"
                class="h-24 w-32 min-w-0 cursor-pointer overflow-hidden rounded-md bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={`Open ${file.name}`}
                onclick={() => {
                    large = file;
                    open = true;
                }}
            >
                <img src={file.url} alt={file.name} class="size-full object-contain p-1" onerror={() => (broken[file.url] = true)} />
            </button>
            <a href={file.url} download={file.name} class={download} aria-label={`Download ${file.name}`}>
                <Download class="size-4" aria-hidden="true" />
            </a>
        </div>
    {:else if kind(file) === "video"}
        <div class="flex items-end gap-1">
            <div class="h-44 w-80 min-w-0 overflow-hidden rounded-md bg-muted">
                {#if broken[file.url]}
                    <p role="alert" class="flex size-full items-center justify-center p-3 text-center text-xs text-muted-foreground">
                        This video can’t be played here. Download it to watch.
                    </p>
                {:else}
                    <video
                        src={file.url}
                        aria-label={file.name}
                        class="size-full object-contain"
                        controls
                        playsinline
                        preload="metadata"
                        onerror={() => (broken[file.url] = true)}
                    ></video>
                {/if}
            </div>
            <a href={file.url} download={file.name} class={download} aria-label={`Download ${file.name}`}>
                <Download class="size-4" aria-hidden="true" />
            </a>
        </div>
    {:else}
        <a
            href={file.url}
            download={file.name}
            class="-mx-2.5 flex h-9 max-w-full min-w-0 items-center gap-2 self-start rounded-md px-2.5 text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11"
        >
            <Paperclip class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span class="truncate">{file.name}</span>
        </a>
    {/if}
{/each}

<Dialog.Root bind:open>
    <Dialog.Content class="p-2 pt-12 sm:max-w-3xl">
        <Dialog.Title class="sr-only">{large?.name}</Dialog.Title>
        {#if large}
            <img src={large.url} alt={large.name} class="max-h-[80svh] w-full object-contain" />
        {/if}
    </Dialog.Content>
</Dialog.Root>
