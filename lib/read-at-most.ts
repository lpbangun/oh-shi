/**
 * The body of a request or an answer, or null when it is longer than `max`
 * bytes. The other side can leave out the length or state a wrong one, so the
 * bytes are counted too, and the reading stops at the limit.
 */
export async function readAtMost({ headers, body }: Request | Response, max: number): Promise<ArrayBuffer | null> {
  if (Number(headers.get("content-length") || 0) > max) {
    await body?.cancel().catch(() => {});
    return null;
  }
  const parts: BlobPart[] = [];
  let size = 0;
  const reader = body?.getReader();
  for (let next = await reader?.read(); next && !next.done; next = await reader?.read()) {
    size += next.value.byteLength;
    if (size > max) {
      await reader?.cancel().catch(() => {});
      return null;
    }
    parts.push(next.value as BlobPart);
  }
  return new Blob(parts).arrayBuffer();
}
