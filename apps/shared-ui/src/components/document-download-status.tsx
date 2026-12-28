import { FILE_DOWNLOAD_MESSAGE } from "@/lib/sync/file-requests";

export function DocumentDownloadStatus({ size }: { size: number }) {
  const displaySize = size < 1024 * 1024 ? `${Math.ceil(size / 1024)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`;
  return <div role="status" className="m-auto grid gap-2 p-6 text-center text-sm text-muted-foreground">
    <p>{FILE_DOWNLOAD_MESSAGE}</p>
    <p>{displaySize}</p>
  </div>;
}
