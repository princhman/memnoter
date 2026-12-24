/** The CSL-JSON item fields Memnoter reads. Other fields are stored and passed through. */
export type CslName = { family?: string; given?: string; literal?: string; suffix?: string };
export type CslDate = { "date-parts"?: (number | string)[][]; literal?: string };

export type CslType =
  | "article-journal" | "article-magazine" | "article-newspaper" | "article" | "book" | "chapter"
  | "paper-conference" | "webpage" | "post-weblog" | "report" | "thesis" | "manuscript" | "document";

export type CslItem = {
  id?: string;
  type?: CslType | string;
  title?: string;
  author?: CslName[];
  editor?: CslName[];
  issued?: CslDate;
  accessed?: CslDate;
  "container-title"?: string;
  publisher?: string;
  "publisher-place"?: string;
  volume?: string | number;
  issue?: string | number;
  number?: string | number;
  page?: string;
  edition?: string | number;
  genre?: string;
  DOI?: string;
  URL?: string;
  ISBN?: string;
  ISSN?: string;
  abstract?: string;
  [field: string]: unknown;
};

export const cslTypeLabels: Partial<Record<CslType, string>> = {
  "article-journal": "Journal article",
  book: "Book",
  chapter: "Book chapter",
  "paper-conference": "Conference paper",
  webpage: "Web page",
  report: "Report",
  thesis: "Thesis",
  "article-magazine": "Magazine article",
  "article-newspaper": "Newspaper article",
  article: "Preprint",
  document: "Other",
};

export const cslYear = (item: CslItem): string | undefined => {
  const year = item.issued?.["date-parts"]?.[0]?.[0] ?? item.issued?.literal;
  return year === undefined || year === "" ? undefined : String(year);
};
