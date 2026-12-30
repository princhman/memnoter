<script lang="ts">
    import { User } from "@lucide/svelte";
    import * as DropdownMenu from "$lib/components/ui/dropdown-menu";
    import { buttonVariants } from "$lib/components/ui/button";
    import { quietIcon } from "$lib/utils/quiet";

    let { label }: { label: string } = $props();
</script>

<DropdownMenu.Root>
    <DropdownMenu.Trigger class={[buttonVariants({ variant: "ghost", size: "icon-lg" }), ...quietIcon]} aria-label="Account">
        <User />
    </DropdownMenu.Trigger>
    <DropdownMenu.Content class="w-auto max-w-80 min-w-48" align="end">
        <DropdownMenu.Group>
            <DropdownMenu.Label class="break-all text-sm">{label}</DropdownMenu.Label>
            <DropdownMenu.Item class="min-h-9 text-sm" onclick={() => (window.location.href = "/logout")}>
                Sign out
            </DropdownMenu.Item>
        </DropdownMenu.Group>
    </DropdownMenu.Content>
</DropdownMenu.Root>
