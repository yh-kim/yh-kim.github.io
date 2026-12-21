// ==UserScript==
// @name         인스타그램 · 스레드 미디어 다운로드
// @namespace    https://blog.pickth.com/
// @version      1.0.0
// @description  히든메모에서 인스타그램·스레드 게시물의 이미지와 동영상 원본을 찾아 저장합니다.
// @match        https://blog.pickth.com/p/hidden-memo/social-media/*
// @match        https://www.instagram.com/*
// @match        https://instagram.com/*
// @match        https://www.threads.com/*
// @match        https://threads.com/*
// @match        https://www.threads.net/*
// @match        https://threads.net/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @grant        GM_openInTab
// @grant        GM_download
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      cdninstagram.com
// @connect      fbcdn.net
// @downloadURL  https://blog.pickth.com/p/hidden-memo/tampermonkey/userscripts/social-media.user.js
// @updateURL    https://blog.pickth.com/p/hidden-memo/tampermonkey/userscripts/social-media.user.js
// @run-at       document-start
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  const JOB_PREFIX = 'pimi.social-media.job.';
  const JOB_TIMEOUT = 60_000;
  const MARKER = 'pimi-media';
  const SITE = 'blog.pickth.com';

  function parsePostUrl(input) {
    const match = String(input).trim().match(/https?:\/\/[^\s<>"']+/i);
    if (!match) return null;
    let url;
    try { url = new URL(match[0]); } catch { return null; }
    if (url.username || url.password || url.port) return null;
    const host = url.hostname.replace(/^www\./, '');
    let platform, post;
    if (host === 'instagram.com') {
      platform = 'instagram';
      post = url.pathname.match(/^\/(?:p|reels?|tv)\/([\w-]{1,32})\/?$/);
      if (!post && !/^\/share(?:\/(?:p|reels?))?\/[\w-]+\/?$/.test(url.pathname)) return null;
      url.hostname = 'www.instagram.com';
    } else if (host === 'threads.com' || host === 'threads.net') {
      platform = 'threads';
      post = url.pathname.match(/^\/(?:@[\w.]+\/post|t)\/([\w-]{1,32})\/?$/);
      if (!post && !/^\/share\/[\w-]+\/?$/.test(url.pathname)) return null;
      url.hostname = 'www.threads.com';
    } else return null;
    url.protocol = 'https:';
    if (post) url.search = '';
    url.hash = '';
    return { platform, code: post?.[1] || null, url: url.href };
  }

  function mediaUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
      if (!/(^|\.)(cdninstagram\.com|fbcdn\.net)$/.test(url.hostname)) return null;
      return url.href;
    } catch { return null; }
  }

  function mediaKey(value) {
    return new URL(value).pathname;
  }

  function uniqueMedia(items) {
    const seen = new Set();
    return items.filter(item => {
      const key = item.type + ':' + mediaKey(item.url);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function bestVariant(variants) {
    if (!Array.isArray(variants)) return null;
    const ranked = variants.map(item => ({
      url: mediaUrl(item?.url || item?.src),
      area: Number(item?.width || item?.config_width || 0) * Number(item?.height || item?.config_height || 0)
    })).filter(item => item.url).sort((a, b) => b.area - a.area);
    return ranked[0]?.url || null;
  }

  function imageSource(node) {
    return bestVariant(node.image_versions2?.candidates) ||
      bestVariant(node.display_resources) || mediaUrl(node.display_url || node.image_url);
  }

  function attachment(node) {
    if (!node || typeof node !== 'object') return null;
    const video = bestVariant(node.video_versions) || bestVariant(node.video_resources) ||
      mediaUrl(node.video_url || node.playback_url);
    const image = imageSource(node);
    const isVideo = video || Number(node.media_type) === 2 || node.is_video === true ||
      /Video$/i.test(node.__typename || '');
    if (isVideo) {
      return video ? { type: 'video', url: video, preview: image || mediaUrl(node.thumbnail_url) } : null;
    }
    return image ? { type: 'image', url: image, preview: image } : null;
  }

  function postAttachments(node) {
    const edges = node.edge_sidecar_to_children?.edges;
    const carousel = Array.isArray(node.carousel_media) && node.carousel_media.length ? node.carousel_media :
      Array.isArray(edges) ? edges.map(edge => edge?.node) : [];
    const isCarousel = Number(node.media_type) === 8 || /Sidecar$/.test(node.__typename || '');
    const expected = Math.max(Number(node.carousel_media_count) || 0, carousel?.length || 0, isCarousel ? 2 : 1);
    const slots = carousel?.length ? carousel : isCarousel ? [] : [node];
    const items = slots.map(attachment).filter(Boolean);
    return { items: uniqueMedia(items), complete: items.length >= expected, expected };
  }

  function shortcodeId(code) {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let id = 0n;
    for (const char of code) id = id * 64n + BigInt(alphabet.indexOf(char));
    return id.toString();
  }

  function matchesPost(node, code, id) {
    if (!code || !node || typeof node !== 'object') return false;
    if ([node.code, node.shortcode, node.short_code].includes(code)) return true;
    if ([node.pk, node.id].some(value => (typeof value === 'string' || Number.isSafeInteger(value)) &&
        String(value).split('_')[0] === id)) return true;
    if (!node.canonical_url && !node.permalink) return false;
    const candidate = parsePostUrl(node.canonical_url || node.permalink || '');
    return candidate?.code === code;
  }

  function findPostMedia(payload, code) {
    let best = null;
    let expected = 0;
    if (!code) return null;
    const id = shortcodeId(code);
    const stack = [payload];
    const visited = new WeakSet();
    while (stack.length) {
      const value = stack.pop();
      if (!value || typeof value !== 'object' || visited.has(value)) continue;
      visited.add(value);
      if (matchesPost(value, code, id)) {
        const found = postAttachments(value);
        expected = Math.max(expected, found.expected);
        if (found.items.length && (!best || found.items.length > best.items.length ||
            (found.items.length === best.items.length && found.complete && !best.complete))) best = found;
      }
      for (const child of Object.values(value)) {
        if (child && typeof child === 'object') stack.push(child);
        else if (typeof child === 'string' && /^[\[{]/.test(child) && /"(?:(?:short)?code|carousel_media)"/.test(child)) {
          try { stack.push(JSON.parse(child)); } catch { /* 일반 문자열 */ }
        }
      }
    }
    if (!best) return expected > 1 ? { items: [], complete: false, expected } : null;
    return { ...best, expected, complete: best.complete && best.items.length >= expected };
  }

  function parsePayload(text) {
    const cleaned = String(text).trim().replace(/^for\s*\(\s*;\s*;\s*\)\s*;\s*/, '');
    try { return JSON.parse(cleaned); } catch { return null; }
  }

  function scanPagePayloads(seen, accept) {
    for (const script of document.querySelectorAll('script[type="application/json"], script:not([src])')) {
      if (seen.has(script) || !script.textContent.trim()) continue;
      seen.add(script);
      const text = script.textContent.trim();
      if (script.type === 'application/json' || /^[\[{]/.test(text)) {
        const data = parsePayload(text);
        if (data) accept(data);
      } else {
        const assignment = text.match(/^window\._sharedData\s*=\s*([\s\S]+?);?$/);
        const additional = text.match(/^window\.__additionalDataLoaded\([^,]+,\s*([\s\S]+)\);?$/);
        const data = parsePayload(assignment?.[1] || additional?.[1] || '');
        if (data) accept(data);
      }
    }
  }

  function observePostPayloads(accept) {
    // 읽고 있는 게시물 탭에서 사이트가 이미 요청한 공개·열람 가능한 데이터만 확인합니다.
    const page = typeof unsafeWindow === 'undefined' ? window : unsafeWindow;
    const originalFetch = page.fetch;
    const xhrPrototype = page.XMLHttpRequest?.prototype;
    const originalSend = xhrPrototype?.send;
    const relevant = value => {
      try {
        const url = new URL(value, location.href);
        return url.hostname === location.hostname &&
          /\/(?:api\/v1\/media\/|graphql(?:\/|$)|api\/graphql(?:\/|$))/.test(url.pathname);
      } catch { return false; }
    };
    const acceptText = text => {
      const payload = parsePayload(text);
      if (payload) accept(payload);
      else for (const line of text.split('\n')) {
        const part = parsePayload(line);
        if (part) accept(part);
      }
    };
    function wrappedFetch(...args) {
      const promise = originalFetch.apply(this, args);
      promise.then(response => {
        if (relevant(response.url)) response.clone().text().then(acceptText).catch(() => {});
      }).catch(() => {});
      return promise;
    }
    function wrappedSend(...args) {
      this.addEventListener('load', () => {
        if (!relevant(this.responseURL)) return;
        try {
          if (this.responseType === 'json') accept(this.response);
          else if (!this.responseType || this.responseType === 'text') acceptText(this.responseText);
        } catch { /* DOM 및 HTML 데이터도 확인합니다. */ }
      }, { once: true });
      return originalSend.apply(this, args);
    }
    try {
      if (originalFetch) page.fetch = wrappedFetch;
      if (originalSend) xhrPrototype.send = wrappedSend;
    } catch { /* 확장 프로그램의 실행 환경에 따라 DOM만 사용할 수 있습니다. */ }
    return () => {
      try {
        if (page.fetch === wrappedFetch) page.fetch = originalFetch;
        if (xhrPrototype?.send === wrappedSend) xhrPrototype.send = originalSend;
      } catch { /* 탭이 종료되는 중일 수 있습니다. */ }
    };
  }

  function postLinkCode(link) {
    try { return parsePostUrl(new URL(link.getAttribute('href'), location.href).href)?.code; } catch { return null; }
  }

  function targetContainer(target) {
    const links = [...document.querySelectorAll('a[href]')].filter(link => postLinkCode(link) === target.code);
    if (target.platform === 'instagram') {
      for (const link of links) {
        const article = link.closest('article');
        if (article) return article;
      }
      const articles = [...document.querySelectorAll('main article, article')];
      return articles.length === 1 ? articles[0] : null;
    }
    for (const link of links) {
      const container = link.closest('article, [data-pressable-container="true"]');
      if (container && domAttachments(container).items.length) return container;
      for (let parent = link.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const otherPosts = [...parent.querySelectorAll('a[href]')].some(anchor => {
          const code = postLinkCode(anchor);
          return code && code !== target.code;
        });
        if (otherPosts) break;
        if (parent.getBoundingClientRect().width >= 200 && domAttachments(parent).items.length) {
          return parent;
        }
      }
    }
    return null;
  }

  function domAttachments(container) {
    const items = [];
    let unresolved = false;
    const posters = new Set();
    for (const element of container.querySelectorAll('video, img')) {
      const rect = element.getBoundingClientRect();
      if (rect.width < 100 || rect.height < 80) continue;
      if (element.localName === 'video') {
        const url = [element.currentSrc, element.getAttribute('src'),
          ...[...element.querySelectorAll('source')].map(source => source.src)].map(mediaUrl).find(Boolean);
        const preview = mediaUrl(element.poster);
        if (preview) posters.add(mediaKey(preview));
        if (url) items.push({ type: 'video', url, preview });
        else unresolved = true;
      } else {
        const variants = (element.getAttribute('srcset') || '').split(',').map(entry => {
          const [url, size] = entry.trim().split(/\s+/);
          return { url, width: parseFloat(size) || 0, height: 1 };
        });
        const url = bestVariant(variants) || mediaUrl(element.src) || mediaUrl(element.currentSrc);
        if (url) items.push({ type: 'image', url, preview: url });
      }
    }
    return { items: uniqueMedia(items.filter(item => item.type === 'video' || !posters.has(mediaKey(item.url)))), unresolved };
  }

  function nextSlide(container) {
    return [...container.querySelectorAll('button, [role="button"]')].find(button => {
      const label = button.getAttribute('aria-label') || button.querySelector('[aria-label]')?.getAttribute('aria-label') || '';
      return /^(next|다음)(?: (?:photo|image|slide|사진|이미지|슬라이드))?$/i.test(label) &&
        button.getClientRects().length && !button.disabled && button.getAttribute('aria-disabled') !== 'true';
    });
  }

  function inspectSource(jobId, job) {
    const key = JOB_PREFIX + jobId;
    let target = parsePostUrl(location.href);
    if (!target || target.platform !== job.target.platform || (job.target.code && job.target.code !== target.code)) return;

    let best = null;
    let expectedAttachments = 0;
    let lastPayloadAt = 0;
    const started = Date.now();
    let slideAt = 0;
    let lastSlide = '';
    let clickedSlide = '';
    let collected = [];
    const seenScripts = new WeakSet();
    const accept = payload => {
      target = parsePostUrl(location.href);
      if (!target?.code || target.platform !== job.target.platform ||
          (job.target.code && job.target.code !== target.code)) return;
      const found = findPostMedia(payload, target.code);
      if (!found) return;
      expectedAttachments = Math.max(expectedAttachments, found.expected);
      if (found.items.length && (!best || found.items.length > best.items.length ||
          (found.items.length === best.items.length && found.complete && !best.complete))) {
        best = found;
        lastPayloadAt = Date.now();
      }
    };
    const stopObserving = observePostPayloads(accept);
    let timer;
    const finish = (items, partial = false) => {
      clearInterval(timer);
      stopObserving();
      if (GM_getValue(key)?.state !== 'pending') return;
      GM_setValue(key, { ...job, state: items.length ? 'done' : 'error', target, items, partial });
      if (items.length) window.close();
    };
    const tick = () => {
      if (GM_getValue(key)?.state !== 'pending') {
        clearInterval(timer);
        stopObserving();
        return;
      }
      target = parsePostUrl(location.href);
      if (!target?.code || target.platform !== job.target.platform ||
          (job.target.code && job.target.code !== target.code)) return;
      scanPagePayloads(seenScripts, accept);
      const now = Date.now();
      if (best?.complete && best.items.length >= expectedAttachments && now - lastPayloadAt > 1500) {
        finish(best.items);
        return;
      }
      if (now - started > 2500) {
        const container = targetContainer(target);
        if (container) {
          const found = domAttachments(container);
          const next = nextSlide(container);
          const signature = found.items.map(item => mediaKey(item.url)).join('|');
          if (found.items.length) {
            collected = uniqueMedia([...collected, ...found.items]);
            if (signature !== lastSlide) {
              lastSlide = signature;
              slideAt = now;
            }
            if (next && !found.unresolved && clickedSlide !== signature) {
              clickedSlide = signature;
              next.click();
            } else if (!next && !found.unresolved && (!best || collected.length >= expectedAttachments) &&
                now - slideAt > (clickedSlide === signature ? 3000 : 1500) && now - started > 4000) {
              finish(collected, clickedSlide === signature || collected.length < expectedAttachments);
              return;
            }
          }
        }
      }
      if (now - job.created > JOB_TIMEOUT - 4000) {
        const items = best && best.items.length >= collected.length ? best.items : collected;
        finish(items, Boolean(items.length));
      }
    };
    timer = setInterval(tick, 400);
    tick();
  }

  function fileName(target, item, index) {
    const allowed = item.type === 'video' ? /\.(mp4|mov|webm)$/i : /\.(jpe?g|png|webp|gif|avif)$/i;
    const extension = new URL(item.url).pathname.match(allowed)?.[1]?.toLowerCase() ||
      (item.type === 'video' ? 'mp4' : 'jpg');
    return `${target.platform}-${target.code}-${String(index + 1).padStart(2, '0')}.${extension}`;
  }

  function downloadWithExtension(url, name) {
    return new Promise((resolve, reject) => {
      if (typeof GM_download !== 'function') { reject(new Error('download unavailable')); return; }
      try {
        GM_download({ url, name, saveAs: false, onload: resolve, onerror: reject, ontimeout: reject });
      } catch (error) { reject(error); }
    });
  }

  function downloadBlob(url, name) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET', url, responseType: 'blob', anonymous: true, timeout: 120_000,
        onload(response) {
          if (response.status < 200 || response.status >= 300 || !response.response?.size ||
              /^(text\/|application\/(?:json|xml))/i.test(response.response.type || '')) {
            reject(new Error('media unavailable'));
            return;
          }
          const blobUrl = URL.createObjectURL(response.response);
          const anchor = document.createElement('a');
          anchor.href = blobUrl;
          anchor.download = name;
          document.body.append(anchor);
          anchor.click();
          anchor.remove();
          setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
          resolve();
        },
        onerror: reject, onabort: reject, ontimeout: reject
      });
    });
  }

  async function downloadItem(target, item, index) {
    const url = mediaUrl(item.url);
    if (!url) throw new Error('invalid media URL');
    const name = fileName(target, item, index);
    try { await downloadWithExtension(url, name); }
    catch { await downloadBlob(url, name); }
  }

  function mountDownloader() {
    const form = document.getElementById('media-form');
    if (!form) return;
    const input = document.getElementById('post-url');
    const find = document.getElementById('find-media');
    const paste = document.getElementById('paste-link');
    const cancel = document.getElementById('cancel-search');
    const status = document.getElementById('media-status');
    const results = document.getElementById('media-results');
    const grid = document.getElementById('media-grid');
    const all = document.getElementById('download-all');
    const sourceLink = document.getElementById('source-link');
    let job = null;
    let downloading = false;
    let currentItems = [];
    let currentTarget = null;

    function showStatus(message, kind = '') {
      status.textContent = message;
      status.dataset.kind = kind;
    }

    function setBusy(value) {
      find.disabled = value || downloading;
      cancel.hidden = !value;
    }

    function clearJob(close) {
      if (!job) return;
      const previous = job;
      job = null;
      clearTimeout(previous.timer);
      GM_removeValueChangeListener(previous.listener);
      GM_deleteValue(previous.key);
      if (close) try { previous.tab?.close(); } catch { /* 탭이 이미 닫혔습니다. */ }
      setBusy(false);
    }

    async function saveItems(indices) {
      if (downloading) return;
      downloading = true;
      find.disabled = true;
      all.disabled = true;
      const buttons = [...grid.querySelectorAll('button')];
      buttons.forEach(button => { button.disabled = true; });
      let saved = 0;
      for (const index of indices) {
        showStatus(`다운로드 준비 중 · ${saved + 1}/${indices.length}`);
        try {
          await downloadItem(currentTarget, currentItems[index], index);
          saved++;
        } catch { /* 다른 첨부 파일은 계속 저장합니다. */ }
      }
      if (saved === indices.length) showStatus(`${saved}개 파일 다운로드 요청 완료`, 'success');
      else showStatus(`${saved}/${indices.length}개 다운로드 요청 완료. 실패한 파일은 다시 시도하세요.`, 'error');
      downloading = false;
      find.disabled = false;
      all.disabled = false;
      buttons.forEach(button => { button.disabled = false; });
    }

    function showResults(value) {
      currentTarget = value.target;
      currentItems = value.items.filter(item => ['image', 'video'].includes(item.type) && mediaUrl(item.url));
      if (!currentItems.length) { showStatus('다운로드할 첨부 미디어를 찾지 못했습니다.', 'error'); return; }
      grid.replaceChildren();
      document.getElementById('media-count').textContent = `${currentItems.length}개`;
      sourceLink.href = currentTarget.url;
      currentItems.forEach((item, index) => {
        const card = document.createElement('article');
        card.className = 'panel media-card';
        const preview = document.createElement('div');
        preview.className = 'media-preview';
        const label = document.createElement('span');
        label.className = 'media-type';
        label.textContent = item.type === 'video' ? '동영상' : '이미지';
        const imageUrl = mediaUrl(item.preview);
        const media = document.createElement(imageUrl || item.type === 'image' ? 'img' : 'video');
        if (media.localName === 'img') {
          media.src = imageUrl || item.url;
          media.alt = `${index + 1}번 첨부 미디어`;
          media.loading = 'lazy';
          media.referrerPolicy = 'no-referrer';
        } else {
          media.src = item.url;
          media.preload = 'metadata';
          media.controls = true;
          media.playsInline = true;
        }
        media.addEventListener('error', () => { media.replaceWith(document.createTextNode('미리보기 불가')); }, { once: true });
        preview.append(media, label);
        const details = document.createElement('div');
        details.className = 'media-details';
        const name = document.createElement('strong');
        name.textContent = `첨부 ${index + 1}`;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'action secondary';
        button.textContent = '다운로드';
        button.addEventListener('click', () => saveItems([index]));
        details.append(name, button);
        card.append(preview, details);
        grid.append(card);
      });
      results.hidden = false;
      showStatus(value.partial ? `${currentItems.length}개 확인 · 일부 첨부는 원본 사이트에서 확인하지 못했을 수 있습니다.` :
        `${currentItems.length}개 첨부 미디어를 찾았습니다.`, value.partial ? 'error' : 'success');
    }

    function receive(value) {
      if (!job || !value || value.state === 'pending') return;
      const target = parsePostUrl(value.target?.url || '');
      if (!target || !target.code || target.platform !== job.target.platform ||
          (job.target.code && job.target.code !== target.code)) return;
      clearJob(value.state === 'done');
      if (value.state === 'done') showResults({ ...value, target });
      else showStatus('첨부 미디어를 찾지 못했습니다. 원본 게시물이 열리는지 확인하고 다시 시도하세요.', 'error');
    }

    form.addEventListener('submit', event => {
      event.preventDefault();
      if (job || downloading) return;
      const target = parsePostUrl(input.value);
      if (!target) {
        showStatus('인스타그램 또는 스레드의 게시물·릴스 공유 링크를 입력하세요.', 'error');
        return;
      }
      const id = crypto.randomUUID();
      const key = JOB_PREFIX + id;
      const request = { target, created: Date.now(), state: 'pending' };
      GM_setValue(key, request);
      job = { key, target };
      job.listener = GM_addValueChangeListener(key, (_key, _old, value) => receive(value));
      job.timer = setTimeout(() => {
        receive(GM_getValue(key));
        if (!job || job.key !== key) return;
        clearJob(false);
        showStatus('원본 확인 시간이 초과됐습니다. 열린 게시물이나 로그인 상태를 확인한 후 다시 시도하세요.', 'error');
      }, JOB_TIMEOUT);
      results.hidden = true;
      grid.replaceChildren();
      setBusy(true);
      showStatus('원본 게시물에서 이미지와 동영상을 확인하고 있습니다.');
      const url = new URL(target.url);
      url.hash = `${MARKER}=${id}`;
      try { job.tab = GM_openInTab(url.href, { active: true, insert: true, setParent: true }); }
      catch {
        clearJob(false);
        showStatus('원본 게시물 탭을 열지 못했습니다. 브라우저 확장 프로그램 설정을 확인하세요.', 'error');
      }
    });
    paste.addEventListener('click', async () => {
      try { input.value = await navigator.clipboard.readText(); input.focus(); }
      catch { input.focus(); showStatus('링크 입력란에 직접 붙여넣어 주세요.'); }
    });
    cancel.addEventListener('click', () => { clearJob(true); showStatus('검색을 취소했습니다.'); });
    all.addEventListener('click', () => saveItems(currentItems.map((_item, index) => index)));
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && job) receive(GM_getValue(job.key));
    });
    window.addEventListener('pagehide', () => clearJob(true));
    document.getElementById('helper-setup').hidden = true;
    find.disabled = false;
    paste.disabled = false;
    showStatus('게시물 링크를 입력하고 미디어 찾기를 눌러 주세요.');
  }

  if (location.hostname === SITE) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountDownloader, { once: true });
    else mountDownloader();
  } else {
    const id = new URLSearchParams(location.hash.slice(1)).get(MARKER);
    if (!id || !/^[a-f0-9-]{36}$/i.test(id)) return;
    const job = GM_getValue(JOB_PREFIX + id);
    if (job?.state === 'pending' && Date.now() - job.created < JOB_TIMEOUT) inspectSource(id, job);
  }
}());
