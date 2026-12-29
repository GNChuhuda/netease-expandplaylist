import { $, escape, toast } from './ui.mjs'
import { icon } from './icons.mjs'
import { readFusion, combineFusion, fusionInputs } from './fusion.mjs'

const actions = {
  union: ['合并去重', '按选择顺序合并所有歌曲，相同歌曲 ID 只保留第一次出现的位置。'],
  intersection: ['取交集', '只留下每张歌单都有的歌曲，按第一张歌单的顺序排列。'],
  difference: ['取差集', '从第一张歌单里减去其他歌单已有的歌。点「设为第一张」可以调整方向。'],
  mix: ['混合推荐', '每张歌单同等重要。参考所有来源找新歌，默认排除全部原曲。'],
  weighted: ['加权推荐', '拖动滑块调整各歌单的影响力。百分比是推荐偏好，实际数量还取决于可用候选和筛选条件。'],
}
const isRecommendation = op => op === 'mix' || op === 'weighted'

// All source choices and their weights belong to the current account and tab.
export function createFusionView(changed) {
  const controls = $('fusionControls')
  const list = $('fusionSources')
  const choices = $('fusionActions')
  let operation = 'union'
  let rows = []
  function reset() {
    rows = []
    operation = 'union'
    controls.hidden = true
    list.replaceChildren()
  }
  function has(item) {
    return rows.some(r => r.item.id === item.id)
  }
  function toggle(item) {
    const i = rows.findIndex(r => r.item.id === item.id)
    if (i >= 0) rows.splice(i, 1)
    else if (item.count) rows.push({ item, weight: rows.length ? 100 / rows.length : 100 })
    else return toast('这张歌单没有歌曲，请选择其他歌单。')
    const total = rows.reduce((sum, row) => sum + row.weight, 0)
    for (const row of rows) row.weight = 100 * row.weight / total
    if (rows.length === 2) {
      rows[0].weight = Math.min(99, Math.max(1, Math.round(rows[0].weight)))
      rows[1].weight = 100 - rows[0].weight
    }
    render()
  }
  function update() {
    const sources = rows.map(r => r.item)
    const weights = rows.map(r => operation === 'weighted' ? r.weight : 1)
    const total = weights.reduce((sum, n) => sum + n, 0)
    list.querySelectorAll('output').forEach((node, i) => {
      const percent = 100 * weights[i] / total
      const label = percent < 0.1 ? '<0.1%' : percent.toFixed(rows.length > 2 ? 1 : 0) + '%'
      node.textContent = label
      const slider = $('fusionWeight' + i)
      slider.value = String(rows[i].weight)
      slider.setAttribute('aria-valuetext', label)
    })
    changed(sources.length < 2 ? null : {
      id: sources[0].id,
      cover: sources[0].cover,
      name: actions[operation][0] + ' · ' + sources.length + ' 张歌单',
      count: sources.reduce((sum, s) => sum + s.count, 0),
      fusion: { sources, operation, weights, recommended: isRecommendation(operation) },
    })
  }
  function render() {
    controls.hidden = false
    choices.innerHTML = Object.entries(actions).map(([key, [label]]) =>
      '<button type="button" data-action="' + key + '" aria-pressed="' + (key === operation) + '">' +
      label + '</button>').join('')
    $('fusionHint').textContent = actions[operation][1]
    $('fusionCount').textContent = rows.length ? '已选 ' + rows.length + ' 张' : '请在下方选择至少两张歌单'
    $('fusionClear').hidden = !rows.length
    list.innerHTML = rows.map(({ item }, i) => {
      const name = escape(item.name)
      const sliderId = 'fusionWeight' + i
      return '<li><div class="fusion-row"><b>' + (i + 1) + '</b>' +
        '<strong title="' + name + '">' + name + '</strong>' +
        (i && operation === 'difference' ? '<button type="button" data-first="' + i + '">设为第一张</button>' : '') +
        '<button type="button" data-remove="' + i + '" aria-label="移除' + name + '">' + icon('x') + '</button></div>' +
        (operation === 'weighted' && rows.length > 1 ?
        '<label><input type="range" min="' + (rows.length > 2 ? '0.1' : '1') + '" max="99" step="' + (rows.length > 2 ? '0.1' : '1') +
          '" id="' + sliderId + '" data-weight="' + i +
          '" aria-label="' + name + '的推荐权重"><output for="' + sliderId + '"></output></label>' : '') + '</li>'
    }).join('')
    update()
  }
  choices.onclick = event => {
    const button = event.target.closest('[data-action]')
    if (!button || button.dataset.action === operation) return
    operation = button.dataset.action
    render()
    choices.querySelector('[aria-pressed="true"]').focus()
  }
  $('fusionClear').onclick = () => { rows = []; render() }
  list.onclick = event => {
    const button = event.target.closest('button')
    if (!button) return
    if (button.hasAttribute('data-remove')) return toggle(rows[Number(button.dataset.remove)].item)
    const [row] = rows.splice(Number(button.dataset.first), 1)
    rows.unshift(row)
    render()
  }
  list.oninput = event => {
    const i = Number(event.target.dataset.weight)
    // Move the rest proportionally, so the thumb always represents the
    // percentage next to it, including after adding or removing a source.
    const weight = Number(event.target.value)
    const others = rows.reduce((sum, row, idx) => idx === i ? sum : sum + row.weight, 0)
    rows.forEach((row, idx) => {
      row.weight = idx === i ? weight : row.weight / others * (100 - weight)
    })
    update()
  }
  return {
    has, toggle, render, reset,
    restore(sources, action, weights) {
      operation = action
      rows = sources.map((item,i) => ({ item, weight: action === 'mix' ? 100 / sources.length : weights[i] }))
      render()
    },
    get size() { return rows.length },
    get recommends() { return isRecommendation(operation) },
  }
}

// Called only after an explicit preview or recommendation request.
export async function loadFusion({ source, api, signal, onProgress }) {
  const { sources, operation, weights, recommended } = source.fusion
  const { lists, unavailableCount } = await readFusion({ sources, api, signal, onProgress })
  if (recommended) return fusionInputs(lists, operation, weights)
  const songs = combineFusion(lists, operation)
  const albums = new Set(songs.map(s => Number(s.albumId)).filter(id => id > 0))
  return {
    songs, originalCount: songs.length, addedCount: 0,
    albums: [...albums], unavailableCount, fusion: true,
  }
}
