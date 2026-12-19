/**
 * Nightly stream sync - keeps iptv-org sourced channels alive on their own.
 *
 * Stream URLs rot. For every catalog entry that came from the public
 * iptv-org index (matched by its tvgId, e.g. "HiruTV.lk@SD"), this looks up
 * the streams the index currently lists for that channel, keeps the ones a
 * browser on our site can really play, and writes them to
 * src/lib/syncedStreams.json. The app adds them to the channel as extra
 * failover sources (see src/lib/allChannels.js). The catalog file itself is
 * never rewritten.
 *
 * Scope is deliberately narrow: only sources that already declare iptv-org
 * as their origin, and within the Sri Lankan sources only Sri Lankan
 * broadcasters (.lk ids).
 *
 * Run: node scripts/sync-streams.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'
import * as sources from '../src/lib/multipleChannelData.js'
import { SITE_ORIGIN, mapPool, probePlaylist } from './lib/probe.mjs'

const INDEX_URL = 'https://iptv-org.github.io/api/streams.json'
const OUT_FILE = new URL('../src/lib/syncedStreams.json', import.meta.url)
const MAX_PER_CHANNEL = 2
const CONCURRENCY = 8
const LANKA_SLUGS = new Set(['lanka', 'sri-lanka-tv'])
// "SD"/"HD" feeds only describe picture quality, so they are interchangeable.
// Any other feed (English, Arabic, US, ...) is a different programme.
const QUALITY_FEED = /^(SD|HD|FHD|UHD|4K)$/i

const feedMatches = (wanted, offered) =>
  wanted === offered || (QUALITY_FEED.test(wanted || 'SD') && QUALITY_FEED.test(offered || 'SD'))

function shouldSync(source, channelId) {
  if (!String(source.source || '').includes('iptv-org/iptv')) return false
  if (LANKA_SLUGS.has(source.slug)) return channelId.endsWith('.lk')
  return true
}

// ─── Load the index ───────────────────────────────────────────────────────────

let index
try {
  const res = await fetch(INDEX_URL, { signal: AbortSignal.timeout(90000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  index = await res.json()
} catch (error) {
  console.error(`could not load the iptv-org index (${error.message}) - keeping previous syncedStreams.json`)
  process.exit(1)
}

const byChannel = new Map()
for (const stream of index) {
  if (!stream.channel || !stream.url) continue
  // A browser cannot send a custom User-Agent or Referer, and an HTTPS page
  // cannot play plain-HTTP media
  if (stream.user_agent || stream.referrer || !stream.url.startsWith('https://')) continue
  const list = byChannel.get(stream.channel)
  if (list) list.push(stream)
  else byChannel.set(stream.channel, [stream])
}

// ─── Candidates per catalog entry ─────────────────────────────────────────────

const catalogUrls = new Set(
  Object.values(sources)
    .flatMap((s) => (Array.isArray(s?.data) ? s.data : []))
    .map((ch) => ch.url)
    .filter(Boolean),
)

const wanted = new Map() // tvgId -> candidate URLs
for (const source of Object.values(sources)) {
  if (!Array.isArray(source?.data)) continue
  for (const entry of source.data) {
    if (!entry.tvgId || wanted.has(entry.tvgId)) continue
    const [channelId, feed] = entry.tvgId.split('@')
    if (!shouldSync(source, channelId)) continue
    const candidates = (byChannel.get(channelId) || [])
      .filter((stream) => feedMatches(feed, stream.feed))
      .map((stream) => stream.url)
      // URLs already in the catalog are covered by the health check
      .filter((url) => !catalogUrls.has(url))
    if (candidates.length) wanted.set(entry.tvgId, [...new Set(candidates)])
  }
}

const toProbe = [...new Set([...wanted.values()].flat())]
console.log(`${wanted.size} channels have new index streams - probing ${toProbe.length} URLs`)

const results = await mapPool(
  toProbe,
  CONCURRENCY,
  (url) => probePlaylist(url, { origin: SITE_ORIGIN }),
  (done, total) => {
    if (done % 25 === 0 || done === total) console.log(`probed ${done}/${total}`)
  },
)
const playable = new Set(toProbe.filter((_, i) => results[i].ok && results[i].cors))

// Nothing playable out of many candidates means this machine's network is
// broken - do not wipe the previous results.
if (toProbe.length > 10 && playable.size === 0) {
  console.error('no candidate stream was reachable - assuming a network problem here, keeping previous syncedStreams.json')
  process.exit(1)
}

// ─── Write ────────────────────────────────────────────────────────────────────

const streams = {}
for (const tvgId of [...wanted.keys()].sort()) {
  const urls = wanted.get(tvgId).filter((url) => playable.has(url)).slice(0, MAX_PER_CHANNEL)
  if (urls.length) streams[tvgId] = urls
}

let previous = null
try {
  previous = JSON.parse(readFileSync(OUT_FILE, 'utf8'))
} catch {
  // first run
}

// Leave the file untouched when nothing changed, so the nightly job does not
// commit a new timestamp every day
if (previous && JSON.stringify(previous.streams) === JSON.stringify(streams)) {
  console.log(`no change - ${Object.keys(streams).length} channels have extra sources`)
} else {
  writeFileSync(OUT_FILE, JSON.stringify({ syncedAt: new Date().toISOString(), streams }, null, 2) + '\n')
  console.log(
    `wrote syncedStreams.json - ${Object.keys(streams).length} channels gained ` +
      `${Object.values(streams).flat().length} extra sources`,
  )
}
