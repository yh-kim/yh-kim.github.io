// ==UserScript==
// @name         인스타그램 · 스레드 미디어 다운로드
// @namespace    https://blog.pickth.com/
// @version      1.2.2
// @description  히든메모에서 인스타그램·스레드 게시물의 이미지와 동영상 원본을 기기의 공유 메뉴로 전달합니다.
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
  const SOURCE_JOB_KEY = 'pimi.social-media.active-job';
  const SITE = 'blog.pickth.com';
  const HELPER_VERSION = '1.2.2';

  function parsePostUrl(input) {
    const match = String(input).trim().match(/https?:\/\/[^\s<>"']+/i);
    if (!match) return null;
    let url;
    try { url = new URL(match[0]); } catch { return null; }
    if (url.username || url.password || url.port) return null;
    const host = url.hostname.replace(/^www\./, '');
    let platform, post, story;
    if (host === 'instagram.com') {
      platform = 'instagram';
      post = url.pathname.match(/^\/(?:[\w.]+\/)?(?:p|reels?|tv)\/([\w-]{1,128})\/?$/);
      story = url.pathname.match(/^\/stories\/(?!highlights\/)[\w.]+\/(\d{1,25})\/?$/);
      if (!post && !story && !/^\/share(?:\/(?:p|reels?))?\/[\w-]+\/?$/.test(url.pathname)) return null;
      url.hostname = 'www.instagram.com';
    } else if (host === 'threads.com' || host === 'threads.net') {
      platform = 'threads';
      post = url.pathname.match(/^\/(?:@[\w.]+\/post|t)\/([\w-]{1,32})\/?$/);
      if (!post && !/^\/share\/[\w-]+\/?$/.test(url.pathname)) return null;
      url.hostname = 'www.threads.com';
    } else return null;
    url.protocol = 'https:';
    if (post && platform === 'threads') url.search = '';
    if (post && platform === 'instagram') url.searchParams.delete('img_index');
    url.hash = '';
    return { platform, code: story?.[1] || post?.[1] || null, kind: story ? 'story' : post ? 'post' : 'share', url: url.href };
  }

  function mediaIdentifier(target) {
    const code = target?.code;
    if (!code || target.platform !== 'instagram' || (target.kind || 'post') !== 'post') return code;
    // 비공개 게시물의 공유 코드에는 28자 접미사가 붙을 수 있습니다.
    // 원본 URL은 그대로 두고 이미 열람한 게시물의 데이터와 비교할 때만 미디어 코드를 사용합니다.
    return code.match(/^([\w-]{1,11})[\w-]{28}$/)?.[1] || code;
  }

  function matchesTarget(current, requested) {
    return current?.platform === requested.platform && (!requested.code ||
      (mediaIdentifier(current) === mediaIdentifier(requested) && (current.kind || 'post') === (requested.kind || 'post')));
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

  function matchesPost(node, target, identifier, id) {
    if (!target.code || !node || typeof node !== 'object') return false;
    if ([node.code, node.shortcode, node.short_code].some(code => typeof code === 'string' &&
        mediaIdentifier({ ...target, code }) === identifier)) return true;
    if ([node.pk, node.id, node.media_id, node.story_media_id].some(value => (typeof value === 'string' || Number.isSafeInteger(value)) &&
        String(value).split('_')[0] === id)) return true;
    if (!node.canonical_url && !node.permalink) return false;
    const candidate = parsePostUrl(node.canonical_url || node.permalink || '');
    return matchesTarget(candidate, target);
  }

  function findPostMedia(payload, code, kind = 'post', platform = 'instagram') {
    let best = null;
    let expected = 0;
    if (!code) return null;
    const target = { platform, kind, code };
    const identifier = mediaIdentifier(target);
    const id = kind === 'story' ? identifier : shortcodeId(identifier);
    const stack = [payload];
    const visited = new WeakSet();
    while (stack.length) {
      const value = stack.pop();
      if (!value || typeof value !== 'object' || visited.has(value)) continue;
      visited.add(value);
      if (matchesPost(value, target, identifier, id)) {
        const found = postAttachments(value);
        expected = Math.max(expected, found.expected);
        if (found.items.length && (!best || found.items.length > best.items.length ||
            (found.items.length === best.items.length && found.complete && !best.complete))) best = found;
      }
      for (const child of Object.values(value)) {
        if (child && typeof child === 'object') stack.push(child);
        else if (typeof child === 'string' && /^[\[{]/.test(child) && /"(?:(?:short)?code|carousel_media|pk|media_id|image_versions2|video_versions)"/.test(child)) {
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
        const instagram = /^(?:www\.)?instagram\.com$/.test(location.hostname);
        const allowedHost = url.hostname === location.hostname ||
          (instagram && /^(?:www\.|i\.)?instagram\.com$/.test(url.hostname));
        return allowedHost &&
          /\/(?:api\/v1\/(?:media\/|feed\/reels_media(?:\/|$)|reels\/)|graphql(?:\/|$)|api\/graphql(?:\/|$))/.test(url.pathname);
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
    try { return mediaIdentifier(parsePostUrl(new URL(link.getAttribute('href'), location.href).href)); } catch { return null; }
  }

  function targetContainer(target) {
    const identifier = mediaIdentifier(target);
    const links = [...document.querySelectorAll('a[href]')].filter(link => postLinkCode(link) === identifier);
    if (target.platform === 'instagram') {
      for (const link of links) {
        const article = link.closest('article, [role="article"], [role="dialog"]');
        if (article) return article;
      }
      const articles = [...document.querySelectorAll('article, [role="article"]')];
      if (articles.length === 1 && ![...articles[0].querySelectorAll('a[href]')].some(anchor => {
        const code = postLinkCode(anchor);
        return code && code !== identifier;
      })) return articles[0];
    }
    for (const link of links) {
      const container = link.closest('article, [data-pressable-container="true"]');
      if (container && domAttachments(container).items.length) return container;
      for (let parent = link.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const otherPosts = [...parent.querySelectorAll('a[href]')].some(anchor => {
          const code = postLinkCode(anchor);
          return code && code !== identifier;
        });
        if (otherPosts) break;
        if (parent.getBoundingClientRect().width >= 200 && domAttachments(parent).items.length) {
          return parent;
        }
      }
    }
    return null;
  }

  function domAttachments(container, storyOnly = false) {
    const items = [];
    let unresolved = false;
    const posters = new Set();
    let elements = [...container.querySelectorAll('video, img')];
    if (storyOnly) {
      // 스토리 뷰어의 중앙에 표시된 현재 항목만 사용합니다.
      const centerX = window.innerWidth / 2;
      const centerY = window.innerHeight / 2;
      const centered = elements.filter(element => {
        const rect = element.getBoundingClientRect();
        if (rect.width < 140 || rect.height < 160 || centerX < rect.left || centerX > rect.right ||
            centerY < rect.top || centerY > rect.bottom) return false;
        const style = getComputedStyle(element);
        return style.visibility === 'visible' && style.opacity !== '0' &&
          (!element.checkVisibility || element.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
      });
      const stacked = container.elementsFromPoint?.(centerX, centerY) || [];
      const active = centered.find(element => element.localName === 'video' && !element.paused) ||
        stacked.find(element => centered.includes(element)) || centered.find(element => element.localName === 'video') || centered[0];
      elements = active ? [active] : [];
    }
    for (const element of elements) {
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

  function clearSourceJob() {
    try { sessionStorage.removeItem(SOURCE_JOB_KEY); } catch { /* 저장소가 제한된 경우 */ }
  }

  function accessIssue(kind) {
    if (/^\/accounts\/(login|onetap|signup)\b/.test(location.pathname) ||
        document.querySelector('form input[type="password"]')?.getClientRects().length) return 'login';
    const text = document.body?.innerText || '';
    if (kind === 'story') {
      if (/스토리가 사라지기 전에 확인해보세요|see (?:this|[^\n]+) story before it disappears/i.test(text)) return 'story-login';
      if (/스토리(?:가|를|은) (?:만료되었|더 이상 볼 수 없|사용할 수 없)|this story (?:isn't|is not|is no longer) available|story unavailable/i.test(text)) return 'story-unavailable';
    }
    if (/^(?:this account is private\.?|이 계정은 비공개(?: 계정)?입니다\.?|비공개 (?:계정|프로필)입니다\.?)\s*$/im.test(text) ||
        /팔로우하여 앱에서 이 게시물을 확인하세요|follow [^\n]+ to see this post/i.test(text)) return 'private';
    if (/^(?:(?:sorry, )?this page (?:isn't|is not) available\.?|this content (?:isn't|is not) available\.?|페이지를 사용할 수 없습니다\.?|죄송합니다\. 페이지를 사용할 수 없습니다\.?)\s*$/im.test(text)) return 'unavailable';
    return null;
  }

  function inspectSource(jobId, job) {
    const key = JOB_PREFIX + jobId;
    let target = parsePostUrl(location.href);
    if (!matchesTarget(target, job.target)) return;

    let best = null;
    let expectedAttachments = 0;
    let lastPayloadAt = 0;
    const started = Date.now();
    let slideAt = 0;
    let lastSlide = '';
    let clickedSlide = '';
    let collected = [];
    let storyFoundAt = 0;
    const seenScripts = new WeakSet();
    // 공유 링크에서 처음 연결된 게시물·스토리를 고정합니다.
    // 스토리가 다음 항목으로 자동 이동하더라도 요청한 ID의 데이터만 읽습니다.
    const resolveTarget = () => {
      const current = parsePostUrl(location.href);
      if (!target.code && current?.code && matchesTarget(current, job.target)) target = current;
      return current;
    };
    const accept = payload => {
      resolveTarget();
      if (!target.code) return;
      const found = findPostMedia(payload, target.code, target.kind, target.platform);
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
    const finish = (items, partial = false, reason = null) => {
      clearInterval(timer);
      stopObserving();
      clearSourceJob();
      if (GM_getValue(key)?.state !== 'pending') return;
      GM_setValue(key, { ...job, state: items.length ? 'done' : 'error', target, items, partial, reason });
      if (items.length) window.close();
    };
    const tick = () => {
      if (GM_getValue(key)?.state !== 'pending') {
        clearInterval(timer);
        stopObserving();
        clearSourceJob();
        return;
      }
      const current = resolveTarget();
      const now = Date.now();
      if (target.code) scanPagePayloads(seenScripts, accept);
      const currentStory = target.kind === 'story' && matchesTarget(current, target);
      if (currentStory) {
        const issue = accessIssue('story');
        if (issue) {
          if (now - started > 2500) finish([], false, issue);
          return;
        }
      }
      if (best?.complete && best.items.length >= expectedAttachments && now - lastPayloadAt > 1500) {
        finish(best.items);
        return;
      }
      if (currentStory) {
        const found = domAttachments(document, true);
        if (found.items.length && !found.unresolved && !collected.length) {
          collected = found.items;
          storyFoundAt = now;
        }
      }
      if (target.kind === 'story' && collected.length && now - storyFoundAt > 1800 && !best) {
        finish(collected);
        return;
      }
      if (target.code && target.kind !== 'story' && matchesTarget(current, target) && now - started > 2500) {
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
      if (now - started > (target.kind === 'story' ? 4000 : 8000) && !best && !collected.length) {
        const issue = accessIssue(target.kind);
        if (issue) { finish([], false, issue); return; }
      }
      if (now - job.created > JOB_TIMEOUT - 4000) {
        const items = best && best.items.length >= collected.length ? best.items : collected;
        finish(items, Boolean(items.length));
      }
    };
    timer = setInterval(tick, 400);
    tick();
  }

  const mediaFormats = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
    'image/avif': 'avif', 'image/heic': 'heic', 'image/heif': 'heif',
    'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm'
  };

  function responseFile(target, item, index, response) {
    const blob = response.response;
    if (response.status !== 200 || !blob?.size) throw new Error('media unavailable');

    const header = response.responseHeaders?.match(/^content-type:\s*([^\r\n]+)/im)?.[1];
    const types = [blob.type, header].filter(Boolean).map(value => value.split(';')[0].toLowerCase().trim());
    let type = types.find(value => value !== 'application/octet-stream' && value !== 'binary/octet-stream');
    if (!type) {
      const extension = new URL(item.url).pathname.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
      const normalized = extension === 'jpeg' ? 'jpg' : extension === 'm4v' ? 'mp4' : extension;
      type = Object.keys(mediaFormats).find(value => mediaFormats[value] === normalized) ||
        (item.type === 'video' ? 'video/mp4' : 'image/jpeg');
    }
    if (type === 'image/jpg') type = 'image/jpeg';
    if (type === 'video/x-m4v') type = 'video/mp4';
    const extension = mediaFormats[type];
    if (!extension || !type.startsWith(item.type + '/')) throw new Error('invalid media format');
    const name = `${target.platform}-${mediaIdentifier(target)}-${String(index + 1).padStart(2, '0')}.${extension}`;
    return new File([blob], name, { type });
  }

  function requestMediaFile(target, item, index, signal) {
    return new Promise((resolve, reject) => {
      const url = mediaUrl(item.url);
      if (!url || signal.aborted) { reject(new Error('media unavailable')); return; }
      let request;
      const fail = error => {
        signal.removeEventListener('abort', abort);
        reject(error);
      };
      const abort = () => {
        request?.abort();
        fail(new Error('cancelled'));
      };
      signal.addEventListener('abort', abort, { once: true });
      try {
        request = GM_xmlhttpRequest({
          method: 'GET', url, responseType: 'blob', anonymous: true, timeout: 120_000,
          onload(response) {
            signal.removeEventListener('abort', abort);
            try { resolve(responseFile(target, item, index, response)); }
            catch (error) { reject(error); }
          },
          onerror: fail, onabort: fail, ontimeout: fail
        });
      } catch (error) { fail(error); }
    });
  }

  function mountDownloader() {
    const form = document.getElementById('media-form');
    if (!form) return;
    const input = document.getElementById('post-url');
    const find = document.getElementById('find-media');
    const paste = document.getElementById('paste-link');
    const cancel = document.getElementById('cancel-search');
    const status = document.getElementById('media-status');
    const failedSourceLink = document.getElementById('failed-source-link');
    const results = document.getElementById('media-results');
    const grid = document.getElementById('media-grid');
    const all = document.getElementById('share-all') || document.getElementById('download-all');
    const shareStatus = document.getElementById('share-status') || status;
    const sourceLink = document.getElementById('source-link');
    const viewer = document.getElementById('media-viewer');
    const viewerStage = document.getElementById('viewer-stage');
    const viewerContent = document.getElementById('viewer-content');
    const viewerPrev = document.getElementById('viewer-prev');
    const viewerNext = document.getElementById('viewer-next');
    const viewerShare = document.getElementById('viewer-share');
    const viewerStatus = document.getElementById('viewer-status');
    const viewerClose = document.getElementById('viewer-close');
    const shareSupported = typeof navigator.share === 'function';
    let job = null;
    let sharing = false;
    let shareSession = null;
    let viewerIndex = -1;
    let viewerObjectUrl = null;
    let viewerOrigin = null;
    let swipe = null;

    function showStatus(message, kind = '') {
      status.textContent = message;
      status.dataset.kind = kind;
    }

    function showFailedSource(target) {
      if (!failedSourceLink) return;
      failedSourceLink.href = target.url;
      failedSourceLink.textContent = target.kind === 'story' ? '원본 스토리 열기 ↗' : '원본 게시물 열기 ↗';
      failedSourceLink.hidden = false;
    }

    function showShareStatus(message, kind = '') {
      shareStatus.textContent = message;
      shareStatus.dataset.kind = kind;
      if (viewer?.open) {
        viewerStatus.textContent = message;
        viewerStatus.dataset.kind = kind;
      }
    }

    function setBusy(value) {
      find.disabled = value || sharing;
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

    function clearFiles() {
      if (!shareSession) return;
      const previous = shareSession;
      shareSession = null;
      if (viewer?.open) viewer.close();
      previous.controller.abort();
      for (const entry of previous.entries) {
        if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
      }
    }

    function updateViewerControls(session) {
      if (!viewer?.open || viewerIndex < 0 || session !== shareSession) return;
      const entry = session.entries[viewerIndex];
      viewerPrev.disabled = sharing || viewerIndex === 0;
      viewerNext.disabled = sharing || viewerIndex === session.entries.length - 1;
      viewerShare.disabled = sharing || !shareSupported || !['ready', 'failed'].includes(entry.state);
      viewerShare.textContent = !shareSupported || entry.state === 'ready' ? '공유 · 저장' :
        entry.state === 'failed' ? '다시 준비' : '준비 중…';
    }

    function releaseViewerMedia() {
      viewerContent?.querySelector('video')?.pause();
      viewerContent?.replaceChildren();
      if (viewerObjectUrl) URL.revokeObjectURL(viewerObjectUrl);
      viewerObjectUrl = null;
    }

    function showViewerMedia(index) {
      const session = shareSession;
      if (!session || sharing || index < 0 || index >= session.entries.length) return;
      viewerIndex = index;
      releaseViewerMedia();
      const entry = session.entries[index];
      const { item } = entry;
      if (entry.file) try { viewerObjectUrl = URL.createObjectURL(entry.file); } catch { /* 원본 주소로 미리보기 */ }
      const media = document.createElement(item.type === 'video' ? 'video' : 'img');
      media.src = viewerObjectUrl || item.url;
      if (item.type === 'video') {
        media.controls = true;
        media.preload = 'metadata';
        media.playsInline = true;
        if (item.preview) media.poster = item.preview;
      } else {
        media.alt = `${index + 1}번 첨부 이미지`;
        media.draggable = false;
        media.referrerPolicy = 'no-referrer';
      }
      media.addEventListener('error', () => {
        if (!viewerContent.contains(media)) return;
        if (viewerObjectUrl && media.src === viewerObjectUrl) {
          URL.revokeObjectURL(viewerObjectUrl);
          viewerObjectUrl = null;
          media.src = item.url;
        } else media.replaceWith(document.createTextNode('미리보기를 불러오지 못했습니다.'));
      });
      viewerContent.append(media);
      document.getElementById('viewer-count').textContent = `${index + 1} / ${session.entries.length}`;
      document.getElementById('viewer-title').textContent = item.type === 'video' ? '동영상 미리보기' : '이미지 미리보기';
      updateViewerControls(session);
    }

    function openViewer(index, origin) {
      if (!viewer || !shareSession || sharing) return;
      viewerOrigin = origin;
      if (!viewer.open) viewer.showModal();
      viewerStatus.textContent = shareStatus.textContent;
      viewerStatus.dataset.kind = shareStatus.dataset.kind || '';
      showViewerMedia(index);
      viewerClose.focus({ preventScroll: true });
    }

    function updateShareControls(session, updateStatus = true) {
      if (session !== shareSession) return;
      const ready = session.entries.filter(entry => entry.state === 'ready').length;
      const failed = session.entries.filter(entry => entry.state === 'failed').length;
      const pending = session.entries.length - ready - failed;
      for (const entry of session.entries) {
        const prepared = entry.state === 'ready' || entry.state === 'failed';
        entry.button.disabled = sharing || !shareSupported || !prepared;
        entry.button.textContent = !shareSupported || entry.state === 'ready' ? '공유' :
          entry.state === 'failed' ? '다시 준비' : '준비 중…';
      }
      all.disabled = sharing || !shareSupported || pending > 0;
      all.textContent = failed && !pending ? '전체 다시 준비' : '전체 공유';
      updateViewerControls(session);
      if (!updateStatus || sharing) return;
      if (!shareSupported) showShareStatus('이 브라우저에서는 파일 공유를 지원하지 않습니다.', 'error');
      else if (pending) showShareStatus(`공유할 파일 준비 중 · ${ready}/${session.entries.length}`);
      else if (failed) showShareStatus(`${failed}개 파일 준비에 실패했습니다. 다시 준비를 눌러 주세요.`, 'error');
      else showShareStatus('파일 준비 완료 · 공유 메뉴에서 저장하거나 다른 앱으로 보낼 수 있습니다.', 'success');
    }

    async function prepareNext(session) {
      session.active++;
      try {
        while (session.queue.length && !session.controller.signal.aborted) {
          const index = session.queue.shift();
          const entry = session.entries[index];
          try {
            entry.file = await requestMediaFile(session.target, entry.item, index, session.controller.signal);
            entry.state = 'ready';
          } catch { entry.state = 'failed'; }
          if (session !== shareSession) return;
          if (entry.file && entry.item.type === 'image') {
            try {
              entry.previewUrl = URL.createObjectURL(entry.file);
              const image = document.createElement('img');
              image.src = entry.previewUrl;
              image.alt = `${index + 1}번 첨부 이미지`;
              image.loading = 'lazy';
              image.addEventListener('error', () => {
                image.src = entry.item.url;
              }, { once: true });
              entry.preview.replaceChildren(image, entry.label);
            } catch { /* 원본 미리보기를 유지합니다. */ }
          }
          if (entry.file && viewer?.open && viewerIndex === index && !viewerContent.querySelector('img, video')) {
            showViewerMedia(index);
          }
          updateShareControls(session);
        }
      } finally { session.active--; }
    }

    function prepareFiles(session, indices) {
      for (const index of indices) {
        session.entries[index].state = 'pending';
        session.queue.push(index);
      }
      updateShareControls(session);
      while (session.active < 2 && session.queue.length) void prepareNext(session);
    }

    async function shareItems(indices) {
      const session = shareSession;
      if (!session || sharing || !shareSupported) return;
      const failed = indices.filter(index => session.entries[index].state === 'failed');
      if (failed.length) { prepareFiles(session, failed); return; }
      if (indices.some(index => session.entries[index].state !== 'ready')) return;
      const files = indices.map(index => session.entries[index].file);
      const data = { files };
      try {
        if (navigator.canShare && !navigator.canShare(data)) {
          showShareStatus('선택한 파일 형식 또는 개수를 이 브라우저에서 공유할 수 없습니다.', 'error');
          return;
        }
        sharing = true;
        find.disabled = true;
        updateShareControls(session, false);
        // 원본 파일을 미리 준비해야 iOS Safari에서 버튼의 사용자 활성화를 유지할 수 있습니다.
        await navigator.share(data);
        showShareStatus('파일을 공유 메뉴에 전달했습니다.', 'success');
      } catch (error) {
        if (error?.name === 'AbortError') showShareStatus('공유를 취소했습니다.');
        else showShareStatus('공유 메뉴를 열지 못했습니다. 공유 버튼을 다시 눌러 주세요.', 'error');
      } finally {
        sharing = false;
        find.disabled = Boolean(job);
        updateShareControls(session, false);
      }
    }

    function showResults(value) {
      clearFiles();
      const items = value.items.filter(item => ['image', 'video'].includes(item.type) && mediaUrl(item.url));
      if (!items.length) { showStatus('공유할 첨부 미디어를 찾지 못했습니다.', 'error'); return; }
      const session = { target: value.target, entries: [], queue: [], active: 0, controller: new AbortController() };
      shareSession = session;
      grid.replaceChildren();
      document.getElementById('media-count').textContent = `${items.length}개`;
      sourceLink.href = session.target.url;
      items.forEach((item, index) => {
        const card = document.createElement('article');
        card.className = 'panel media-card';
        const preview = document.createElement('button');
        preview.type = 'button';
        preview.className = 'media-preview';
        preview.setAttribute('aria-label', `${index + 1}번 첨부 미리보기`);
        preview.disabled = !viewer;
        preview.addEventListener('click', () => openViewer(index, preview));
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
          media.muted = true;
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
        button.textContent = '공유';
        button.disabled = true;
        button.addEventListener('click', () => shareItems([index]));
        session.entries.push({ item, button, preview, label, state: 'pending', file: null, previewUrl: null });
        details.append(name, button);
        card.append(preview, details);
        grid.append(card);
      });
      results.hidden = false;
      showStatus(value.partial ? `${items.length}개 확인 · 일부 첨부는 원본 사이트에서 확인하지 못했을 수 있습니다.` :
        `${items.length}개 첨부 미디어를 찾았습니다.`, value.partial ? 'error' : 'success');
      if (shareSupported) prepareFiles(session, items.map((_item, index) => index));
      else updateShareControls(session);
    }

    function receive(value) {
      if (!job || !value || value.state === 'pending') return;
      const target = parsePostUrl(value.target?.url || '');
      if (!matchesTarget(target, job.target) || (value.state === 'done' && !target.code)) return;
      clearJob(value.state === 'done');
      if (value.state === 'done') showResults({ ...value, target });
      else if (value.reason === 'story-login' || (target.kind === 'story' && value.reason === 'login')) {
        showStatus('스토리를 보려면 인스타그램 웹에 로그인해야 합니다. 원본 스토리가 보이는 상태에서 다시 시도하세요.', 'error');
      } else if (value.reason === 'story-unavailable' || (target.kind === 'story' && value.reason === 'unavailable')) {
        showStatus('스토리가 만료되었거나 현재 계정에서 열람할 수 없는 상태입니다.', 'error');
      }
      else if (value.reason === 'login' || value.reason === 'private' || value.reason === 'unavailable') {
        showStatus('원본 게시물을 열 수 없습니다. 같은 브라우저에서 로그인하고 비공개 게시물 열람 권한을 확인한 뒤 다시 시도하세요.', 'error');
      } else showStatus(target.kind === 'story' ? '스토리의 원본 미디어를 찾지 못했습니다. 원본 스토리가 열리는지 확인하고 다시 시도하세요.' :
        '첨부 미디어를 찾지 못했습니다. 원본 게시물이 열리는지 확인하고 다시 시도하세요.', 'error');
      if (value.state !== 'done') showFailedSource(target);
    }

    form.addEventListener('submit', event => {
      event.preventDefault();
      if (job || sharing) return;
      const target = parsePostUrl(input.value);
      if (!target) {
        showStatus('인스타그램 또는 스레드의 게시물·릴스·스토리 공유 링크를 입력하세요.', 'error');
        return;
      }
      if (failedSourceLink) failedSourceLink.hidden = true;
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
        showStatus('원본 확인 시간이 초과됐습니다. 같은 브라우저에서 게시물이 보이는지 확인하고 다시 시도하세요.', 'error');
        showFailedSource(target);
      }, JOB_TIMEOUT);
      clearFiles();
      results.hidden = true;
      grid.replaceChildren();
      setBusy(true);
      showStatus('원본 링크에서 이미지와 동영상을 확인하고 있습니다.');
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
    all.addEventListener('click', () => {
      if (shareSession) shareItems(shareSession.entries.map((_entry, index) => index));
    });
    if (viewer) {
      viewerClose.addEventListener('click', () => viewer.close());
      viewerPrev.addEventListener('click', () => showViewerMedia(viewerIndex - 1));
      viewerNext.addEventListener('click', () => showViewerMedia(viewerIndex + 1));
      viewerShare.addEventListener('click', () => shareItems([viewerIndex]));
      viewer.addEventListener('close', () => {
        releaseViewerMedia();
        viewerIndex = -1;
        swipe = null;
        if (viewerOrigin?.isConnected) viewerOrigin.focus({ preventScroll: true });
        viewerOrigin = null;
      });
      viewer.addEventListener('keydown', event => {
        if (event.target.localName === 'video') return;
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          showViewerMedia(viewerIndex + (event.key === 'ArrowLeft' ? -1 : 1));
        }
      });
      viewerStage.addEventListener('pointerdown', event => {
        if (!event.isPrimary || event.button !== 0 || event.target.closest('button')) return;
        if (event.target.localName === 'video' && event.clientY > event.target.getBoundingClientRect().bottom - 64) return;
        swipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
      });
      viewerStage.addEventListener('pointerup', event => {
        if (swipe?.id !== event.pointerId) return;
        const dx = event.clientX - swipe.x;
        const dy = event.clientY - swipe.y;
        swipe = null;
        if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.25) {
          showViewerMedia(viewerIndex + (dx < 0 ? 1 : -1));
        }
      });
      viewerStage.addEventListener('pointercancel', () => { swipe = null; });
    }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && job) receive(GM_getValue(job.key));
    });
    window.addEventListener('pagehide', event => {
      clearJob(true);
      if (!event.persisted) clearFiles();
    });
    const installedVersion = typeof GM_info === 'undefined' ? HELPER_VERSION : GM_info.script?.version || HELPER_VERSION;
    document.documentElement.dataset.socialMediaHelperVersion = installedVersion;
    document.getElementById('helper-setup').hidden = true;
    find.disabled = false;
    paste.disabled = false;
    showStatus('게시물 링크를 입력하고 미디어 찾기를 눌러 주세요.');
  }

  if (location.hostname === SITE) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountDownloader, { once: true });
    else mountDownloader();
  } else {
    let id = new URLSearchParams(location.hash.slice(1)).get(MARKER);
    if (!id) try { id = sessionStorage.getItem(SOURCE_JOB_KEY); } catch { /* 저장소가 제한된 경우 */ }
    if (!id || !/^[a-f0-9-]{36}$/i.test(id)) return;
    const job = GM_getValue(JOB_PREFIX + id);
    if (job?.state !== 'pending' || Date.now() - job.created >= JOB_TIMEOUT) { clearSourceJob(); return; }
    const target = parsePostUrl(location.href);
    const instagram = /^(?:www\.)?instagram\.com$/.test(location.hostname);
    if (instagram && job.target.platform === 'instagram' && /^\/accounts\/(?:login|onetap|signup)\b/.test(location.pathname)) {
      clearSourceJob();
      GM_setValue(JOB_PREFIX + id, { ...job, state: 'error', reason: 'login', items: [] });
      return;
    }
    if (!matchesTarget(target, job.target)) return;
    try { sessionStorage.setItem(SOURCE_JOB_KEY, id); } catch { /* 저장소가 제한된 경우 */ }
    inspectSource(id, job);
  }
}());
