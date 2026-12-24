export interface CslName {
  family?: string;
  given?: string;
  literal?: string;
}

export interface CslDate {
  "date-parts": number[][];
}

export interface CslItem {
  id?: string;
  type: string;
  title?: string;
  author?: CslName[];
  issued?: CslDate;
  accessed?: CslDate;
  "container-title"?: string;
  publisher?: string;
  volume?: string;
  issue?: string;
  page?: string;
  number?: string;
  DOI?: string;
  ISBN?: string;
  ISSN?: string;
  URL?: string;
  abstract?: string;
  language?: string;
}

export interface Group {
  id: string;
  name: string;
  parentId?: string | null;
}

export interface Module {
  id: string;
  name: string;
  groups: Group[];
  /** File folders of the module, for saved pages. */
  folders: { id: string; name: string }[];
}

/** Fixed places chosen in the app's References settings; null means last used. */
export interface Destinations {
  reference?: { moduleId: string; groupId?: string | null } | null;
  page?: { moduleId: string; folderId?: string | null } | null;
}

export interface Capture {
  snapshotHtml: string;
  readerHtml: string;
  byline: string;
  /** Resources left out because they were too large or could not be fetched. */
  missing: number;
}

/** The popup's two actions. */
export type SaveAction = "reference" | "page";

export interface SaveRequest {
  type: "save";
  action: SaveAction;
  tabId: number;
  /** Whether the tab can be copied; a PDF can't. */
  copyable: boolean;
  moduleId: string;
  groupId?: string;
  folderId?: string;
  csl: CslItem;
  /** The selected text, kept as a quote of the reference. */
  text?: string;
  /** Capture again even though the page is already saved ("Update copy"). */
  update?: boolean;
}

/** What a save added, for Undo. */
export interface Added {
  referenceId?: string;
  quoteId?: string;
  documentId?: string;
}

export interface SaveResult {
  title?: string;
  quoted?: boolean;
  /** The page was already saved, so nothing is captured. */
  reused?: boolean;
  /** The page is being captured; `CopyStatus` messages follow. */
  copying?: boolean;
  /** Why the reference has no local copy of its page. */
  noCopy?: string;
  added?: Added;
  error?: string;
}

/** Progress of a capture, sent to the popup and to the page's bubble. */
export interface CopyStatus {
  type: "copy";
  tabId: number;
  action: SaveAction;
  state: "done" | "failed";
  message: string;
}
