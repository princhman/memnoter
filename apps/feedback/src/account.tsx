// Loaded after the page: the menu’s code is half the size of everything else together.
import type { ReactElement } from "react";
import { LogOut } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export default function AccountMenu({ name, button }: { name: string; button: ReactElement }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={button} />
      <DropdownMenuContent align="end" className="shadow-[0_0_2px_rgb(0_0_0/0.18),0_6px_16px_rgb(0_0_0/0.12)]">
        <p className="max-w-64 truncate px-1.5 py-1 text-xs text-muted-foreground">{name}</p>
        <DropdownMenuItem className="pointer-coarse:min-h-11" render={<a href="/logout" />}>
          <LogOut />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
