// Single source for the WKWebView wire contract. Generated Swift is checked in.
import type { FileType } from "../lib/content";
import type { ApplyResult } from "../lib/sync/apply-remote";
import type { ModuleView } from "../lib/store";
import type { Grade } from "../lib/fsrs";
import type { SidebarSection, SidebarTarget } from "../lib/sidebar-section-data";
import type { SectionReorder } from "../lib/section-reorder";

export const BRIDGE_VERSION = 1;
export const FILE_SCHEME = "memnoter-file";
export const PDF_CHUNK_COMMAND = "read_pdf_chunk";
export const PDF_CHUNK_BYTES = 1048576;
// Ship reader support before increasing uploads for mixed-version vaults.
export const PDF_READER_MAX_BYTES = 100_000_000;
export const APP_SCHEME = "memnoter-app";
export const EDITOR_ENTRY = "editor.html";
export const REVIEW_ENTRY = "review-native.html";

// true means the command can run while content writes are paused.
export const EXEC_COMMANDS = {
  insertFoldableBlock: false,
  insertTable: false,
  addRowBefore: false,
  addRowAfter: false,
  addColumnBefore: false,
  addColumnAfter: false,
  deleteRow: false,
  deleteColumn: false,
  toggleHeaderRow: false,
  alignTable: false,
  mergeCells: false,
  splitCell: false,
  deleteTable: false,
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  highlight: false,
  setHighlight: false,
  removeHighlight: false,
  code: false,
  paragraph: false,
  heading: false,
  bulletList: false,
  orderedList: false,
  blockquote: false,
  inlineMath: false,
  mathBlock: false,
  link: false,
  undo: false,
  redo: false,
  makeCard: false,
  removeCard: false,
  joinClozes: false,
  makeClozeNote: false,
  insertListCard: false,
  insertBlockCard: false,
  makeListCard: false,
  makeBlockCard: false,
  removeListCard: false,
  removeBlockCard: false,
  codeBlock: false,
  insertSection: false,
  indent: false,
  outdent: false,
  foldCurrentSection: false,
  unfoldCurrentSection: false,
  focusCurrentSection: true,
  showDocument: true,
  insertImage: false,
  clearImageSelection: true,
  beginDrawing: false,
  commitDrawing: false,
  discardEmptyDrawing: false,
  fold: false,
  unfold: false,
  focusSection: true,
  scrollToHeading: true,
  scrollToOutlineBlock: true,
  toggleSectionNumbering: false,
  find: true,
} as const;
export type ExecCommand = keyof typeof EXEC_COMMANDS;

/** Native toolbar commands for the iPad PDF reader (see PdfReaderState). */
export const PDF_COMMANDS = {
  showFiles: true,
  openFile: true,
  zoomIn: true,
  zoomOut: true,
  toggleSelect: true,
  toggleAnnotate: true,
  setDrawingTool: true,
  setDrawingColor: true,
  setDrawingWidth: true,
  undo: true,
  redo: true,
  toggleQuestionCrop: true,
  toggleFind: true,
  goToPage: true,
  openFullscreen: true,
  openBeside: true,
  backToNote: true,
} as const;
export type PdfCommand = keyof typeof PDF_COMMANDS;
export const PDF_SELECTION_ACTIONS = { quote: true, highlight: true, comment: true } as const;
export type PdfSelectionAction = keyof typeof PDF_SELECTION_ACTIONS;
export interface PdfSelectionState {
  active: boolean;
  canQuote: boolean;
  canHighlight: boolean;
  canComment: boolean;
  lastColor: string;
}
export interface PdfReaderFile { id: string; name: string; }
/** What the native toolbar shows while the PDF pane is open. `activeId` is
 * null on the file list; `zoom` is a whole percentage. */
export interface PdfReaderState {
  moduleId: string;
  activeId: string | null;
  title: string;
  fullscreen: boolean;
  files: PdfReaderFile[];
  supportsReaderTools: boolean;
  page: number;
  pageCount: number;
  zoom: number;
  selecting: boolean;
  annotating: boolean;
  questionCropping: boolean;
  canCropQuestion: boolean;
  canSelect: boolean;
  canAnnotate: boolean;
  drawingTool: string;
  drawingColor: string;
  drawingWidthHalfPoints: number;
  canDraw: boolean;
  canUndo: boolean;
  canRedo: boolean;
  canZoomIn: boolean;
  canZoomOut: boolean;
}

export interface OutlineBlock { pos: number; text: string; }
export interface Heading { id: string; level: number; text: string; pos: number; folded: boolean; number: string | null; blocks: OutlineBlock[] | null; numbering?: string | null; }
export interface SectionCrumb { id: string; level: number; title: string; }
export interface FocusableSection { pos: number; id: string; title: string; level: number; }
export interface EditorState {
  focusableSection: FocusableSection | null;
  focusedSectionPath: SectionCrumb[];
  focusedSectionId: string | null;
  headingId: string | null;
  highlightColor: string | null;
  linkHref: string | null;
  marks: string[];
  blockType: string;
  headingLevel: number | null;
  bulletList: boolean; orderedList: boolean; blockquote: boolean;
  tableAlignment: string; canAlignTable: boolean;
  inTable: boolean; canMergeCells: boolean; canSplitCell: boolean;
  canAddRowBefore: boolean; canAddRowAfter: boolean;
  canAddColumnBefore: boolean; canAddColumnAfter: boolean;
  canDeleteRow: boolean; canDeleteColumn: boolean; canDeleteTable: boolean;
  canToggleHeaderRow: boolean;
  canIndent: boolean; canOutdent: boolean;
  canMakeCard: boolean; inCloze: boolean; canJoinClozes: boolean; canMakeClozeNote: boolean;
  canInsertListCard: boolean; canInsertBlockCard: boolean;
  canMakeListCard: boolean; canMakeBlockCard: boolean;
  inListCard: boolean; inBlockCard: boolean;
  folded: boolean; canFold: boolean;
  canUndo: boolean; canRedo: boolean;
  hasSelection: boolean; hasFocus: boolean; editable: boolean; suppressKeyboard: boolean;
}
export interface NativeViewState {
  openedModuleId: string | null;
  viewByModule: Record<string, ModuleView>;
  sidebarOpen: boolean;
  recentModuleIds: string[];
  learnAhead: boolean;
}
// Includes the native -> web preference event so both ends share its name.
export type SidebarNavigationResult = "applied" | "unavailable" | "read-only";
export interface SidebarSectionSnapshot {
  sections: SidebarSection[];
  focusedKey?: string | null;
  error?: string;
}
export type MentionReference = { kind: "heading" | "image" | "question" | "worksheet"; nodeId: string };
export interface NativeTodoCapture {
  module_id: string;
  title: string;
  source?: {
    type: "heading" | "question";
    module_id: string;
    label: string;
    heading_id?: string;
    question_id?: string;
  };
}
export interface NativeEvents {
  viewState: NativeViewState;
  cardsChanged: null;
  reviewState: ReviewState;
  "skip-cards-created-today": boolean;
  editorPreferences: { learnAhead: boolean; autoCorrectPastedImages: boolean };
  outline: { moduleId: string; headings: Heading[]; allHeadings: Heading[] };
  sidebarSections: SidebarSectionSnapshot & { moduleId: string };
  outlineCurrent: { moduleId: string; currentHeadingId: string | null };
  state: EditorState & { moduleId: string };
  ready: { protocolVersion: number };
  imagePreview: { open: boolean };
  slideshow: { open: boolean };
  /** Drives the native presentation controls on iPad; null once the presentation closes. */
  presentationState: { ready: boolean; editable: boolean; percent: number; fit: boolean; hasHidden: boolean; sections: { name: string; slide: number; current: boolean; empty: boolean }[] } | null;
  editDrawing: { moduleId: string; imageId: string; sourceId: string | null };
  pickPdfs: { moduleId: string };
  captureTodo: NativeTodoCapture;
  openModule: { moduleId: string; reference?: MentionReference };
  /** Opens a card in its note from the review host's card browser. */
  editCard: { moduleId: string; cardId: string };
  pdfViewState: { documentId: string; page: number; zoom: number };
  pdfState: { moduleId: string | null; open: boolean; coveringNote: boolean; focused: boolean };
  worksheetEditorState: { active: boolean; moduleId: string; answerId?: string } & Partial<EditorState>;
  worksheetState: { title: string | null; answered: number; total: number; status: string; index: number; count: number; finished?: boolean; score?: string; labels?: string[] };
  questionBankState: { open: boolean; moduleId: string | null; controls?: { visible: boolean; reordering: boolean; reorderDisabled: boolean; newWorksheetVisible: boolean; worksheetDisabled: boolean } };
  pdfReader: PdfReaderState | null;
  pdfSelectionChanged: PdfSelectionState;
  error: { moduleId: string | null; message: string };
  saveStatus: { pending: number; failing: boolean; imageErrors: string[] };
  scrollDebug: { time: number; reason: string; [key: string]: unknown };
}
export type NativeEvent = { [K in keyof NativeEvents]: { kind: "event"; event: K; payload: NativeEvents[K] } }[keyof NativeEvents];
export interface EditorApi {
  adaptExistingImages(): Promise<void>;
  applyRemote(result: ApplyResult): void;
  fileStored(moduleId: string, file: FileType): void;
  setBottomInset(px: number): void;
  setTopInset(px: number): void;
  revealCard(moduleId: string, cardId: string): void;
  open(moduleId: string): Promise<void>;
  openQuestions(scope: string | null, reference?: MentionReference | null): Promise<void>;
  closeQuestions(): Promise<void>;
  flush(): Promise<void>;
  refreshModules(): Promise<void>;
  toggleFiles(): void;
  refreshDocuments(moduleId: string): Promise<void>;
  /** Shows one document fullscreen by id, with or without a module; never reassigns it. */
  exportPdfDraft(moduleId: string): Promise<string>;
  importPdfDraft(moduleId: string, payload: string): void;
  openDocument(documentId: string): Promise<void>;
  /** Converts a legacy .doc or .ppt to .docx or .pptx before native stores it; bytes travel as base64. */
  convertLegacyDocument(name: string, base64: string): Promise<{ name: string; base64: string; warnings: string[] }>;
  pdfSelectionAction(action: PdfSelectionAction, color?: string | null): void;
  pdfCommand(command: PdfCommand, value?: string | number | null): void;
  exec(command: ExecCommand, args?: Record<string, unknown>): boolean;
  readSidebarSections(moduleId: string): Promise<SidebarSectionSnapshot>;
  reorderSidebarSection(move: SectionReorder): Promise<void>;
  setSidebarSectionsTracking(enabled: boolean): void;
  navigateSidebar(moduleId: string, target: SidebarTarget): SidebarNavigationResult;
  readTodoCapture(moduleId: string, moduleName: string): NativeTodoCapture | null;
  navigateMention(moduleId: string, reference: MentionReference): boolean;
  setOutlineTracking(enabled: boolean): void;
  focus(): boolean;
}
export interface ReviewCountsState { new: number; learning: number; review: number; }
export interface ReviewPeriod { id: string; name: string; }
export interface ReviewState {
  /** The review home page is showing, not a study session. */
  home: boolean;
  /** Statistics or the card browser is open over the home page. */
  statistics: boolean;
  cards: boolean;
  /** The Statistics period, and the ones native offers in its menu. */
  period: string;
  periods: ReviewPeriod[];
  counts: ReviewCountsState;
  laterToday: ReviewCountsState;
  countsLabel: string;
  currentKind: string | null;
  intervals: string[];
  canUndo: boolean;
  canRedo: boolean;
  revealed: boolean;
  busy: boolean;
  hasCard: boolean;
  cardReady: boolean;
  canShowNow: boolean;
  loading: boolean;
  reviewed: number;
  moduleId: string | null;
  cardId: string | null;
  error: string | null;
}
export interface ReviewApi {
  fileArrived(): void;
  /** Studies the whole scope; the same scope again reloads the open study. */
  load(scope: string | null): Promise<void>;
  /** Shows the review home page for the scope. */
  showHome(scope: string | null): Promise<void>;
  /** Sets the Statistics period by id. */
  setStatisticsPeriod(period: string): void;
  /** Opens the card browser over the review home page. */
  openCards(): void;
  reveal(): void;
  showNow(): void;
  rate(grade: Grade): Promise<void>;
  undo(): Promise<void>;
  redo(): Promise<void>;
}
declare global {
  interface Window { memnoterEditor: EditorApi; memnoterReview: ReviewApi; }
}
