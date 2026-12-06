// Pure pieces of the team listener: its response headers and the bind guard.
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
export const pageCsp = (scriptHashes, styleHashes) => CSP.replace("script-src 'self'; style-src 'self'", `script-src ${scriptHashes.join(" ")}; style-src ${styleHashes.join(" ")}`);
export const SECURITY = Object.freeze({
  "content-security-policy": CSP,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
  "cache-control": "no-store",
});

export function refuseBind(bind) {
  const b = String(bind ?? "").trim();
  if (!b) return "no bind address";
  if (b === "0.0.0.0" || b === "::" || b === "0:0:0:0:0:0:0:0" || b === "*") return `refusing to bind ${b}: pass the one interface address teammates reach`;
  return null;
}
