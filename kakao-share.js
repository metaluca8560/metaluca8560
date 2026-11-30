// 카카오톡 공유 버튼 — 웹 버전 미니앱 공통 스크립트.
//
// 페이지의 기존 공유 버튼(onclick="shareResult()") 옆에 노란 "카톡 공유" 버튼을 붙이고,
// 페이지가 이미 가진 buildShareText()로 만든 문구 + og:image 썸네일로 카카오 피드 카드를 보내요.
//
// 설정: developers.kakao.com > 앱(AI 트렌드 다락방) > 플랫폼 키 > Default JS Key 값을 아래에 넣고,
//       같은 키의 JavaScript SDK 도메인에 배포 주소를 등록하세요.
//       (https://metaluca8560.vercel.app, https://luca-darakbang.netlify.app)
// 키가 비어 있으면 모바일 공유 시트(카카오톡 선택 가능) → 클립보드 복사로 대체돼요.
//
// 앱인토스(토스 미니앱) 안에서는 버튼을 만들지 않아요. 미니앱은 토스 공유(AppsInToss.share)만 써요.
//
// 측정: 공유 버튼을 누르면 구글 애널리틱스(GA4)에 'share' 이벤트를 보내요.
//   method = kakao(카톡 버튼) / native(페이지의 원래 공유 버튼), item_id = 페이지 경로
//   GA 보고서 > 이벤트 > share 에서 어느 앱이 얼마나 공유되는지 볼 수 있어요.
//   페이지에 GA가 없으면 여기서 불러오고(메인 사이트와 같은 측정 ID), 그때 페이지 방문도 함께 집계돼요.
(function () {
  var KAKAO_JS_KEY = '2dd2f3d13dfab9a931d6d091c93c0c42'
  var SDK_URL = 'https://t1.kakaocdn.net/kakao_js_sdk/2.7.5/kakao.min.js'
  var GA_ID = 'G-EKGYEJEZ1D'

  function ensureGa() {
    if (window.gtag || !GA_ID) return
    var s = document.createElement('script'); s.async = true
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + GA_ID
    document.head.appendChild(s)
    window.dataLayer = window.dataLayer || []
    window.gtag = function () { window.dataLayer.push(arguments) }
    window.gtag('js', new Date()); window.gtag('config', GA_ID)
  }

  function track(method) {
    try {
      if (window.gtag) window.gtag('event', 'share', { method: method, content_type: 'page', item_id: location.pathname })
    } catch (_) {}
  }

  function meta(prop) {
    var el = document.querySelector('meta[property="' + prop + '"]')
    return el ? el.getAttribute('content') : ''
  }

  function loadSdk() {
    return new Promise(function (resolve, reject) {
      if (window.Kakao) return resolve()
      var s = document.createElement('script')
      s.src = SDK_URL
      s.onload = resolve
      s.onerror = function () { reject(new Error('카카오 SDK 로드 실패')) }
      document.head.appendChild(s)
    })
  }

  // 공유 문구: 버튼의 data-kakao-share="함수이름" → 페이지의 buildShareText() → og:title/og:description 순
  function shareText(anchor) {
    var fn = anchor && anchor.getAttribute('data-kakao-share')
    if (fn && typeof window[fn] === 'function') return window[fn]()
    if (typeof window.buildShareText === 'function') return window.buildShareText()
    return (meta('og:title') || document.title) + '\n' + meta('og:description')
  }

  function shareContent(anchor) {
    var text = shareText(anchor)
    var lines = String(text).split('\n')
    var url = location.href.split('#')[0]
    return {
      title: lines[0] || document.title,
      description: lines.slice(1).join(' ').trim() || meta('og:description'),
      text: text,
      url: url,
      buttonTitle: (anchor && anchor.getAttribute('data-share-button')) || '나도 해보기',
      imageUrl: meta('og:image'),
      // 크기를 알려 줘야 카톡이 썸네일을 잘라내지 않고 원래 비율(1200x630)로 보여 줘요
      imageWidth: parseInt(meta('og:image:width'), 10) || undefined,
      imageHeight: parseInt(meta('og:image:height'), 10) || undefined,
    }
  }

  // 버튼에 data-share-canvas="캔버스 id"가 있으면 그 캔버스 그림(예: 숏폼 성적표)을
  // 카카오 서버에 올려 카드 썸네일로 써요. 실패하면 og:image로 보내요.
  function canvasFile(id) {
    return new Promise(function (resolve, reject) {
      var cv = document.getElementById(id)
      if (!cv || !cv.toBlob) return reject(new Error('캔버스 없음'))
      try {
        cv.toBlob(function (b) {
          if (!b) return reject(new Error('이미지 변환 실패'))
          resolve(new File([b], 'share-card.png', { type: 'image/png' }))
        }, 'image/png')
      } catch (e) { reject(e) }
    })
  }

  async function shareImage(anchor, c) {
    var id = anchor && anchor.getAttribute('data-share-canvas')
    if (id) {
      try {
        var f = await canvasFile(id)
        var res = await window.Kakao.Share.uploadImage({ file: [f] })
        var o = res && res.infos && res.infos.original
        if (o && o.url) return { url: o.url, width: o.width, height: o.height }
      } catch (e) { console.log('카드 이미지 업로드 실패, og:image 사용:', e && e.message) }
    }
    return { url: c.imageUrl, width: c.imageWidth, height: c.imageHeight }
  }

  async function shareKakao(anchor) {
    var c = shareContent(anchor)
    if (KAKAO_JS_KEY) {
      try {
        await loadSdk()
        if (!window.Kakao.isInitialized()) window.Kakao.init(KAKAO_JS_KEY)
        var link = { webUrl: c.url, mobileWebUrl: c.url }
        var img = await shareImage(anchor, c)
        window.Kakao.Share.sendDefault({
          objectType: 'feed',
          content: { title: c.title, description: c.description, imageUrl: img.url, imageWidth: img.width, imageHeight: img.height, link: link },
          buttons: [{ title: c.buttonTitle, link: link }],
        })
        return
      } catch (e) { console.log('카카오 공유 실패, 대체 공유 사용:', e.message) }
    }
    if (navigator.share) {
      try { await navigator.share({ title: c.title, text: c.text, url: c.url }); return }
      catch (e) { if (e.name === 'AbortError') return }
    }
    try {
      await navigator.clipboard.writeText(c.text + '\n' + c.url)
      alert('공유 문구가 복사됐어요!\n카카오톡 대화방에 붙여넣어 주세요 💬')
    } catch (_) { alert('복사에 실패했어요. 주소창의 링크를 직접 공유해 주세요.') }
  }

  // 원래 공유 버튼이 없는 페이지용 "공유 바": <div class="share-bar" data-share-bar></div> 자리에
  // [공유하기] [💬 카톡 공유] 두 버튼을 만들어요. 문구는 og:title/og:description,
  // 카톡 카드 버튼 이름은 data-share-button(기본 "나도 해보기")으로 바꿀 수 있어요.
  function nativeShare(anchor) {
    var c = shareContent(anchor)
    if (navigator.share) { navigator.share({ title: c.title, text: c.text, url: c.url }).catch(function () {}); return }
    if (navigator.clipboard) {
      navigator.clipboard.writeText(c.text + '\n' + c.url)
        .then(function () { alert('공유 문구와 링크가 복사됐어요!') })
        .catch(function () {})
    }
  }

  function mountBars() {
    var bars = document.querySelectorAll('[data-share-bar]')
    if (!bars.length) return
    if (!document.getElementById('share-bar-style')) {
      var st = document.createElement('style')
      st.id = 'share-bar-style'
      st.textContent = '.share-bar{display:flex;gap:10px;max-width:560px;margin:28px auto;padding:0 16px;box-sizing:border-box}' +
        '.share-bar button{flex:1;padding:14px 0;border-radius:14px;font-size:15px;font-weight:700;font-family:inherit;' +
        'cursor:pointer;border:1px solid rgba(128,128,128,.35);background:transparent;color:inherit}'
      document.head.appendChild(st)
    }
    bars.forEach(function (bar) {
      if (bar.childElementCount) return
      var nat = document.createElement('button')
      nat.type = 'button'
      nat.textContent = '📤 공유하기'
      nat.addEventListener('click', function () { track('native'); nativeShare(bar) })
      var kk = document.createElement('button')
      kk.type = 'button'
      kk.className = 'kakao-share-btn'
      kk.textContent = '💬 카톡 공유'
      kk.style.cssText = 'background:#FEE500;color:#191919;border-color:#FEE500;font-weight:700'
      kk.addEventListener('click', function () { track('kakao'); shareKakao(bar) })
      bar.appendChild(nat); bar.appendChild(kk)
    })
  }

  function mount() {
    if (window.AppsInToss) return
    ensureGa()
    mountBars()
    // 공유하기 버튼이 여러 곳(예: 룰렛 결과, AI 결과)에 있으면 각각 옆에 붙여요.
    // onclick="shareResult()" 버튼, 또는 data-kakao-share 속성을 단 버튼이 기준이에요.
    document.querySelectorAll('button[onclick="shareResult()"], button[data-kakao-share]').forEach(function (anchor) {
      var next = anchor.nextElementSibling
      if (next && next.classList.contains('kakao-share-btn')) return
      var btn = document.createElement('button')
      btn.type = 'button'
      btn.className = anchor.className + ' kakao-share-btn'
      btn.textContent = '💬 카톡 공유'
      btn.style.cssText = 'background:#FEE500;color:#191919;border-color:#FEE500;font-weight:700'
      // 버튼 줄 모양에 맞춰요: 격자(grid)면 한 줄을 통째로 쓰고, 세로로 쌓이는 곳이면 위 간격을 줘요
      var layout = getComputedStyle(anchor.parentElement).display
      if (layout.indexOf('grid') !== -1) btn.style.gridColumn = '1 / -1'
      else if (layout.indexOf('flex') === -1) btn.style.marginTop = '10px'
      btn.addEventListener('click', function () { track('kakao'); shareKakao(anchor) })
      anchor.addEventListener('click', function () { track('native') })
      anchor.insertAdjacentElement('afterend', btn)
    })
  }

  window.shareKakao = shareKakao
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount)
  else mount()
})()
