// The dashboard can only read fixed aggregates. No session identifiers or emails leave D1.
export async function onRequest({ request, env }) {
  const reply = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } })
  if (request.method !== 'GET') return reply(405, {})
  const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('Authorization'))?.[1]
  if (!token || !env.REPORT_KEY_HASH) return reply(401, {})
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  if (hash !== env.REPORT_KEY_HASH) return reply(401, {})
  const days = Number(new URL(request.url).searchParams.get('days') || 7)
  if (![1, 7, 30].includes(days)) return reply(400, {})
  const since = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10)
  const db = env.DB
  try {
    const [views, events, totals, steps, list] = await db.batch([
      db.prepare('SELECT day, views FROM page_views WHERE day >= ? ORDER BY day').bind(since),
      db.prepare('SELECT event, properties, sum(total) AS total FROM usage_counts WHERE day >= ? GROUP BY event, properties').bind(since),
      db.prepare(`WITH people AS (
        SELECT visitor, count(*) AS visits, min(day) AS first_day, max(day) AS last_day, max(step) AS furthest, sum(seconds) AS duration
        FROM sessions WHERE day >= ? GROUP BY visitor
      ) SELECT count(*) AS visitors, coalesce(sum(visits),0) AS visits,
        coalesce(sum(duration),0) AS seconds, count(*) FILTER (WHERE furthest=6) AS converted,
        count(*) FILTER (WHERE first_day<>last_day OR EXISTS
          (SELECT 1 FROM sessions s WHERE s.visitor = people.visitor AND s.day < ? AND s.day >= date('now','-29 days'))) AS "returning"
        FROM people`).bind(since, since),
      db.prepare('SELECT step, count(*) AS total FROM sessions WHERE day >= ? GROUP BY step').bind(since),
      db.prepare('SELECT count(*) AS subscribers FROM subscribers')
    ])
    return reply(200, { days, since, views: views.results, events: events.results, steps: steps.results,
      ...totals.results[0], ...list.results[0] })
  } catch {
    return reply(503, {})
  }
}
