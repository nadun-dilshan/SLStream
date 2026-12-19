/**
 * Nightly stream health check.
 * Probes every channel URL and writes src/lib/streamStatus.json with the
 * list of dead URLs. The app badges those channels as "Offline" and sinks
 * them to the end of category lists.
 *
 * Run: node scripts/check-streams.mjs
 */
import { writeFileSync } from 'node:fs'
import * as sources from '../src/lib/multipleChannelData.js'

const TIMEOUT_MS = 10000
const CONCURRENCY = 12
const RETRY_DELAY_MS = 2000
const MAX_DEAD_RATIO = 0.85

const urls = [
  ...new Set(
    Object.values(sources)
      .flatMap((s) => (Array.isArray(s?.data) ? s.data : []))
      .map((ch) => ch.url)
      .filter(Boolean),
  ),
]

/**
 * One attempt. "ok" means the server answered 2xx AND the body is an HLS
 * playlist - many dead streams answer 200 with an HTML error or parking page.
 * "retry" is set for failures that are often transient (timeouts, resets, 5xx).
 */
async function attempt(url) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    // GET (not HEAD) - many HLS origins reject HEAD.
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'user-agent': 'Mozilla/5.0 (SLStream health check)' },
    })
    if (!res.ok) {
      res.body?.cancel?.().catch(() => {})
      return { ok: false, retry: res.status >= 500 || res.status === 429 }
    }
    // Only the first chunk is needed to recognise a playlist
    const reader = res.body?.getReader()
    const { value } = reader ? await reader.read() : {}
    reader?.cancel().catch(() => {})
    const head = value ? new TextDecoder().decode(value.subarray(0, 2048)) : ''
    return { ok: head.includes('#EXTM3U'), retry: false }
  } catch {
    return { ok: false, retry: true }
  } finally {
    clearTimeout(timer)
  }
}

/** A stream is only reported dead after a second try - one blip is not an outage. */
async function probe(url) {
  const first = await attempt(url)
  if (first.ok || !first.retry) return first.ok
  await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS))
  return (await attempt(url)).ok
}

const dead = []
let done = 0
let next = 0

// Worker pool: a slow URL holds one slot instead of stalling a whole batch
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (next < urls.length) {
      const url = urls[next++]
      if (!(await probe(url))) dead.push(url)
      done++
      if (done % 25 === 0 || done === urls.length) {
        console.log(`checked ${done}/${urls.length} (${dead.length} dead)`)
      }
    }
  }),
)

// If nearly everything looks dead, the problem is this machine's network, not
// the streams. Keep the previous status file instead of marking the whole
// catalog offline.
if (urls.length > 20 && dead.length / urls.length > MAX_DEAD_RATIO) {
  console.error(
    `${dead.length}/${urls.length} streams unreachable - assuming a network problem here, keeping previous streamStatus.json`,
  )
  process.exit(1)
}

const status = {
  checkedAt: new Date().toISOString(),
  total: urls.length,
  deadUrls: dead.sort(),
}

writeFileSync(
  new URL('../src/lib/streamStatus.json', import.meta.url),
  JSON.stringify(status, null, 2) + '\n',
)
console.log(`wrote streamStatus.json - ${dead.length}/${urls.length} dead`)
