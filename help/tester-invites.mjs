import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

const INVITE_LIFETIME_SECONDS = 7 * 24 * 60 * 60;
const INVITE_FORMAT = /^([a-f0-9]{32})\.([0-9]{10})\.([a-zA-Z0-9_-]{43})$/;

function signingKey(ownerPassword) {
  const apiKey = process.env.LINA_NUANCE_API_KEY?.trim();
  if (!apiKey || !ownerPassword) return null;
  return createHmac("sha256", apiKey).update("lina-tester-invites:").update(ownerPassword).digest();
}

export function createTesterInvite(ownerPassword) {
  const key = signingKey(ownerPassword);
  if (!key) return null;
  const id = randomUUID().replaceAll("-", "");
  const expiry = Math.floor(Date.now() / 1000) + INVITE_LIFETIME_SECONDS;
  const value = `${id}.${expiry}`;
  const signature = createHmac("sha256", key).update(value).digest("base64url");
  return { path: `/testers#${value}.${signature}`, expiresAt: new Date(expiry * 1000).toISOString() };
}

export function getTesterId(authorization, ownerPassword) {
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) return null;
  const match = INVITE_FORMAT.exec(authorization.slice("Bearer ".length));
  if (!match) return null;
  const [, id, expiry, signature] = match;
  if (Number(expiry) <= Math.floor(Date.now() / 1000)) return null;
  const key = signingKey(ownerPassword);
  if (!key) return null;
  const expected = createHmac("sha256", key).update(`${id}.${expiry}`).digest("base64url");
  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    ? `lina-tester-${id}`
    : null;
}
