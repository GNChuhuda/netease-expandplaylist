// Calendar year of the catalogue entry in China, not necessarily the first
// recording date. Heat is a catalogue score, never an individual play count.
const thisYear = () => new Date(Date.now() + 8 * 3600000).getUTCFullYear()
const target = n => Math.ceil(n / 5)
const count = (map, key) => map.get(key) || 0
const bump = (map, key) => map.set(key, count(map, key) + 1)

function ageBand(year, now) {
  if (!Number.isInteger(year) || year < 1900 || year > now) return 'unknownYear'
  if (year <= now - 10) return 'old'
  return year >= now - 2 ? 'recent' : 'middleYear'
}

function heatBand(heat) {
  if (!Number.isFinite(heat) || heat <= 0 || heat > 100) return 'unknownHeat'
  if (heat <= 50) return 'low'
  return heat >= 90 ? 'hot' : 'middleHeat'
}

export function summarizeBalance(songs) {
  const now = thisYear()
  const summary = { total: songs.length, old: 0, recent: 0, hot: 0, low: 0, unknownYear: 0, unknownHeat: 0 }
  for (const song of songs) {
    const age = ageBand(song.releaseYear, now)
    const heat = heatBand(song.popularity)
    if (age in summary) summary[age]++
    if (heat in summary) summary[heat]++
  }
  return summary
}

// null means automatic. Zero is an explicit preference for the other end.
const percent = value => Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : null
export function balancePreferences({ balanced, recentPercent, lowPercent }) {
  return balanced ? Object.freeze({
    recentPercent: percent(recentPercent), lowPercent: percent(lowPercent),
  }) : null
}

function ratioTargets(size, preferences) {
  const recent = percent(preferences.recentPercent)
  const low = percent(preferences.lowPercent)
  const targets = {}
  if (recent !== null) {
    targets.recent = Math.round(size * recent / 100)
    targets.old = size - targets.recent
  }
  if (low !== null) {
    targets.low = Math.round(size * low / 100)
    targets.hot = size - targets.low
  }
  return targets
}

export function needsBalance(songs, preferences = {}) {
  const counts = summarizeBalance(songs)
  const targets = ratioTargets(songs.length, preferences)
  return ['old', 'recent', 'hot', 'low'].some(key => counts[key] < (targets[key] ?? target(songs.length)))
}

// Maximum remaining matches in the 2×2 age/heat table. For each popularity
// column we can count either its quota or its available songs, capped by age.
// The tightest of the four bounds is the capacity of the bipartite matching.
function pairCapacity(groups, { recent, old, hot, low }) {
  const { recenthot, recentlow, oldhot, oldlow } = groups
  return Math.min(
    Math.min(recent, recenthot + recentlow) + Math.min(old, oldhot + oldlow),
    hot + Math.min(recent, recentlow) + Math.min(old, oldlow),
    low + Math.min(recent, recenthot) + Math.min(old, oldhot),
    hot + low,
  )
}

// Re-evaluate after every pick, since selecting a performer or album can
// invalidate several other candidates. A missing band can never count twice.
function chooseForRatios(choices, groups, quotas, totals) {
  const need = {}
  for (const key of Object.keys(quotas)) need[key] = Math.max(0, quotas[key] - totals[key])
  const capacity = groups && pairCapacity(groups, need)
  let best
  let bestMatches = -1
  for (const choice of choices.values()) {
    const { age, heat, pair } = choice.row
    const matches = Number(need[age] > 0) + Number(need[heat] > 0)
    if (capacity) {
      if (matches < 2) continue
      const after = { ...need, [age]: need[age] - 1, [heat]: need[heat] - 1 }
      if (pairCapacity({ ...groups, [pair]: groups[pair] - 1 }, after) < capacity - 1) continue
    }
    if (matches > bestMatches || (matches === bestMatches && choice.priority > best.priority)) {
      best = choice
      bestMatches = matches
    }
  }
  return best?.row
}

// Results are already filtered and sorted by relevance. Keep the original
// score for explanations. Spread the four overlapping targets across the
// list; a new low-heat track counts towards both. No target is a hard filter.
export function mixBalanced(eligible, maximum, exposure, canTake, take, preferences = {}) {
  if (!maximum || !eligible.length) return
  const size = Math.min(maximum, eligible.length)
  const quotas = ratioTargets(size, preferences)
  const manual = Object.keys(quotas).length > 0
  const both = 'recent' in quotas && 'low' in quotas
  const now = thisYear()
  const depth = new Map()
  const available = new Map()
  const pool = eligible.map(entry => {
    const { best, styles } = entry.candidate
    const seed = Number(best.seed.id)
    const family = best.seed.artists?.[0]?.id || best.seed.artist || seed
    const previous = exposure?.get(seed) || 0
    const age = ageBand(entry.song.releaseYear, now)
    const heat = heatBand(entry.song.popularity)
    bump(depth, seed)
    bump(available, age)
    bump(available, heat)
    return {
      entry, seed, family, styles, age, heat, pair: manual ? age + heat : null,
      base: entry.score - 0.055 * Math.log2(1 + previous),
    }
  })
  const picked = new Map()
  const families = new Map()
  const tags = new Map()
  const totals = { old: 0, recent: 0, hot: 0, low: 0 }
  // With several batches left, avoid spending a whole scarce band or
  // exhausting all the short similar-song lists on the second page.
  const horizon = exposure ? Math.min(6, Math.max(1, Math.floor(pool.length / maximum))) : 1
  const goals = {}
  const nominal = target(maximum)
  const half = Math.ceil(maximum / 2)
  for (const key of Object.keys(totals)) {
    goals[key] = Math.min(nominal, Math.ceil(count(available, key) / horizon))
  }
  const spread = Math.ceil(maximum * 0.55)
  const cap = Math.ceil(maximum / 7)
  function priorityFor(key, position) {
    if (key in quotas) {
      // Interleave the requested bands rather than putting one at the end.
      const gap = position * quotas[key] / size - totals[key]
      return 0.35 * Math.max(-3, Math.min(3, gap))
    }
    if (!goals[key]) return 0
    if (totals[key] < Math.min(target(position), goals[key])) return 0.68
    if (totals[key] >= goals[key] && goals[key] < nominal) return -0.45
    // Soft ceiling so one era or popularity band needn't dominate the batch.
    return totals[key] >= half ? -0.20 : 0
  }
  const bonus = {}
  for (let n = 0; n < size; n++) {
    for (const key of Object.keys(totals)) bonus[key] = priorityFor(key, n + 1)
    const groups = both && { recentlow: 0, recenthot: 0, oldlow: 0, oldhot: 0 }
    const choices = manual && new Map()
    let winner
    let highest = -Infinity
    for (const row of pool) {
      if (row.done) continue
      const { entry, age, heat, seed, family, styles } = row
      // Only the four explicit bands qualify. Middle and unknown metadata
      // remain eligible, but are never counted as scarce or niche.
      const used = count(picked, seed)
      let priority = row.base + (bonus[age] || 0) + (bonus[heat] || 0) - 0.25 * used
      if (exposure && n >= spread && depth.get(seed) < 8) priority -= 1
      if (used >= cap) priority -= 0.75
      if (used >= half) priority -= 3
      // Related public playlist tags are weak context, not a song genre.
      // Use one bonus at most, even when the source lists several tags.
      if (styles?.size) {
        let least = Infinity
        for (const tag of styles) least = Math.min(least, count(tags, tag))
        priority += 0.27 / (1 + least)
      }
      priority += 0.07 / (1 + count(families, family))
      const pair = row.pair
      // Counts larger than the remaining number of slots cannot change
      // feasibility. After that, only check songs that could win their group.
      const countPair = both && groups[pair] < size - n
      const better = priority > (manual ? choices.get(pair)?.priority ?? -Infinity : highest)
      if (!better && !countPair) continue
      // Artist, album and version constraints can only get stricter.
      if (!canTake(entry)) { row.done = true; continue }
      if (countPair) groups[pair]++
      if (!better) continue
      if (manual) {
        choices.set(pair, { row, priority })
      } else {
        highest = priority
        winner = row
      }
    }
    if (manual) winner = chooseForRatios(choices, groups, quotas, totals)
    if (!winner) break
    winner.done = true
    take(winner.entry)
    bump(picked, winner.seed)
    bump(families, winner.family)
    if (winner.styles) for (const tag of winner.styles) bump(tags, tag)
    if (winner.age in totals) totals[winner.age]++
    if (winner.heat in totals) totals[winner.heat]++
  }
}
