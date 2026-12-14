import { handleRequest } from "../app.mjs";

export default function handler(request, response) {
  const url = new URL(request.url, "https://localhost");
  // Route only the fixed paths declared in vercel.json through the app handler.
  const path = url.pathname === "/api/cora" ? url.searchParams.get("coraRoute") : url.pathname;
  return handleRequest(request, response, { hosted: true, path });
}
