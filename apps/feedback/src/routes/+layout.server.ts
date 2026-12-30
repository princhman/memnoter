import { getConfig } from "$lib/server/app-config";
import type { LayoutServerLoad } from "./$types";

export const load: LayoutServerLoad = () => ({ brand: getConfig().brand });
