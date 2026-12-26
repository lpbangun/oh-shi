import { skillPage } from "@/lib/agent-pages";
import { conditionalResponse } from "@/lib/conditional-cache";

export function GET(request: Request) {
  const body = skillPage(new URL(request.url).origin);
  // text/plain: some chat apps refuse to open text/markdown.
  return conditionalResponse(request, body, { contentType: "text/plain; charset=utf-8", cacheControl: "public, max-age=3600", validator: body });
}
