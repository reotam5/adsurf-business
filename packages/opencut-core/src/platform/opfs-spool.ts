/* Bounded media spool (HIS v10 point 10): fetched server media is streamed
 * to the Origin Private File System and handed to the editor as an OPFS
 * File - DISK-backed, not an in-memory Blob - so N assets x up to the
 * per-asset bound never live in page memory. The stream honors the caller's
 * AbortSignal (job cancellation tears down the fetch AND the spool write),
 * counts bytes against the per-asset bound mid-stream, and removes the
 * partial spool file on any failure. */

export async function spoolResponseToOpfsFile({
  response,
  fileName,
  contentType,
  maxBytes,
  signal,
}: {
  response: Response;
  fileName: string;
  contentType: string;
  maxBytes: number;
  signal?: AbortSignal;
}): Promise<File> {
  if (!response.body) throw new Error("spool source has no body");
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) {
    throw new Error("OPFS unavailable; bounded spool requires a secure context");
  }

  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle("ved-spool", { create: true });
  const handle = await dir.getFileHandle(fileName, { create: true });
  const writable = await handle.createWritable();
  let seen = 0;
  try {
    const counting = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > maxBytes) {
          controller.error(new Error("spool exceeds the input bound"));
          return;
        }

        controller.enqueue(chunk);
      },
    });
    await response.body.pipeThrough(counting).pipeTo(writable, { signal });
  } catch (error) {
    await writable.abort().catch(() => {});
    await dir.removeEntry(fileName).catch(() => {});
    throw error;
  }

  // getFile() returns a File whose bytes live on disk: decoders slice it
  // through Blob.slice without loading it into memory.
  return handle
    .getFile()
    .then((file) => (file.type === contentType ? file : new File([file], fileName, { type: contentType })));
}

/** Best-effort teardown for one spooled file. */
export async function removeOpfsSpoolFile({ fileName }: { fileName: string }): Promise<void> {
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle("ved-spool", { create: true });
    await dir.removeEntry(fileName);
  } catch {
    // teardown is best-effort; OPFS quota errors surface elsewhere
  }
}
