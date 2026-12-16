/**
 * The admin page: look up an account, block or unblock it, give it Pro for a
 * while. Served at /admin behind Cloudflare Access: every request must carry
 * Access's signed assertion (`Cf-Access-Jwt-Assertion`) for this
 * application, checked here too, so a misconfigured route still refuses.
 * Without ACCESS_TEAM_DOMAIN and ACCESS_AUD it does not exist.
 */
import { organizationStatus, recordSubscription } from './billing.ts'
import type { AccountsEnv } from './env.ts'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
const fromBase64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))

let accessKeys: { at: number; team: string; keys: JsonWebKey[] } | undefined

async function accessJwks(env: AccountsEnv, now: number): Promise<JsonWebKey[]> {
  if (env.ACCESS_JWKS) return (JSON.parse(env.ACCESS_JWKS) as { keys: JsonWebKey[] }).keys
  const team = env.ACCESS_TEAM_DOMAIN!
  if (accessKeys && accessKeys.team === team && now - accessKeys.at < 3_600_000) return accessKeys.keys
  const response = await fetch(`https://${team}/cdn-cgi/access/certs`)
  if (!response.ok) throw new Error('Access keys unavailable')
  accessKeys = { at: now, team, keys: ((await response.json()) as { keys: JsonWebKey[] }).keys }
  return accessKeys.keys
}

/** The admin's email, if the request carries a valid Access assertion for this application. */
export async function accessAdmin(env: AccountsEnv, request: Request, now = Date.now()): Promise<string | undefined> {
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return undefined
  const token = request.headers.get('cf-access-jwt-assertion')
  const parts = token?.split('.')
  if (!parts || parts.length !== 3) return undefined
  try {
    const header = JSON.parse(new TextDecoder().decode(fromBase64url(parts[0]!)))
    const claims = JSON.parse(new TextDecoder().decode(fromBase64url(parts[1]!)))
    if (header.alg !== 'RS256') return undefined
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
    if (!audiences.includes(env.ACCESS_AUD) || claims.iss !== `https://${env.ACCESS_TEAM_DOMAIN}` || typeof claims.exp !== 'number' || claims.exp * 1000 < now) return undefined
    const jwk = (await accessJwks(env, now)).find(key => (key as { kid?: string }).kid === header.kid)
    if (!jwk) return undefined
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, fromBase64url(parts[2]!), new TextEncoder().encode(`${parts[0]}.${parts[1]}`))
    return ok && typeof claims.email === 'string' ? claims.email : undefined
  } catch {
    return undefined
  }
}

async function lookup(env: AccountsEnv, query: string) {
  const db = env.DB
  const users = await db.prepare('SELECT "id", "name", "email", "createdAt" FROM "user" WHERE lower("email") = lower(?) OR "id" = ? LIMIT 5')
    .bind(query, query).all<{ id: string; name: string; email: string; createdAt: string }>()
  const byOrg = await db.prepare('SELECT DISTINCT "userId" AS "id" FROM "member" WHERE "organizationId" = ?').bind(query).all<{ id: string }>()
  const ids = [...new Set([...users.results.map(user => user.id), ...byOrg.results.map(row => row.id)])]
  const out = []
  for (const id of ids) {
    const user = await db.prepare('SELECT "id", "name", "email", "createdAt" FROM "user" WHERE "id" = ?').bind(id).first()
    const signIns = await db.prepare('SELECT "providerId" FROM "account" WHERE "userId" = ?').bind(id).all<{ providerId: string }>()
    const orgs = await db.prepare('SELECT "organizationId" FROM "member" WHERE "userId" = ?').bind(id).all<{ organizationId: string }>()
    const organizations = []
    for (const { organizationId } of orgs.results) {
      const subscriptions = await db.prepare('SELECT "provider", "providerRef", "product", "plan", "periodEnd", "revoked", "environment" FROM "subscription" WHERE "organizationId" = ? ORDER BY "periodEnd" DESC')
        .bind(organizationId).all()
      const blocked = await db.prepare('SELECT "reason", "at" FROM "blocked" WHERE "organizationId" = ?').bind(organizationId).first()
      organizations.push({ status: await organizationStatus(env, organizationId), subscriptions: subscriptions.results, blocked })
    }
    out.push({ user, signIns: signIns.results.map(row => row.providerId), organizations })
  }
  return out
}

export async function adminRoute(env: AccountsEnv, request: Request, path: string): Promise<Response> {
  const admin = await accessAdmin(env, request)
  if (!admin) return new Response('Not found', { status: 404 })
  if (path === '/admin' && request.method === 'GET') {
    return new Response(ADMIN_PAGE, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'" } })
  }
  if (path === '/admin/api/lookup' && request.method === 'GET') {
    const query = new URL(request.url).searchParams.get('q')?.trim()
    return json(query ? await lookup(env, query) : [])
  }
  const body = await request.json().catch(() => ({})) as { organizationId?: string; reason?: string; days?: number }
  const organizationId = body.organizationId
  if (request.method !== 'POST' || !organizationId) return json({ error: 'Not found' }, 404)
  const exists = await env.DB.prepare('SELECT 1 FROM "organization" WHERE "id" = ?').bind(organizationId).first()
  if (!exists) return json({ error: 'No such organization' }, 404)
  if (path === '/admin/api/block') {
    await env.DB.prepare('INSERT OR REPLACE INTO "blocked" ("organizationId", "reason", "at") VALUES (?, ?, ?)').bind(organizationId, `${body.reason ?? ''} (${admin})`, Date.now()).run()
  } else if (path === '/admin/api/unblock') {
    await env.DB.prepare('DELETE FROM "blocked" WHERE "organizationId" = ?').bind(organizationId).run()
  } else if (path === '/admin/api/comp') {
    const days = Math.min(Math.max(Number(body.days) || 30, 1), 3650)
    const now = Date.now()
    await recordSubscription(env, organizationId, { provider: 'comp', providerRef: `comp-${crypto.randomUUID()}`, product: `comp by ${admin}`, plan: 'pro', periodEnd: now + days * 86_400_000, revoked: false, signedAt: now })
  } else {
    return json({ error: 'Not found' }, 404)
  }
  return json(await organizationStatus(env, organizationId))
}

const ADMIN_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Ambio accounts admin</title>
<style>
  :root { color-scheme: light dark; font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  body { margin: 24px; max-width: 900px; }
  input, button { font: inherit; padding: 6px 10px; }
  pre { white-space: pre-wrap; border: 1px solid #8884; border-radius: 8px; padding: 12px; }
  .row { display: flex; gap: 8px; align-items: center; margin: 8px 0; flex-wrap: wrap; }
</style></head><body>
<h1>Ambio accounts</h1>
<form id="search" class="row"><input id="q" placeholder="Email, user id or organization id" size="40"><button>Look up</button></form>
<div class="row"><input id="org" placeholder="Organization id" size="40"><input id="days" type="number" value="30" min="1" style="width:6em"> days
  <button data-act="comp">Give Pro</button><input id="reason" placeholder="Reason"><button data-act="block">Block</button><button data-act="unblock">Unblock</button></div>
<pre id="out"></pre>
<script>
const out = document.getElementById('out');
const show = value => { out.textContent = JSON.stringify(value, null, 2); };
document.getElementById('search').onsubmit = async event => {
  event.preventDefault();
  show(await (await fetch('/admin/api/lookup?q=' + encodeURIComponent(document.getElementById('q').value))).json());
};
for (const button of document.querySelectorAll('[data-act]')) button.onclick = async () => {
  const body = { organizationId: document.getElementById('org').value.trim(), days: Number(document.getElementById('days').value), reason: document.getElementById('reason').value };
  show(await (await fetch('/admin/api/' + button.dataset.act, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json());
};
</script></body></html>`
