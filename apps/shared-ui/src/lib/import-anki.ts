import { audioLabel, MAX_AUDIO_BYTES, storedAudioMime } from "./card-audio.ts";
import type { JSONContent } from "@tiptap/core";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { call } from "./backend.ts";
import { noteSchema } from "./editor-schema";
import { cardSnapshot, type Segment } from "./cards";
import type { PreviewCard } from "./card-import-text";
import { cardsChanged, dueCountsKey } from "./card-events";
import { queryClient } from "./query-client";
import type { StudyOptions } from "./card-state";
import { imageMime } from "./folder-import.ts";
import { writeOperation, type WritePermit } from "./write-lifecycle";
import { flushCardSyncs } from "./card-sync";
import { refreshDerived } from "./note-index";
import { indexStoredNote } from "./search-index";
import { ankiSourceKey, type AnkiImportPlan, type AnkiModelIdentity, type AnkiPackage } from "./anki-import.ts";
import { ankiHistory, type ImportedHistory } from "./anki-schedule.ts";
import { beginAnkiMedia, discardAnkiMedia, readAnkiMedia, saveAnkiModule, stageAnkiMedia } from "./anki-media";
import { bakeAnkiLabels } from "./anki-labels.ts";


export type AnkiSession = { sourceId: string; fileName: string; package: AnkiPackage };
let importing = false;
const breathe = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const MEDIA_BATCH_BYTES = 32 * 1024 * 1024;
const ANKI_INDEX_PENDING = "Waiting for synced notes to be indexed.";
export const ANKI_SOURCES_CHANGED = "Some cards were already imported. Refresh the preview before retrying.";
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

async function afterAnkiIndexing<T>(run: () => Promise<T>, progress: (message: string) => void, permit?: WritePermit) {
  for (let attempt = 0; ; attempt++) {
    try { return await run(); }
    catch (error) {
      if (errorMessage(error) !== ANKI_INDEX_PENDING || attempt === 2) throw error;
    }
    progress("Indexing synced notes…");
    await flushCardSyncs(permit);
    const notes = await call<{ id: string }[]>("unindexed_card_modules");
    for (const { id } of notes) await refreshDerived(id, permit);
    await flushCardSyncs(permit);
  }
}

export function importedAnkiSources(keys: string[], progress: (message: string) => void) {
  return afterAnkiIndexing(() => call<string[]>("imported_card_sources", { keys }), progress);
}

export type ModuleCardImport = {
  cards: ReturnType<typeof cardSnapshot>;
  histories: ImportedHistory[];
  metadata: { cardId: string; suspended: boolean; flag: number; tags: string[]; ankiSource?: { guid: string; ord: number; model?: AnkiModelIdentity } }[];
  sourceKeys: string[];
  skipExisting: boolean;
  applyAnkiDefaults: boolean;
  studyOptions?: Partial<StudyOptions>;
  folder: string | null;
};

export type CardImportResult = Awaited<ReturnType<typeof importAnki>>;

function cardFace(face: ReturnType<typeof cardSnapshot>[number]["front"]): string {
  if (!Array.isArray(face)) return "Image occlusion";
  return face.map((segment: Segment) => {
    switch (segment.type) {
      case "text": return segment.text;
      case "break": return "\n";
      case "math": return segment.tex;
      case "image": return audioLabel(segment.alt) ? " [Audio] " : " [Image] ";
      case "cloze": return cardFace(segment.children);
      case "blank":
      case "hidden": return "[…]";
      case "block": return cardFace(segment.children);
    }
  }).join("");
}

export function sampleImportedCards(plan: AnkiImportPlan): PreviewCard[] {
  const first = plan.modules[0];
  if (!first) return [];
  const content = first.document.content?.slice(0, 12);
  if (!content?.length) return [];
  const schema = noteSchema();
  return cardSnapshot(schema.nodeFromJSON({ type: "doc", content })).slice(0, 4)
    .map(card => ({ question: cardFace(card.front), answer: cardFace(card.back) }));
}

export async function importAnki(
  session: AnkiSession | undefined,
  plan: AnkiImportPlan,
  progress: (message: string) => void,
  { useAnkiSettings = false, skipExisting = true }: { useAnkiSettings?: boolean; skipExisting?: boolean } = {},
) {
  if (importing) throw new Error("A card import is already in progress.");
  importing = true;
  const saved: { id: string; name: string }[] = [];
  const cardIds: string[] = [];
  const warnings = [...plan.warnings];
  const counts = { cards: 0, suspended: 0, tagged: 0, flagged: 0, scheduled: 0, reviews: 0 };
  const savedAttachments = new Set<string>();
  let settingsModules = 0;
  let stagingId: string | undefined;
  try {
    return await writeOperation(async permit => {
      const existing = await call<{ name: string }[]>("modules");
      const names = new Set(existing.map(m => m.name));
      const schema = noteSchema();
      for (const [index, module] of plan.modules.entries()) {
        let name = module.name;
        for (let suffix = 2; names.has(name); suffix++) name = `${module.name} ${suffix}`;
        names.add(name);
        const noteProgress = `${index + 1} / ${plan.modules.length}`;
        progress(`Preparing module ${noteProgress}…`);
        await breathe();
        const normalized = structuredClone(module.document);
        const refs = new Map<string, string | undefined>();
        function visit(node: JSONContent, fn: (node: JSONContent) => void) { fn(node); node.content?.forEach(n => visit(n, fn)); }
        visit(normalized, node => {
          if ((node.type === "image" || node.type === "inlineImage") && typeof node.attrs?.fileId === "string") refs.set(node.attrs.fileId, audioLabel(node.attrs.alt)?.mime);
        });
        const ids = new Map<string, string>();
        const mediaRefs = [...refs.keys()];
        const unavailable = new Set<string>();
        const sourceName = (ref: string) => plan.labels[ref] ? ref.slice(0, ref.lastIndexOf("#")) : ref;
        let prepared = 0;
        for (let offset = 0; offset < mediaRefs.length; offset += 16) {
          const batch = mediaRefs.slice(offset, offset + 16);
          const names = [...new Set(batch.map(sourceName))];
          progress(`Preparing media ${prepared} / ${refs.size} for note ${noteProgress}…`);
          await breathe();
          if (!session) throw new Error("The package for these attachments is closed.");
          const sourceId = session.sourceId;
          for await (const byName of readAnkiMedia(sourceId, names)) {
            let images: (Awaited<ReturnType<typeof bakeAnkiLabels>> & { id: string })[] = [];
            let batchBytes = 0;
            const flush = async () => {
              if (!images.length) return;
              stagingId ??= await beginAnkiMedia(sourceId);
              await stageAnkiMedia(stagingId, images);
              images = [];
              batchBytes = 0;
            };
            for (const ref of batch) {
              const source = sourceName(ref);
              const bytes = byName.get(source);
              if (!bytes) continue;
              const audio = refs.get(ref);
              prepared++;
              if (audio && (bytes.length === 0 || bytes.length > MAX_AUDIO_BYTES)) {
                warnings.push(`“${source}” is empty or larger than 10 MB and couldn't be imported.`);
                unavailable.add(ref);
                continue;
              }
              const media = audio ? { bytes, mimeType: storedAudioMime(audio) }
                : await bakeAnkiLabels(bytes, imageMime(source) ?? "image/png", plan.labels[ref] ?? [], warning => warnings.push(warning));
              if (batchBytes + media.bytes.length > MEDIA_BATCH_BYTES) await flush();
              const id = crypto.randomUUID();
              images.push({ id, ...media });
              batchBytes += media.bytes.length;
              ids.set(ref, id);
              progress(`Preparing media ${prepared} / ${refs.size} for note ${noteProgress}…`);
            }
            await flush();
          }
        }
        visit(normalized, node => {
          const fileId = node.attrs?.fileId;
          if (ids.has(fileId)) node.attrs!.fileId = ids.get(fileId);
          if (unavailable.has(fileId)) {
            node.type = "text";
            node.text = "(audio unavailable)";
            delete node.attrs;
          }
        });
        const document = schema.nodeFromJSON(normalized);
        document.check();
        const cards = cardSnapshot(document);
        const indexed = new Set(cards.map(card => card.id));
        const mappings = module.histories.filter(card => indexed.has(card.cardId));
        if (mappings.length !== module.histories.length) {
          const lost = module.histories.length - mappings.length;
          warnings.push(`${lost} ${lost === 1 ? "card" : "cards"} in ${name} couldn't be made. ${lost === 1 ? "Its" : "Their"} text stayed in the note.`);
        }
        const histories: ImportedHistory[] = [];
        for (let offset = 0; offset < mappings.length; offset += 250) {
          progress(`Preparing schedules for module ${noteProgress}…`);
          await breathe();
          const batch = await Promise.all(mappings.slice(offset, offset + 250).map(ankiHistory));
          for (const history of batch) if (history) histories.push(history);
        }
        let omittedTags = 0;
        const metadata = mappings.flatMap(({ cardId, anki }) => {
          const tags = (anki.tags ?? []).filter(tag => {
            const valid = new TextEncoder().encode(tag).length <= 1024 && tag.split("::").every(part => part.trim());
            if (!valid) omittedTags++;
            return valid;
          });
          const ord = anki.originalOrd ?? anki.ord;
          const guid = anki.guid;
          const ankiSource = guid && new TextEncoder().encode(guid).length <= 128 && !/[\p{Cc}]/u.test(guid) &&
            Number.isInteger(ord) && ord >= 0 && ord < 500 ? { guid, ord, model: anki.originalModel } : undefined;
          return anki.suspended || anki.flag || tags.length || ankiSource
            ? [{ cardId, suspended: anki.suspended, flag: anki.flag ?? 0, tags, ankiSource }] : [];
        });
        if (omittedTags) warnings.push(`${omittedTags} invalid tag assignments in ${name} were left out.`);
        if (useAnkiSettings && module.mergedStudyOptions) warnings.push(`Merged decks in ${name} share the module's study settings.`);
        let studyOptions = useAnkiSettings && module.studyOptions ? { ...module.studyOptions } : undefined;
        const retention = studyOptions?.desiredRetention;
        if (studyOptions && retention !== undefined && !(retention >= 0.70 && retention <= 0.97)) {
          delete studyOptions.desiredRetention;
          warnings.push(`Desired retention for ${name} was left out because it falls outside 70–97%.`);
        }
        if (studyOptions && Object.keys(studyOptions).length === 0) studyOptions = undefined;
        const sourceKeys = mappings.flatMap(({ anki }) => ankiSourceKey(anki) ?? []);
        const cardData = { cards, histories, metadata, sourceKeys, skipExisting, studyOptions, folder: module.folder,
          applyAnkiDefaults: useAnkiSettings && saved.length === 0 };
        const persisted = prosemirrorJSONToYDoc(schema, normalized, "default");
        try {
          const bytes = Y.encodeStateAsUpdate(persisted);
          progress(`Saving module ${noteProgress}…`);
          const id = await afterAnkiIndexing(() => stagingId ? saveAnkiModule(stagingId, name, bytes, cardData)
            : call<string>("import_card_module", { name, bytes: Array.from(bytes), cards: cardData }), progress, permit);
          stagingId = undefined;
          saved.push({ id, name });
          for (const card of cards) cardIds.push(card.id);
          counts.cards += cards.length;
          for (const ref of ids.keys()) savedAttachments.add(sourceName(ref));
          counts.suspended += metadata.filter(card => card.suspended).length;
          counts.tagged += metadata.filter(card => card.tags.length).length;
          counts.flagged += metadata.filter(card => card.flag).length;
          counts.scheduled += histories.length;
          counts.reviews += histories.reduce((sum, history) => sum + history.logs.length, 0);
          if (studyOptions) settingsModules++;
          try { await indexStoredNote(id, persisted, permit); }
          catch (error) { console.error("Could not refresh search for imported cards", error); }
        } finally { persisted.destroy(); }
      }
      return { modules: saved, cardIds, ...counts, attachments: savedAttachments.size, warnings, settingsModules };
    });
  } catch (error) {
    const completed = saved.length ? ` Saved modules: ${saved.map(m => m.name).join(", ")}.` : "";
    throw new Error(`${errorMessage(error)}${completed}`);
  } finally {
    if (stagingId) await discardAnkiMedia(stagingId).catch(error => console.error("Could not discard staged Anki attachments", error));
    if (saved.length) {
      cardsChanged("import_card_module");
      void queryClient.invalidateQueries({ queryKey: dueCountsKey });
    }
    importing = false;
  }
}
