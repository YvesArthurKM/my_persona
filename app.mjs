import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { SYSTEM_PROMPT, TOOL_INSTRUCTIONS } from "./prompts.js";
import { GET_MARINE_CONDITIONS, getMarineConditions } from "./tools/weather.js";
import { LOOKUP_MARINE_TAXON, lookupMarineTaxon } from "./tools/taxonomy.js";
import { SUPPORT_PROMPT, SUPPORT_TOOL_INSTRUCTIONS } from "./help/prompts.js";
import { createTesterInvite, getTesterId } from "./help/tester-invites.mjs";
import { SEARCH_PFLEGEWAECHTER_HELP, searchPflegewaechterHelp } from "./tools/help.js";

const NUANCE_API = (process.env.NUANCE_API_URL || "https://api.nuancelabs.ai").replace(/\/+$/, "");

const TOOLS = new Map([
  [GET_MARINE_CONDITIONS.name, { definition: GET_MARINE_CONDITIONS, run: getMarineConditions }],
  [LOOKUP_MARINE_TAXON.name, { definition: LOOKUP_MARINE_TAXON, run: lookupMarineTaxon }],
]);

const SUPPORT_TOOLS = new Map([
  [SEARCH_PFLEGEWAECHTER_HELP.name, {
    definition: SEARCH_PFLEGEWAECHTER_HELP,
    run: searchPflegewaechterHelp,
  }],
]);

const PERSONAS = {
  cora: { id: "mira", prompt: SYSTEM_PROMPT, instructions: TOOL_INSTRUCTIONS, tools: TOOLS, camera: true },
  support: { id: "mira", prompt: SUPPORT_PROMPT, instructions: SUPPORT_TOOL_INSTRUCTIONS, tools: SUPPORT_TOOLS, camera: false },
};

const FILES = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/support", ["support.html", "text/html; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/page.js", ["page.js", "text/javascript; charset=utf-8"]],
  ["/usage", ["usage.html", "text/html; charset=utf-8"]],
  ["/usage.js", ["usage.js", "text/javascript; charset=utf-8"]],
]);

function nuanceRequest(path, options = {}) {
  const keyName = process.env.PERSONA_MODE === "lina" ? "LINA_NUANCE_API_KEY" : "NUANCE_API_KEY";
  const apiKey = process.env[keyName]?.trim();
  if (!apiKey) throw new Error(`${keyName} is not set`);
  return fetch(`${NUANCE_API}${path}`, {
    ...options,
    headers: { ...options.headers, Authorization: `Bearer ${apiKey}` },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
}

export async function mintNuanceLiveToken(endUserId, persona = PERSONAS.cora) {
  const response = await nuanceRequest("/session-tokens", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      personality: { persona_id: persona.id, system_prompt: persona.prompt },
      interface_setup: {
        video: { input: { camera: persona.camera } },
        delegation: {
          type: "responses",
          responses: {
            model: "default",
            instructions: persona.instructions,
            tools: Array.from(persona.tools.values(), ({ definition }) => definition),
          },
        },
        runtime_tools: { end_call: true },
      },
      end_user_id: endUserId,
    }),
  });
  if (!response.ok) {
    const info = await response.json().catch(() => null);
    throw new NuanceTokenError(response.status, info?.error?.code ?? info?.code);
  }
  const { token, warnings } = await response.json();
  if (Array.isArray(warnings) && warnings.length) {
    console.warn("Nuance session configuration warnings:", warnings);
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

async function runTool(request, response, tools) {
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
  const tool = tools.get(call?.name);
  if (!tool || !call.arguments || typeof call.arguments !== "object" || Array.isArray(call.arguments)) {
    return json(response, 400, { error: { message: "Unknown tool or invalid arguments." } });
  }
  return json(response, 200, await tool.run(call.arguments));
}

class NuanceTokenError extends Error {
  constructor(status, code) {
    const reason = typeof code === "string" && /^[a-z_]{1,50}$/.test(code) ? code : undefined;
    super(`Nuance token request returned ${status}${reason ? ` (${reason})` : ""}`);
    this.status = status;
    this.code = reason;
  }
}

function requireSignIn(response, message, linaOnly) {
  const realm = linaOnly ? "Lina Support" : "CoralPulse";
  return response.writeHead(401, {
    "WWW-Authenticate": `Basic realm="${realm}", charset="UTF-8"`,
  }).end(message);
}

export async function handleRequest(request, response, { hosted = false, path } = {}) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Cache-Control", "no-store");
  const { method, headers } = request;
  const route = path ?? new URL(request.url, "http://localhost").pathname;
  const linaOnly = process.env.PERSONA_MODE === "lina";
  const url = linaOnly && route === "/" ? "/support" : route;
  const host = headers.host ?? "";
  const protocol = hosted ? "https" : "http";
  if ((!hosted && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) ||
      (headers.origin && headers.origin !== `${protocol}://${host}`)) {
    return response.writeHead(403).end("Invalid request origin.");
  }

  if (linaOnly && ["/api/nuance-token", "/api/tools"].includes(url)) {
    return response.writeHead(404).end("Page not found");
  }

  const credentials = linaOnly ? "LINA" : "CORA";
  const ownerPassword = process.env[`${credentials}_OWNER_PASSWORD`];
  const owner = isAuthorized(request, "owner", ownerPassword);
  const testerPage = url === "/testers";
  const testerToken = url === "/api/testers/token";
  const testerTools = url === "/api/testers/tools";
  const createInvite = url === "/api/testers/invite";
  if (!linaOnly && (testerPage || testerToken || testerTools || createInvite)) {
    return response.writeHead(404).end("Page not found");
  }

  const usageRoute = method === "GET" && (url === "/usage" || url === "/api/usage");
  const support = testerToken || testerTools || ["/support", "/api/support/token", "/api/support/tools"].includes(url);
  const tokenRoute = testerToken || url === "/api/nuance-token" || url === "/api/support/token";
  const toolRoute = testerTools || url === "/api/tools" || url === "/api/support/tools";
  const demoRoute = (method === "GET" && (url === "/" || url === "/support")) ||
    (method === "POST" && !testerToken && !testerTools && (tokenRoute || toolRoute));

  try {
    if (method === "POST" && createInvite) {
      if (!ownerPassword) return response.writeHead(503).end("Owner access is disabled.");
      if (!owner) return requireSignIn(response, "Owner sign-in required.", linaOnly);
      const invite = createTesterInvite(ownerPassword);
      return invite ? json(response, 201, invite) : json(response, 503, { code: "invites_unavailable" });
    }
    const testerId = method === "POST" && (testerToken || testerTools)
      ? getTesterId(headers.authorization, ownerPassword)
      : null;
    if (method === "POST" && (testerToken || testerTools) && !testerId) {
      return json(response, 401, { code: "tester_invite_required" });
    }
    if (hosted && demoRoute && !owner) {
      const demoPassword = process.env[`${credentials}_DEMO_PASSWORD`];
      if (!demoPassword && !ownerPassword) return response.writeHead(503).end("Demo access is disabled.");
      if (!isAuthorized(request, "demo", demoPassword)) return requireSignIn(response, "Demo sign-in required.", linaOnly);
    }
    if (usageRoute) {
      if (!ownerPassword) return response.writeHead(503).end("Owner access is disabled.");
      if (!owner) return requireSignIn(response, "Owner sign-in required.", linaOnly);
      if (url === "/api/usage") {
        const upstream = await nuanceRequest("/usage");
        if (!upstream.ok) throw new Error(`Nuance usage request returned ${upstream.status}`);
        return json(response, 200, await upstream.json());
      }
    }

    const persona = support ? PERSONAS.support : PERSONAS.cora;
    if (method === "POST" && tokenRoute) {
      const prefix = support ? "pflegewaechter-support" : "cora";
      const role = hosted ? (owner ? "owner" : "demo") : "local-user";
      return json(response, 200, { token: await mintNuanceLiveToken(testerId ?? `${prefix}-${role}`, persona) });
    }
    if (method === "POST" && toolRoute) return await runTool(request, response, persona.tools);

    const file = FILES.get(testerPage ? "/support" : url);
    if (method === "GET" && file) {
      const [filename, contentType] = file;
      let body = await readFile(new URL(filename, import.meta.url));
      if (linaOnly && (url === "/support" || testerPage)) {
        body = body.toString().replace(/^[^\S\r\n]*<a class="nav-link" href="\/">Cora demo<\/a>\r?\n/m, "");
        if (testerPage) {
          response.setHeader("Referrer-Policy", "no-referrer");
          body = body.replace('href="/support">Pflegewächter', 'href="/testers">Pflegewächter');
        }
      }
      if (linaOnly && url === "/usage") {
        body = body.toString()
          .replace('<section id="tester-invites" hidden>', '<section id="tester-invites">')
          .replaceAll("CoralPulse Initiative", "Lina Support")
          .replace("Back to Cora", "Back to Lina");
      }
      return response.writeHead(200, { "Content-Type": contentType }).end(body);
    }
    return response.writeHead(404).end("Page not found");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Request failed");
    if (tokenRoute && error instanceof NuanceTokenError && [403, 429].includes(error.status)) {
      return json(response, error.status, { code: error.code ?? "nuance_token_refused" });
    }
    if (toolRoute) {
      return json(response, 502, { error: { message: "The data source is unavailable right now." } });
    }
    return response.writeHead(502).end(tokenRoute
      ? "Couldn't start the conversation. Check the server configuration and try again."
      : "Couldn't load this resource. Try again shortly.");
  }
}
