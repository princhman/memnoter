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

export interface Reference {
  id: string;
  citationKey: string;
}

export interface Capture {
  snapshotHtml: string;
  readerHtml: string;
  byline: string;
  /** Resources left out because they were too large or could not be fetched. */
  missing: number;
}

export interface SaveRequest {
  type: "save";
  tabId: number;
  moduleId: string;
  groupId?: string;
  csl: CslItem;
  withPage: boolean;
  /** Set to retry only the page after the reference was added. */
  reference?: Reference;
}

export interface SaveResult {
  reference?: Reference;
  error?: string;
  pageError?: string;
  missing?: number;
}
