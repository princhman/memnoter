import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { skeleton } from "./skeleton";
export { Button };
export { Input } from "@/components/ui/input";

export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="modal-title"
      data-slot="dialog-content"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
      className="fixed m-auto w-[calc(100%-2rem)] max-w-sm bg-popover text-popover-foreground backdrop:bg-black/50 backdrop:backdrop-blur-sm"
    >
      <div className="flex flex-col gap-4 p-4">
        <header className="flex items-center justify-between gap-2">
          <h2 id="modal-title" className="font-semibold break-words">
            {title}
          </h2>
          <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={close}>
            <X />
          </Button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

export const Waiting = ({ page }: { page: string }) => (
  <div dangerouslySetInnerHTML={{ __html: skeleton(page) }} />
);

export function Failure({ message }: { message: string }) {
  return message ? (
    <p role="alert" className="text-sm text-destructive">
      {message}
    </p>
  ) : null;
}
