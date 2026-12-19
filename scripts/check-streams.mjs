/**
 * Nightly stream health check.
 * Probes every channel URL and writes src/lib/streamStatus.json:
 *
 *   deadUrls          - no playable HLS playlist at this URL
 *   httpOnlyUrls      - alive over http:// but not over https://. The site is
 *                       served over HTTPS, where browsers block plain-HTTP
 *                       media, so these cannot play there.
 *   offlineYoutubeIds - YouTube channels that are not live right now
 *
 * The app hides channels with no working source (see src/lib/allChannels.js).
 *
 * Run: node scripts/check-streams.mjs
 */
import { writeFileSync } from 'node:fs'
import * as sources from '../src/lib/multipleChannelData.js'
import { mapPool, probePlaylist, youtubeIsLive } from './lib/probe.mjs'

const CONCURRENCY = 12
const MAX_DEAD_RATIO = 0.85

const entries = Object.values(sources).flatMap((s) => (Array.isArray(s?.data) ? s.data : []))
const urls = [...new Set(entries.map((ch) => ch.url).filter(Boolean))]
const youtubeIds = [...new Set(entries.map((ch) => ch.youtube).filter(Boolean))]

const progress = (done, total) => {
  if (done % 25 === 0 || done === total) console.log(`checked ${done}/${total}`)
}

const alive = await mapPool(urls, CONCURRENCY, async (url) => (await probePlaylist(url)).ok, progress)
const dead = urls.filter((_, i) => !alive[i])

// If nearly everything looks dead, the problem is this machine's network, not
// the streams. Keep the previous status file instead of marking the whole
// catalog offline.
if (urls.length > 20 && dead.length / urls.length > MAX_DEAD_RATIO) {
  console.error(
    `${dead.length}/${urls.length} streams unreachable - assuming a network problem here, keeping previous streamStatus.json`,
  )
  process.exit(1)
}

// Plain-HTTP streams that are alive: can the same stream be reached over HTTPS?
// (The player upgrades http:// to https:// when the page itself is HTTPS.)
const httpAlive = urls.filter((url, i) => alive[i] && url.startsWith('http://'))
const httpsOk = await mapPool(
  httpAlive,
  CONCURRENCY,
  async (url) => (await probePlaylist('https://' + url.slice(7))).ok,
)
const httpOnly = httpAlive.filter((_, i) => !httpsOk[i])

// YouTube channels: only a definite "not live" counts as offline
const youtubeLive = await mapPool(youtubeIds, 3, youtubeIsLive)
const offlineYoutube = youtubeIds.filter((_, i) => youtubeLive[i] === false)

const status = {
  checkedAt: new Date().toISOString(),
  total: urls.length,
  deadUrls: dead.sort(),
  httpOnlyUrls: httpOnly.sort(),
  offlineYoutubeIds: offlineYoutube.sort(),
}

writeFileSync(
  new URL('../src/lib/streamStatus.json', import.meta.url),
  JSON.stringify(status, null, 2) + '\n',
)
console.log(
  `wrote streamStatus.json - ${dead.length}/${urls.length} dead, ${httpOnly.length} http-only, ` +
    `${offlineYoutube.length}/${youtubeIds.length} YouTube channels offline`,
)
