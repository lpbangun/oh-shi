export function ingestDenied(request: Request, token: string | undefined) {
  if (!token) return Response.json({ error: "Radar ingestion is not configured." }, { status: 503 });
  if (request.headers.get("authorization") !== `Bearer ${token}`) {
    return Response.json({ error: "Unauthorized." }, { status: 401 });
  }
  return null;
}
