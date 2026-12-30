import { graphql } from "../../../gql";
import { LinearError, type Linear } from "./request";

const UploadTicket = graphql(`
  mutation UploadTicket($contentType: String!, $filename: String!, $size: Int!) {
    fileUpload(contentType: $contentType, filename: $filename, size: $size) {
      success
      uploadFile {
        uploadUrl
        assetUrl
        headers {
          key
          value
        }
      }
    }
  }
`);

type Body = Uint8Array<ArrayBuffer> | ((target: WritableStreamDefaultWriter<Uint8Array>) => Promise<void>);

async function ticket(linear: Linear, file: { name: string; type: string; size: number }) {
  const { fileUpload } = await linear(UploadTicket, {
    contentType: file.type,
    filename: file.name,
    size: file.size,
  });
  if (!fileUpload.uploadFile) throw new Error("Linear returned no upload URL");
  return fileUpload.uploadFile;
}

/**
 * Linear's signed upload: ask for a URL, then PUT from the server with its headers.
 * A large file is given as a function that writes it, so it is never held whole.
 */
export async function uploadToLinear(
  linear: Linear,
  file: { name: string; type: string; size: number; body: Body },
) {
  const { uploadUrl, assetUrl, headers: signed } = await ticket(linear, file);
  const headers = new Headers({
    "Content-Type": file.type,
    "Cache-Control": "public, max-age=31536000",
  });
  for (const { key, value } of signed) headers.set(key, value);
  if (typeof file.body !== "function") {
    const response = await fetch(uploadUrl, {
      method: "PUT",
      headers,
      body: file.body,
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new LinearError("file PUT", response.status, []);
    return assetUrl;
  }

  // The signed PUT needs its length up front. Workers takes it from
  // FixedLengthStream; Node takes the header.
  const Fixed = (globalThis as { FixedLengthStream?: new (length: number) => TransformStream<Uint8Array, Uint8Array> })
    .FixedLengthStream;
  const channel = Fixed ? new Fixed(file.size) : new TransformStream<Uint8Array, Uint8Array>();
  if (!Fixed) headers.set("Content-Length", String(file.size));
  const writer = channel.writable.getWriter();
  const abort = new AbortController();
  let sourceError: unknown;
  const writing = file.body(writer).then(
    () => writer.close(),
    (error) => {
      sourceError = error;
      abort.abort();
      return writer.abort(error).catch(() => {});
    },
  );
  // A failed upload stops reading, which would leave the writer waiting for ever.
  writing.catch(() => {});
  try {
    const response = await fetch(uploadUrl, {
      method: "PUT",
      headers,
      body: channel.readable,
      duplex: "half",
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10 * 60_000)]),
    } as RequestInit);
    if (!response.ok) throw new LinearError("file PUT", response.status, []);
    await writing;
  } catch (error) {
    writer.abort(error).catch(() => {});
    throw sourceError ?? error;
  }
  if (sourceError) throw sourceError;
  return assetUrl;
}
