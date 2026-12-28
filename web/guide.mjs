// This reader owns its dialog and never changes the playlist, URL or account.
const guide = document.getElementById('userGuide')
const find = id => guide.querySelector('#' + id)
const contents = find('guidePage')
const topics = [...guide.querySelectorAll('.guide-chapter')]
const links = [...find('guideMenu').children]
const select = find('guideSelect')
const previous = find('guidePrev')
const next = find('guideNext')
let current

function showTopic(index) {
  if (!topics[index]) return
  current = index
  topics.forEach((topic, i) => {
    topic.hidden = i !== index
    if (i === index) links[i].setAttribute('aria-current', 'page')
    else links[i].removeAttribute('aria-current')
  })
  select.value = String(index)
  previous.disabled = index === 0
  next.textContent = index === topics.length - 1 ? '完成' : '下一节'
  find('guideCount').textContent = (index + 1) + ' / ' + topics.length
  contents.setAttribute('aria-labelledby', 'topic-' + index)
  contents.scrollTop = 0
}

guide.addEventListener('click', event => {
  const link = event.target.closest('[data-topic]')
  if (link) {
    showTopic(Number(link.dataset.topic))
    if (contents.contains(link)) contents.focus({ preventScroll: true })
  } else if (event.target === guide) {
    const rect = guide.getBoundingClientRect()
    if (event.clientX < rect.left || event.clientY < rect.top ||
        event.clientX > rect.right || event.clientY > rect.bottom) guide.close()
  }
})
select.onchange = () => showTopic(Number(select.value))
find('guideClose').onclick = () => guide.close()
previous.onclick = () => showTopic(current - 1)
next.onclick = () => {
  if (current === topics.length - 1) guide.close()
  else showTopic(current + 1)
}
showTopic(Number(guide.dataset.start))
