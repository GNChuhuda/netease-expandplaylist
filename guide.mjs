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

// Use a separate native dialog so closing the image returns to the same
// chapter, scroll position and control without leaving the playlist page.
const zoom = document.getElementById('guideZoom')
const canvas = document.getElementById('guideCanvas')
const scale = document.getElementById('guideScale')

function setLarge(large, x = 0, y = 0) {
  canvas.classList.toggle('is-large', large)
  scale.textContent = large ? '适应窗口' : '放大'
  canvas.scrollLeft = canvas.scrollWidth * x - canvas.clientWidth / 2
  canvas.scrollTop = canvas.scrollHeight * y - canvas.clientHeight / 2
}

function showImage(button) {
  const image = button.querySelector('img').cloneNode()
  image.loading = 'eager'
  canvas.replaceChildren(image)
  const chapter = button.closest('.guide-chapter').querySelector('h3')
  document.getElementById('guideZoomTitle').textContent = chapter.textContent + ' · 示例'
  zoom.showModal()
  setLarge(false)
}

// A cached copy of the previous page may not include the image dialog yet.
if (zoom) {
  scale.onclick = () => setLarge(!canvas.classList.contains('is-large'))
  canvas.onclick = event => {
    if (event.target !== canvas.firstElementChild) return
    const { left, top, width, height } = event.target.getBoundingClientRect()
    setLarge(!canvas.classList.contains('is-large'), (event.clientX - left) / width, (event.clientY - top) / height)
  }
  document.getElementById('guideZoomClose').onclick = () => zoom.close()
  zoom.onclose = () => { if (!zoom.open) canvas.replaceChildren() }
  zoom.onclick = event => {
    if (event.target === zoom) zoom.close()
  }
  zoom.onkeydown = event => {
    if (event.key === 'Escape') {
      event.preventDefault()
      zoom.close()
    }
  }
}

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
  const image = event.target.closest('.guide-figure button')
  if (image) return showImage(image)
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
