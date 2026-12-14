import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { SYSTEM_PROMPT, TOOL_INSTRUCTIONS } from "./prompts.js";
import { GET_MARINE_CONDITIONS, getMarineConditions } from "./tools/weather.js";
import { LOOKUP_MARINE_TAXON, lookupMarineTaxon } from "./tools/taxonomy.js";

const NUANCE_API = (process.env.NUANCE_API_URL || "https://api.nuancelabs.ai").replace(/\/+$/, "");

const TOOLS = new Map([
  [GET_MARINE_CONDITIONS.name, { definition: GET_MARINE_CONDITIONS, run: getMarineConditions }],
  [LOOKUP_MARINE_TAXON.name, { definition: LOOKUP_MARINE_TAXON, run: lookupMarineTaxon }],
]);

const FILES = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/page.js", ["page.js", "text/javascript; charset=utf-8"]],
  ["/usage", ["usage.html", "text/html; charset=utf-8"]],
  ["/usage.js", ["usage.js", "text/javascript; charset=utf-8"]],
]);

function nuanceRequest(path, options = {}) {
  const apiKey = process.env.NUANCE_API_KEY?.trim();
  if (!apiKey) throw new Error("NUANCE_API_KEY is not set");
  return fetch(`${NUANCE_API}${path}`, {
    ...options,
    headers: { ...options.headers, Authorization: `Bearer ${apiKey}` },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
}

export async function mintNuanceLiveToken(endUserId) {
  const response = await nuanceRequest("/session-tokens", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      personality: { persona_id: "mira", system_prompt: SYSTEM_PROMPT },
      interface_setup: {
        video: { input: { camera: true } },
        delegation: {
          type: "responses",
          responses: {
            model: "default",
            instructions: TOOL_INSTRUCTIONS,
            tools: Array.from(TOOLS.values(), ({ definition }) => definition),
          },
        },
        runtime_tools: { end_call: true },
      },
      end_user_id: endUserId,
    }),
  });
  if (!response.ok) throw new Error(`Nuance token request returned ${response.status}`);
  const { token, warnings } = await response.json();
  if (Array.isArray(warnings) && warnings.length) {
    console.warn(`Nuance returned ${warnings.length} session configuration warning(s).`);
  }
  if (typeof token !== "string" || !token.trim()) throw new Error("Nuance returned no session token");
  return token;
}

function isAuthorized(request, username, password) {
  if (!password) return false;
  const digest = (value) => createHash("sha256").update(value).digest();
  const expected = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
  return timingSafeEqual(digest(request.headers.authorization ?? ""), digest(expected));
}

function json(response, status, data) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(data));
}

async function runTool(request, response) {
  if (request.headers["content-type"]?.split(";")[0] !== "application/json") {
    return json(response, 415, { error: { message: "Tool requests must use JSON." } });
  }

  let body = "";
  request.setEncoding("utf8");
  // Leave the stream open long enough to send the 413 response for oversized input.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    body += chunk;
    if (Buffer.byteLength(body) > 2048) {
      return json(response, 413, { error: { message: "Tool request is too large." } });
    }
  }
  let call;
  try {
    call = JSON.parse(body);
  } catch {
    return json(response, 400, { error: { message: "Invalid tool request." } });
  }
  const tool = TOOLS.get(call?.name);
  if (!tool || !call.arguments || typeof call.arguments !== "object" || Array.isArray(call.arguments)) {
    return json(response, 400, { error: { message: "Unknown tool or invalid arguments." } });
  }
  return json(response, 200, await tool.run(call.arguments));
}

function requireSignIn(response, message) {
  return response.writeHead(401, {
    "WWW-Authenticate": 'Basic realm="CoralPulse", charset="UTF-8"',
  }).end(message);
}

export async function handleRequest(request, response, { hosted = false, path } = {}) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Cache-Control", "no-store");
  const { method, headers } = request;
  const url = path ?? new URL(request.url, "http://localhost").pathname;
  const host = headers.host ?? "";
  const protocol = hosted ? "https" : "http";
  if ((!hosted && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) ||
      (headers.origin && headers.origin !== `${protocol}://${host}`)) {
    return response.writeHead(403).end("Invalid request origin.");
  }

  const ownerPassword = process.env.CORA_OWNER_PASSWORD;
  const owner = isAuthorized(request, "owner", ownerPassword);
  const usageRoute = method === "GET" && (url === "/usage" || url === "/api/usage");
  const demoRoute = (method === "GET" && url === "/") ||
    (method === "POST" && ["/api/nuance-token", "/api/tools"].includes(url));

  try {
    if (hosted && demoRoute && !owner) {
      const demoPassword = process.env.CORA_DEMO_PASSWORD;
      if (!demoPassword && !ownerPassword) return response.writeHead(503).end("Demo access is disabled.");
      if (!isAuthorized(request, "demo", demoPassword)) return requireSignIn(response, "Demo sign-in required.");
    }
    if (usageRoute) {
      if (!ownerPassword) return response.writeHead(503).end("Owner access is disabled.");
      if (!owner) return requireSignIn(response, "Owner sign-in required.");
      if (url === "/api/usage") {
        const upstream = await nuanceRequest("/usage");
        if (!upstream.ok) throw new Error(`Nuance usage request returned ${upstream.status}`);
        return json(response, 200, await upstream.json());
      }
    }

    if (method === "POST" && url === "/api/nuance-token") {
      return json(response, 200, { token: await mintNuanceLiveToken(hosted ? (owner ? "cora-owner" : "cora-demo") : "cora-local-user") });
    }
    if (method === "POST" && url === "/api/tools") return await runTool(request, response);

    const file = FILES.get(url);
    if (method === "GET" && file) {
      const [filename, contentType] = file;
      const body = await readFile(new URL(filename, import.meta.url));
      return response.writeHead(200, { "Content-Type": contentType }).end(body);
    }
    return response.writeHead(404).end("Page not found");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Request failed");
    if (url === "/api/tools") {
      return json(response, 502, { error: { message: "The data source is unavailable right now." } });
    }
    return response.writeHead(502).end(url === "/api/nuance-token"
      ? "Couldn't start the conversation. Check the server configuration and try again."
      : "Couldn't load this resource. Try again shortly.");
  }
}
