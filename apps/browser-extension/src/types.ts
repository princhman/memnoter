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
  csl: CslItem;
  /** The selected text, kept as a quote of the reference. */
  text?: string;
}

export interface SaveResult {
  citationKey?: string;
  quoted?: boolean;
  /** Why the reference has no local copy of its page. */
  noCopy?: string;
  /** Files left out of a saved page. */
  missing?: number;
  error?: string;
}
