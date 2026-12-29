// A self-contained sample library. The preview uses the same analyzer as a signed-in user.
export const samples = [
  ['日落之前，沿海公路', 32],
  ['雨夜漫游指南', 46],
  ['Jazz · 微醺时刻', 28],
  ['夏天的风吹过草地', 54],
  ['耳机里的小宇宙', 36],
  ['摇滚不眠夜', 40],
  ['潮汐与白噪音', 20],
  ['午后钢琴曲', 24],
  ['花开有声', 18],
  ['山间来信', 30],
  ['Groove 星期五', 26],
  ['驶向旷野', 38],
].map(([name, count], index) => ({
  name,
  count,
  cover: index,
  id: index + 1,
  owned: [0, 1, 3, 5, 7, 11].includes(index),
}))

const albums = [
  '橘色海岸',
  '城市倒影',
  '黑胶酒馆',
  '风的来信 电影原声带',
  '星球日记',
  '地下舞台 演唱会 Live',
  '海水之声',
  '琴键与光',
  '花房来客',
  '一座雪山',
  '摩登派对 综艺原声 第1期',
  '最后一班车',
]
const artists = [
  '岛屿电台',
  '夜猫俱乐部',
  'Blue Trio',
  '南方树屋',
  '九月回声',
  '野声乐队',
  'Wave Field',
  '迟夏',
  '阿榆',
  '山眠',
  'Lucky Kitten',
  '旧公路',
]
const titles = [
  '落日返航',
  '霓虹站台',
  '夜间散步',
  '低空飞行',
  '月亮来电',
  '公路尽头',
  '南岸',
  '晴日将至',
  '浪潮',
  '电台往事',
  '金色海面',
  '星尘',
  '凌晨四点',
  '海鸟与风',
  '短暂相遇',
  '海边剧场',
  '橘子汽水',
  '白夜',
  '灰色岛屿',
  '四月小雨',
  '街角咖啡馆',
  '无人的车站',
  '雾中花园',
  '月光来信',
  '春末',
  '柏油路',
  '纸船',
  '黄昏剪影',
  '等候潮汐',
  '初夏的梦',
  '时差',
  '车窗',
  '第九种蓝',
  '十字路口',
  '月球背面',
  '别处',
]

function albumSongs(id) {
  const cover = (id - 1) % albums.length
  const edition = Math.floor((id - 1) / albums.length) + 1
  return Array.from({ length: 6 + (id % 5) }, (_, i) => ({
    id: id * 100 + i,
    albumId: id,
    cover,
    name: titles[(id * 3 + i) % titles.length],
    album: albums[cover] + (edition > 1 ? ' Vol. ' + edition : ''),
    artist: artists[cover],
  }))
}

export async function demoApi(method, { id, offset, limit }) {
  if (method === 'tracks') {
    const source = samples[id - 1]
    const songs = Array.from({ length: source.count / 2 }, (_, i) =>
      albumSongs(id + i).slice(0, 2),
    ).flat()
    return { songs: songs.slice(offset, offset + limit) }
  }
  if (method === 'album') {
    const songs = albumSongs(id)
    const { album: name, cover, artist } = songs[0]
    return { songs, album: { name, artist: cover === 8 ? '群星' : artist } }
  }
  throw new Error('示例模式仅供预览')
}
