// Use the album credit, not the number of singers on any individual track.
export const ALBUM_TYPES = Object.freeze({
  ost: 'OST 原声带', live: 'Live 现场', various: '群星专辑', variety: '综艺专辑',
})

const normalize = value => typeof value === 'string'
  ? value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase() : ''

// NetEase often calls shows "现场版" and credits film scores to "Various
// Artists". Use specific album-level evidence before those broader labels.
const showTitle = /[综綜][艺藝]|第\s*[零〇一二三四五六七八九十百两\d]+\s*期/
const showName = /[乐樂][队隊]的夏天|奔赴[!· ]*万人现场|中国(?:好声音|新歌声|新说唱|有嘻哈|好歌曲)|我是歌手|^歌手\s*(?:20\d\d|第.{1,3}季|·当打之年)|[声聲]生不息|[声聲]入人心|天[赐賜]的[声聲]音|蒙面唱[将將]|[闪閃]光的[乐樂][队隊]|披荆斩棘的哥哥|乘风破浪的姐姐|[创創]造(?:营|101)|[说說]唱(?:新世代|梦工厂|巅峰对决)|\bthe voice (?:us|uk|australia|season)\b/
const soundtracks = [
  /原[声聲](?:[带帶]|音[乐樂]|[碟集辑輯]|歌曲|大碟)|(?:[电電]影|[电電][视視][剧劇]?|影[视視]|[剧劇]集|网剧|[动動]漫|[动動][画畫]|[游遊][戏戲]|[剧劇])[版集]?原[声聲]/,
  /(?:[电電]影|影视|电视剧|游戏)配[乐樂]|サウンドトラック|オリジナルサントラ|사운드트랙/,
  /\bo[. ]?s[. ]?t\b|\bsound[ -]?tracks?\b|\boriginal (?:motion picture |film |game |television )?score\b/,
  /\bmusic (?:from|for) the (?:motion picture|film|movie|series|game)\b/,
]
const performances = [
  /演唱[会會]|音[乐樂][会會]|[现現][场場](?:版|[录錄]音|[专專][辑輯]|[纪紀]念|[实實][录錄]|及|合[辑輯]|[演音]|$)|巡演[实實][录錄]|ライブ(?:音源|アルバム|盤)/,
  /\blive (?:at|in|from|on|session|version|concert|recording|tour|album|edition|show)\b|\bin concert\b/,
  /\blive\b(?:\s*\d{4})?[\s!\])】》」.]*$|[(【[]live[)】\]]/,
]
const collective = /^(?:(?:华语|華語|欧美|日韩|港台)?群星|[众眾]星|various artists?|various|v[./]a\.?|オムニバス|여러 아티스트)$/

export function classifyAlbum({ name, type, subType, artist, artists = [] } = {}) {
  const title = normalize(name)
  const categories = [type, subType].map(normalize)
  const credits = [artist, ...(Array.isArray(artists) ? artists : [])].map(normalize)
  const signals = [title, ...categories]
  if (signals.some(s => showTitle.test(s) || showName.test(s)) || credits.some(s => showName.test(s)))
    return ['variety']
  if (signals.some(s => soundtracks.some(re => re.test(s))) || categories.some(s => /^原[声聲]$/.test(s)))
    return ['ost']
  if (signals.some(s => performances.some(re => re.test(s))) || categories.some(s => /^[现現][场場]$/.test(s)))
    return ['live']
  if (credits.some(s => collective.test(s)) || categories.some(s => /^群星(?:合辑|专辑)?$/.test(s)) ||
      /^(?:群星合[辑輯]|群星[专專][辑輯]|[华華][语語]群星合[辑輯])/.test(title))
    return ['various']
  return []
}

// Preserve the relevant album credit when exporting to a single-artist field.
export function albumCredit({ artist, artists = [] }) {
  const credits = [artist, ...artists].filter(a => typeof a === 'string' && a.trim())
  return credits.find(a => showName.test(normalize(a))) ||
    credits.find(a => collective.test(normalize(a))) || credits[0]
}
