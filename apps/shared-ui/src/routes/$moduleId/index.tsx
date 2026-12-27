import { NoteWithPdfs } from "@/components/note-with-pdfs";
import Tiptap from "@/components/Tiptap";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/$moduleId/")({
  component: RouteComponent,
});

function RouteComponent() {
  const { moduleId } = Route.useParams();
  return <NoteWithPdfs key={moduleId} moduleId={moduleId}><Tiptap moduleId={moduleId} /></NoteWithPdfs>;
}
