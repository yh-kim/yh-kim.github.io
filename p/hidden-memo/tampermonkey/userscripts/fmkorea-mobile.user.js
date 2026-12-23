// ==UserScript==
// @name         FM코리아 모바일 정리
// @namespace    https://blog.pickth.com/
// @version      1.6.54
// @description  읽은 글 7일 기록, 이미지·동영상·X 게시물 표시 설정, 홈 버튼 드래그 이동, 저장·최근 방문 메뉴, 짧은 링크 복사, 본문·댓글 진행률, 광고·상단·댓글 정리
// @match        *://m.fmkorea.com/*
// @match        *://www.fmkorea.com/*
// @match        *://fmkorea.com/*
// @downloadURL  https://blog.pickth.com/p/hidden-memo/tampermonkey/userscripts/fmkorea-mobile.user.js
// @updateURL    https://blog.pickth.com/p/hidden-memo/tampermonkey/userscripts/fmkorea-mobile.user.js
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @run-at       document-start
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  const STORAGE_KEY = 'pimi.fmkorea.mobile-cleaner.v1';
  const HOST_ID = 'fm-clean-controls';
  const MAIN_URL = 'https://www.fmkorea.com/';
  const DOUBLE_TAP_MS = 400;
  const SCRIPT_VERSION = '1.6.54';
  const READ_HISTORY_KEY = 'pimi.fmkorea.read-history.v1';
  const READ_HISTORY_AGE = 7 * 24 * 60 * 60 * 1000;
  const READ_LINK_SELECTOR = '.fm_best_widget .title > a[href], .bd_m_lst > li .rt_area h3 > a[href], .bd_lst td.title a[href]';
  const LIST_VOTE_SELECTOR = '.bd_m_lst .info > span:has(> .fa-star), .bd_lst td.voted, .fm_best_widget :is(.voted_count, .pc_voted_count)';
  const AD_STATE_ATTRIBUTE = 'data-fm-clean-ad-original';
  const BRIGHT_IMAGE_SELECTOR = '.rd_body article .xe_content img:not(table.invertl img):not([style*="filter" i], [style*="opacity" i]):not(:is(.fm_best_widget, .bd_m_lst, .bd_lst, .poll_table) img)';
  const defaults = {
    enabled: true, header: true, ads: true, icons: true, votes: true,
    boardLabel: true, count: true, readingHeader: true, readHistory: true, showMedia: true, dimArticleImages: true,
    swipeBack: true, footer: true, commentActions: true, commentComposer: true, siteFooter: true, appearance: true, launcherRight: false
  };
  const options = [
    ['enabled', '전체 기능 켜기'],
    ['header', '상단 로고·알림 숨김'],
    ['ads', '광고 영역 숨김'],
    ['icons', '글·댓글 닉네임 아이콘 숨김'],
    ['votes', '본문 추천·비추천 버튼 작게 표시'],
    ['boardLabel', '상세 닉네임 왼쪽 현재 메뉴 표시'],
    ['count', '상세 제목·스크롤 상단바 추천 수 표시'],
    ['readingHeader', '스크롤 시 제목·진행 바 표시'],
    ['readHistory', '읽은 글 일주일 표시'],
    ['swipeBack', '오른쪽 스와이프로 뒤로가기'],
    ['footer', '상세 주소·하단 도구 숨김'],
    ['commentActions', '댓글 추천·비추천 버튼 작게 표시'],
    ['commentComposer', '댓글 쓰기 기본 접기'],
    ['siteFooter', '사이트 하단 문의·신고 숨김'],
    ['appearance', '깔끔한 화면 디자인']
  ];
  const settings = loadSettings();
  let host;
  let panel;
  let backdrop;
  let launcher;
  let pending = false;
  let refreshFrame = 0;
  const dirtySections = new Set();
  let launcherClickTimer = null;
  let primaryContentRoot = null;
  let readHistory = null;
  let recordedReadId = null;
  let readHistoryListening = false;
  const detailMedia = new Map();
  const manualVideos = new Map();
  const hiddenElements = { header: new Map(), ads: new Map() };
  const knownAdTargets = new Set();
  const headerSelectors = [
    'header.hd', 'div.hd', '#header', '.msearch', '.msearch + .dummy'
  ];
  const menuSelectors = 'nav.fmkorea_navi, #gnb';
  const adSelectors = [
    `[${AD_STATE_ATTRIBUTE}]`,
    '.fmad_wrapper', '[id^="fmad_wrapper_"]', '[id^="fmad_extra_wrapper_"]',
    '.ad_wrapper', '.adpost', '.adsbygoogle', '.google-auto-placed', '.pli', '.responsive_fill',
    '[id^="google_ads_iframe_"]', '[id^="div-gpt-ad"]', '[id^="aswift_"][id$="_host"]',
    'iframe.read_mobile_bottom_ad', 'iframe[src*="//loader.fmkorea.com/"]', 'iframe[src*="//cdn.nhnace.com/"]',
    'iframe[src*="//new-cdn.nhnace.com/"]', 'iframe[src*="doubleclick.net/"]',
    'iframe[src*="googlesyndication.com/"]'
  ];
  const discoveredAdSelectors = new Set(adSelectors);
  const adResources = new Map();
  let currentAdSelectors = adSelectors;
  const narrowScreen = window.matchMedia('(max-width: 1024px)');

  function isMobileView() {
    // 모바일 브라우저의 PC형 HTML·태블릿·주소 리다이렉트도 처리합니다.
    return Boolean(document.querySelector('header.hd, div.hd, link[href*="/m.layouts/"]')) ||
      location.hostname === 'm.fmkorea.com' ||
      new URLSearchParams(location.search).get('m') === '1' ||
      /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
      (navigator.maxTouchPoints > 1 && /Macintosh/i.test(navigator.userAgent)) ||
      narrowScreen.matches;
  }

  function rememberAdModule(name) {
    discoveredAdSelectors.add(`.${name}`);
    // 페이저 아래 로더 iframe의 대체 광고는 같은 모듈 이름 앞에 b를 붙입니다.
    discoveredAdSelectors.add(`.b${name}`);
  }

  function rememberAdResource(href) {
    try {
      const url = new URL(href, location.href);
      const match = url.hostname === 'static.fmkorea.com' && url.pathname.match(/^\/([A-Za-z_][A-Za-z0-9_-]*)\.(css|js)$/);
      if (!match) return;
      const assets = adResources.get(match[1]) || new Set();
      assets.add(match[2]);
      adResources.set(match[1], assets);
      // 이름 길이는 요청마다 다릅니다. 동명의 루트 CSS·JS 쌍으로 광고 모듈을 식별합니다.
      if (assets.has('css') && assets.has('js')) rememberAdModule(match[1]);
    } catch (error) {
      // 잘못된 외부 리소스 주소는 무시합니다.
    }
  }

  function rememberAdForm(form) {
    const match = form.id.match(/^([A-Za-z_][A-Za-z0-9_-]*)_form$/);
    if (!match) return;
    const field = form.elements.namedItem(match[1]);
    if (!(field instanceof HTMLInputElement) || field.type !== 'hidden') return;
    try {
      const payload = atob(field.value);
      const identity = payload.match(/s:13:"random_string";s:\d+:"([A-Za-z_][A-Za-z0-9_-]*)";/);
      if (identity?.[1] === match[1] && /s:7:"channel";s:\d+:"[^"\n]*fmkorea\./.test(payload)) {
        rememberAdModule(match[1]);
      }
    } catch (error) { /* 일반 폼이나 디코딩할 수 없는 값은 광고로 취급하지 않습니다. */ }
  }

  function rememberAdNode(node) {
    if (!(node instanceof Element)) return;
    const remember = element => {
      if (element instanceof HTMLFormElement) rememberAdForm(element);
      else rememberAdResource(element.getAttribute('href') || element.getAttribute('src'));
    };
    if (node.matches('link[href], script[src], form[id$="_form"]')) remember(node);
    node.querySelectorAll('link[href], script[src], form[id$="_form"]').forEach(remember);
  }

  function discoverAdSelectors() {
    // 리소스 쌍과 광고 요청 폼의 random_string을 교차 확인하며 길이는 가정하지 않습니다.
    rememberAdNode(document.documentElement);
    // CSS 링크가 교체돼도 이미 확인한 광고 클래스의 정체는 유지합니다.
    return [...discoveredAdSelectors];
  }

  function adContainer(element) {
    // 광고만 담긴 고정 높이 래퍼도 함께 접어 빈 광고 공간이 남지 않게 합니다.
    let container = element;
    while (container.parentElement) {
      const parent = container.parentElement;
      if (!parent.matches('div, section, aside, li') || parent.matches(
        '#wrap, #container, #content, main, article, .rd, .rd_hd, .rd_body, .rd_ft, .fdb_itm, .comment-content, .xe_content'
      )) break;
      const hasContent = Array.from(parent.childNodes).some(node => {
        if (node.nodeType === Node.TEXT_NODE) return node.textContent.trim() !== '';
        if (node.nodeType !== Node.ELEMENT_NODE || node === container) return false;
        if (node.matches('div:empty') && (!node.className || node.style.clear === 'both')) return false;
        return !node.matches(`script, style, template, ${currentAdSelectors.join(',')}`);
      });
      if (hasContent) break;
      container = parent;
    }
    return container;
  }

  function collectAdTargets() {
    for (const element of knownAdTargets) {
      if (!element.isConnected) knownAdTargets.delete(element);
    }
    const parked = Array.from(knownAdTargets);
    // 사이트가 같은 광고의 class/id를 지워도 숨김을 해제하지 않습니다.
    // 다시 감싼 광고 전용 부모도 접되, 본문이 함께 있는 부모까지 올라가지는 않습니다.
    const targets = new Set(parked.filter(element => element.isConnected).map(adContainer));
    parked.filter(element => element.isConnected).forEach(element => targets.add(element));
    const rotatingClasses = currentAdSelectors.slice(adSelectors.length).join(',');
    document.querySelectorAll(currentAdSelectors.join(',')).forEach(element => {
      const target = adContainer(element);
      const verifiedSlot = element.hasAttribute(AD_STATE_ATTRIBUTE) || (rotatingClasses && element.matches(rotatingClasses));
      // 빈 차단 감지용 미끼는 건드리지 않습니다. 실제 광고가 들어오면 다시 검사합니다.
      // 숨겨진 슬롯의 부모에 고정 높이가 남아 있거나 이미 접은 슬롯인 경우에는 계속 관리합니다.
      // 난수 CSS와 연결된 슬롯은 CSS 다운로드 전의 0높이 상태에서도 선제적으로 접습니다.
      if (!verifiedSlot && !element.firstElementChild && !element.textContent.trim() && !element.getBoundingClientRect().height &&
          !target.getBoundingClientRect().height &&
          !parked.some(saved => saved === element || saved.contains(element))) return;
      targets.add(target);
    });
    // 숨김 상태와 광고의 정체를 분리해, 기능을 껐다 켜도 다시 찾을 수 있게 합니다.
    targets.forEach(element => knownAdTargets.add(element));
    return targets;
  }

  function contentRoot() {
    const rotatingClasses = currentAdSelectors.slice(adSelectors.length).join(',');
    // 광고 복제본이 앞에 삽입돼도 먼저 확인한 실제 게시판을 기준으로 유지합니다.
    if (primaryContentRoot?.isConnected &&
        !primaryContentRoot.closest(`[${AD_STATE_ATTRIBUTE}]${rotatingClasses ? `,${rotatingClasses}` : ''}`)) return primaryContentRoot;
    for (const anchor of document.querySelectorAll('.rd_body article, .bd_lst_wrp, .fm_best_widget')) {
      // 복구 모듈은 본문과 목록도 복제하므로 광고 모듈의 복제본을 제외합니다.
      if (rotatingClasses && anchor.closest(rotatingClasses)) continue;
      if (!anchor.getClientRects().length || getComputedStyle(anchor).visibility === 'hidden') continue;
      primaryContentRoot = anchor.closest('.bd') || anchor;
      return primaryContentRoot;
    }
    return null;
  }

  function collectHeaderTargets(adTargets) {
    const targets = new Set();
    // 아직 비어 있거나 원래 숨겨진 광고 슬롯도 상단 display:none 처리에서는 제외합니다.
    const ads = [...adTargets, ...document.querySelectorAll(currentAdSelectors.join(','))];
    const menus = Array.from(document.querySelectorAll(menuSelectors));
    // 최근 방문 안에 실제 게시판 링크가 있으면 그 메뉴 목록만 보존합니다.
    document.querySelectorAll('.fm-recent-visited .list').forEach(list => {
      if (list.querySelector('.item.bookmark a[href], .item.recent a[href]')) menus.push(list);
    });
    function add(element) {
      if (element.matches(`script, style, link, template, #${HOST_ID}`)) return;
      if (ads.some(ad => ad === element || ad.contains(element))) return;
      if (menus.some(menu => menu === element || menu.contains(element))) return;
      if (ads.some(ad => element.contains(ad)) || menus.some(menu => element.contains(menu))) {
        // 게시판 메뉴는 보존하고, 광고는 display:none으로 감추지 않게 분리합니다.
        Array.from(element.children).forEach(add);
      } else {
        targets.add(element);
      }
    }
    const root = contentRoot();
    if (root) {
      // 태그·클래스에 의존하지 않고 실제 본문 이전의 형제 영역을 접습니다.
      for (let node = root; node && node !== document.body; node = node.parentElement) {
        for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) add(sibling);
      }
    } else {
      // 본문이 아직 파싱되지 않았거나 로그인/설정 화면인 경우에만 좁은 fallback을 사용합니다.
      document.querySelectorAll(headerSelectors.join(',')).forEach(add);
    }
    // 알림/최근방문 제어부와 현재 게시판 위치 표시는 본문 안에 있어도 숨깁니다.
    document.querySelectorAll('.main_recent, .fm-recent-visited, .bd .tl_srch').forEach(add);
    return targets;
  }

  function syncHiddenElements(key, active, targets) {
    const saved = hiddenElements[key];
    {
      targets.forEach(element => {
        if (saved.has(element)) return;
        // 꺼진 동안 재삽입된 복제본도 복원 정보를 읽어 원래 표시 상태로 돌립니다.
        if (!active && !(key === 'ads' && element.hasAttribute(AD_STATE_ATTRIBUTE))) return;
        // display 기반 광고 차단 감지를 유발하지 않고, 흐름 밖으로 빼 공간도 접습니다.
        const styles = key === 'ads' ? {
          position: 'absolute', left: '-100000px', top: '0px', visibility: 'hidden',
          'pointer-events': 'none', width: `${Math.max(element.getBoundingClientRect().width, 1)}px`,
          height: '0px', 'min-height': '0px', 'max-height': '0px',
          'margin-top': '0px', 'margin-right': '0px', 'margin-bottom': '0px', 'margin-left': '0px',
          'padding-top': '0px', 'padding-right': '0px', 'padding-bottom': '0px', 'padding-left': '0px',
          'border-top-width': '0px', 'border-right-width': '0px',
          'border-bottom-width': '0px', 'border-left-width': '0px',
          'overflow-x': 'hidden', 'overflow-y': 'hidden'
        } : { display: 'none' };
        const original = new Map();
        let inherited = new Map();
        if (key === 'ads') {
          // 사이트가 광고를 cloneNode로 복제하면 표식과 복원 정보도 함께 따라갑니다.
          // 복제된 강제 숨김 스타일을 원래 스타일로 잘못 저장하지 않습니다.
          try {
            const data = JSON.parse(element.getAttribute(AD_STATE_ATTRIBUTE) || 'null');
            if (Array.isArray(data)) inherited = new Map(data.filter(entry =>
              Array.isArray(entry) && entry.length === 2 && Object.hasOwn(styles, entry[0]) &&
              typeof entry[1]?.value === 'string' && typeof entry[1]?.priority === 'string'
            ));
          } catch (error) { /* 원래 스타일을 직접 저장하는 기본 경로를 사용합니다. */ }
        }
        for (const property of Object.keys(styles)) original.set(property, {
          value: element.style.getPropertyValue(property), priority: element.style.getPropertyPriority(property)
        });
        for (const [property, value] of inherited) {
          if (original.get(property).value === styles[property] && original.get(property).priority === 'important') original.set(property, value);
        }
        saved.set(element, { styles, original });
      });
    }
    for (const [element, state] of saved) {
      if (active && key === 'ads' && !element.isConnected) {
        // 잠시 DOM 밖으로 뺀 광고의 표식을 지우면 클래스 없는 재삽입을 놓칩니다.
        // 복원 정보는 노드 자체에 남기고 Map 참조만 해제합니다.
        saved.delete(element);
      } else if (!active || !targets.has(element)) {
        for (const [property, original] of state.original) {
          if (original.value) element.style.setProperty(property, original.value, original.priority);
          else element.style.removeProperty(property);
        }
        if (key === 'ads') element.removeAttribute(AD_STATE_ATTRIBUTE);
        saved.delete(element);
      } else if (!element.isConnected) {
        saved.delete(element);
      } else {
        for (const [property, value] of Object.entries(state.styles)) {
          if (element.style.getPropertyValue(property) === value && element.style.getPropertyPriority(property) === 'important') continue;
          state.original.set(property, {
            value: element.style.getPropertyValue(property), priority: element.style.getPropertyPriority(property)
          });
          element.style.setProperty(property, value, 'important');
        }
        if (key === 'ads') element.setAttribute(AD_STATE_ATTRIBUTE, JSON.stringify([...state.original]));
      }
    }
  }

  function loadSettings(fallback = defaults) {
    const result = { ...fallback };
    try {
      // GM 저장소로 m / www 주소 사이에서도 같은 설정을 사용합니다.
      const saved = GM_getValue(STORAGE_KEY, {});
      for (const key of Object.keys(defaults)) {
        if (saved && typeof saved[key] === 'boolean') result[key] = saved[key];
      }
    } catch (error) {
      // 저장이 막혀도 현재 페이지에서는 토글을 사용할 수 있습니다.
    }
    return result;
  }

  function saveSettings() {
    try {
      GM_setValue(STORAGE_KEY, { ...settings });
      panel.querySelector('[data-save-status]').textContent = '설정이 자동 저장됩니다.';
    } catch (error) {
      panel.querySelector('[data-save-status]').textContent = '저장할 수 없어 현재 페이지에만 적용됩니다.';
    }
  }

  function scope(key) {
    return `html[data-fm-clean-mobile="true"][data-fm-clean-enabled="true"][data-fm-clean-${key}="true"]`;
  }

  function hideRule(key, selectors) {
    return selectors.map(selector => `${scope(key)} ${selector}`).join(',\n') + ' { display: none !important; }';
  }

  function cleanAppearance() {
    const root = scope('appearance');
    const detail = `${root} .rd_hd .board:has(> .top_area > .date):has(> .btm_area > .side.fr)`;
    const home = `${root} body:has(.main_recent)`;
    const widgetRow = `${root} .fm_best_widget > ul > li.li > div.li`;
    const popularTabs = `${root} :is(.cnb_n_list_home, .cnb_n_list1.bestY, .cnb_n_list_filter)`;
    const popularTabList = `${popularTabs} .bd_cnb > ul`;
    const commentItem = `${root}[data-fm-clean-commentactions="true"] .fdb_itm:has(> .fdb_nav)`;
    const commentNav = `${root}[data-fm-clean-commentactions="true"] .fdb_itm .fdb_nav`;
    const articleImage = `${root}[data-fm-clean-dimArticleImages="true"] body.night_mode ${BRIGHT_IMAGE_SELECTOR}`;
    const toast = `${root} :is(#fm_alert .fm_alert, .notice-wrap .notice-item, #notify_point)`;
    // 본문 작성자 색상·영상·인용 형식은 유지하고 다크 모드 이미지 밝기만 낮춥니다.
    return `
      ${root} {
        --fm-clean-bg: #f6f5f2; --fm-clean-surface: #fff; --fm-clean-raised: #faf9f7;
        --fm-clean-text: #1c1b19; --fm-clean-muted: #6b6862; --fm-clean-line: #e7e4de;
        --fm-clean-title: #1c1b19;
        --fm-clean-content: #1c1b19;
        --fm-clean-read: #74716b;
        --fm-clean-comment: #8b5a3c;
        --fm-clean-accent: #9a4e26; --fm-clean-soft: #fff0e7;
        color-scheme: light;
        background: var(--fm-clean-surface) !important;
      }
      ${root}:has(body.night_mode) {
        --fm-clean-bg: #121211; --fm-clean-surface: #1b1b1a; --fm-clean-raised: #232321;
        --fm-clean-text: #f0efeb; --fm-clean-muted: #b0ada6; --fm-clean-line: #2f2e2b;
        --fm-clean-title: #dad7d1; --fm-clean-content: #d5d2cc;
        --fm-clean-read: #9b9891;
        --fm-clean-comment: #b69a86;
        --fm-clean-accent: #f0b58f; --fm-clean-soft: #3b2a23;
        color-scheme: dark;
      }
      ${root} body {
        background: var(--fm-clean-surface) !important; color: var(--fm-clean-text) !important;
        margin: 0 4px !important; padding: 0 !important; box-sizing: border-box;
        font-family: Pretendard, -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', sans-serif !important;
      }
      ${root} :where(.bd, .fm_best_widget, nav.fmkorea_navi, .fmkorea_m_navi, #gnb, body > footer) a:not(:where(.xe_content *, article *)) {
        color: var(--fm-clean-text) !important;
      }
      ${root} .bd {
        color: var(--fm-clean-text) !important; background: var(--fm-clean-surface) !important;
        border: 0 !important; border-radius: 0 !important; margin: 0 !important;
        box-shadow: none !important;
      }
      ${root} :is(.bd_lst_wrp, .fdb_lst_wrp) { background: var(--fm-clean-surface) !important; }
      ${root} :is(nav.fmkorea_navi, .fmkorea_m_navi, #gnb) {
        background: var(--fm-clean-bg) !important;
        border: 0 !important; border-bottom: 1px solid var(--fm-clean-line) !important;
        padding: 7px 10px !important; box-sizing: border-box;
      }
      ${root} :is(nav.fmkorea_navi, .fmkorea_m_navi, #gnb) :is(.list, .expand) {
        background: var(--fm-clean-bg) !important; border-color: var(--fm-clean-line) !important;
      }
      ${root} :is(nav.fmkorea_navi, .fmkorea_m_navi, #gnb) a {
        color: var(--fm-clean-text) !important; background: var(--fm-clean-raised) !important;
        border: 1px solid var(--fm-clean-line) !important; border-radius: 999px !important; box-shadow: none !important;
        text-shadow: none !important; font-size: 13px !important; font-weight: 500 !important;
      }
      ${root} :is(nav.fmkorea_navi, .fmkorea_m_navi, #gnb) a:is(.on, .active, [aria-current]:not([aria-current="false"])),
      ${root} :is(nav.fmkorea_navi, .fmkorea_m_navi, #gnb) :is(li.on, li.active) > a {
        color: var(--fm-clean-accent) !important; background: var(--fm-clean-soft) !important;
        border-color: transparent !important;
      }
      ${root} :is(nav.fmkorea_navi, .fmkorea_m_navi, #gnb) :is(.expand, .expand i, button.close) {
        color: var(--fm-clean-text) !important;
      }
      ${root} .fm-recent-visited {
        background: var(--fm-clean-surface) !important; border-bottom: 1px solid var(--fm-clean-line) !important;
        margin: 0 !important; padding: 5px 8px !important;
      }
      ${root} .fm-recent-visited:not(.expanded) { height: 38px !important; }
      ${root} .fm-recent-visited.expanded { height: auto !important; }
      ${root} .fm-recent-visited .list { background: var(--fm-clean-surface) !important; }
      ${root} .fm-recent-visited .item:is(.bookmark, .recent) {
        height: 26px !important; line-height: 24px !important; border: 1px solid var(--fm-clean-line) !important;
        border-radius: 999px !important; background: var(--fm-clean-raised) !important; box-sizing: border-box;
      }
      ${root} .fm-recent-visited .item:is(.bookmark, .recent) a {
        color: var(--fm-clean-text) !important; padding: 0 9px !important; text-decoration: none !important;
        font: 500 12px/24px Pretendard, -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', sans-serif !important;
      }
      ${root} .fm-recent-visited .item.bookmark {
        background: var(--fm-clean-soft) !important; border-color: transparent !important;
      }
      ${root} .fm-recent-visited .item.bookmark a { color: var(--fm-clean-accent) !important; }
      ${root} .fm-recent-visited .item span.time { color: var(--fm-clean-muted) !important; font-size: 10px !important; }
      ${root} .rd_hd {
        margin: 0 !important; padding: 10px 8px 8px !important;
        background: var(--fm-clean-surface) !important; border-bottom: 1px solid var(--fm-clean-line) !important;
      }
      ${root} .rd_hd :is(.top_area, .btm_area, .board) {
        border: 0 !important; background: transparent !important; box-shadow: none !important;
        text-shadow: none !important;
      }
      ${root} .rd_hd .board .top_area { padding: 0 !important; }
      ${root} .rd_hd .date {
        display: block !important; float: none !important; text-align: right;
        color: var(--fm-clean-muted) !important;
        margin: 0 0 4px !important; font-size: 11px !important; line-height: 1.4 !important;
      }
      ${root} .rd_hd .board .btm_area { margin: 0 !important; padding: 0 !important; }
      ${root} .rd_hd h1 {
        padding: 0 !important; margin: 4px 0 6px !important;
        color: var(--fm-clean-title) !important; font-size: 15px !important;
        font-weight: 600 !important; line-height: 1.5 !important; letter-spacing: -.2px !important;
        text-shadow: none !important;
      }
      ${root} .rd_hd h1 .np_18px_span { color: var(--fm-clean-title) !important; }
      ${root} .rd_hd :is(.btm_area, .btm_area span, .btm_area b),
      ${root} .document_address, ${root} .document_address a {
        color: var(--fm-clean-muted) !important; font-size: 12px !important;
      }
      ${root} .rd_hd .member_plate { color: var(--fm-clean-text) !important; }
      ${detail} {
        display: grid !important; grid-template-columns: minmax(0, 1fr) auto auto;
        column-gap: 7px; align-items: center;
      }
      ${detail} > .top_area, ${detail} > .btm_area { display: contents !important; }
      ${detail}::after, ${detail} > .top_area::after, ${detail} > .btm_area::after { content: none !important; }
      ${detail} > .top_area > .clear { display: none !important; }
      ${detail} > .top_area > h1 { grid-row: 1; grid-column: 1 / -1; margin-top: 0 !important; }
      ${detail} > .top_area > .date {
        grid-row: 2; grid-column: 3; justify-self: end; align-self: center;
        margin: 0 !important; white-space: nowrap; font-size: 10px !important;
      }
      ${detail} > .btm_area > .side {
        grid-row: 2; float: none !important; width: auto !important; min-width: 0;
        margin: 0 !important; padding: 0 !important; font-size: 11px !important;
      }
      ${detail} > .btm_area > .side:first-child {
        grid-column: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      ${detail} > .btm_area > .side.fr {
        grid-column: 2; display: flex !important; gap: 7px; white-space: nowrap;
      }
      ${detail} > .btm_area > .side.fr :is(span, b) { font-size: 11px !important; margin: 0 !important; }
      ${detail}:has(> .hotdeal_table) { grid-template-columns: minmax(0, 1fr) auto; row-gap: 3px; }
      ${detail}:has(> .hotdeal_table) > .top_area > .date { grid-column: 2; }
      ${detail}:has(> .hotdeal_table) > .btm_area > .side.fr {
        grid-row: 3; grid-column: 1 / -1; justify-content: flex-start;
        flex-wrap: wrap; white-space: normal;
      }
      ${detail} > .hotdeal_table { grid-row: 4; grid-column: 1 / -1; min-width: 0; }
      ${root} .rd_hd .hotdeal_table {
        width: 100% !important; max-width: 100%; table-layout: fixed;
        margin: 10px 0 0 !important; border-collapse: collapse;
        color: var(--fm-clean-text); font-size: 12px; line-height: 1.5;
      }
      ${root} .rd_hd .hotdeal_table th, ${root} .rd_hd .hotdeal_table td {
        box-sizing: border-box; padding: 7px 8px !important;
        border-color: var(--fm-clean-line) !important; vertical-align: top;
      }
      ${root} .rd_hd .hotdeal_table th {
        width: 56px; white-space: nowrap; text-align: left;
        background: var(--fm-clean-raised) !important; color: var(--fm-clean-muted) !important;
        font-weight: 500;
      }
      ${root} .rd_hd .hotdeal_table td {
        width: auto !important; min-width: 0; background: transparent; color: var(--fm-clean-text);
      }
      ${root} .rd_hd .hotdeal_table .xe_content {
        min-width: 0; max-width: 100%; font: inherit !important;
        white-space: normal !important; overflow-wrap: anywhere; word-break: normal;
      }
      ${root} .rd_hd .hotdeal_table .hotdeal_url {
        white-space: normal !important; overflow-wrap: anywhere; word-break: normal;
        color: var(--fm-clean-accent) !important;
      }
      ${root} .rd_body { padding: 0 !important; margin-left: 0 !important; margin-right: 0 !important; }
      ${root} .rd:has(.rd_hd h1) .rd_body > article { padding-top: 12px !important; }
      ${root} .rd_body .document_address {
        margin: 0 !important; padding: 10px 12px !important;
        border-bottom: 1px solid var(--fm-clean-line) !important;
      }
      ${root} .document_address .btn_pack { background: none !important; padding: 0 !important; border: 0 !important; }
      ${root} .document_address .btn_pack button {
        background: var(--fm-clean-raised) !important; color: var(--fm-clean-muted) !important;
        border: 1px solid var(--fm-clean-line) !important; border-radius: 999px !important;
        padding: 3px 9px !important; box-shadow: none !important; text-shadow: none !important;
      }
      ${root} .rd_body article .xe_content > p:not(:has(img, picture, video, iframe)) {
        padding-left: 8px !important; padding-right: 8px !important;
      }
      ${root} body.night_mode .rd_body article .xe_content:not([style*="color" i]) {
        color: var(--fm-clean-content) !important;
      }
      ${articleImage} {
        opacity: .64 !important; transition: none !important;
      }
      ${articleImage}[data-fm-clean-bright-normal] {
        opacity: 1 !important; transition: opacity 800ms ease-out !important;
      }
      ${articleImage}:is([data-fm-clean-bright-image], [data-fm-clean-bright-pending]) {
        opacity: .64 !important; transition: none !important;
      }
      @media (prefers-reduced-motion: reduce) {
        ${articleImage}[data-fm-clean-bright-normal] {
          transition: none !important;
        }
      }
      ${root} :is(.fm_best_widget, .bd_m_lst, .bd_lst) img {
        opacity: 1 !important; transition: none !important; animation: none !important;
      }
      ${root} :is(.fdb_tag, .fdb_lst, .fdb_itm, .bd_lst, .bd_lst > li, .bd_lst td, .bd_m_lst, .bd_m_lst > li) {
        background: transparent !important; border-color: var(--fm-clean-line) !important;
        color: var(--fm-clean-text) !important; box-shadow: none !important;
      }
      ${root} :is(.bd_m_lst.zine, .fm_best_widget > ul) { margin-inline: 0 !important; padding-inline: 0 !important; }
      ${root} :is(.bd_m_lst.zine > li, .fm_best_widget li.li) { padding: 5px 8px !important; }
      ${root} .bd_m_lst.zine > li.is_tmb .tmb_wrp { float: right !important; margin: 0 0 0 12px !important; }
      ${widgetRow}:has(> a > .thumb) { padding-left: 0 !important; }
      ${widgetRow}:has(> a > .thumb):has(.pc_voted_count) { padding-left: 45px !important; }
      ${widgetRow}:has(> a > img.thumb) { padding-right: 64px !important; min-height: 44px !important; }
      ${root} .fm_best_widget img.thumb { left: auto !important; right: 0 !important; top: 0 !important; }
      ${root} .bd_m_lst.zine > li.is_tmb .tmb_wrp img { display: block; border: 0; }
      ${root} .bd_m_lst.zine > li.is_tmb .tmb_wrp img,
      ${root} .fm_best_widget img.thumb {
        width: 52px !important; height: 44px !important; object-fit: cover; border-radius: 8px;
        background: var(--fm-clean-raised) !important;
      }
      ${root} .fm_best_widget span.thumb { display: none !important; }
      ${root} :is(.bd_lst, .bd_m_lst) > li { border-bottom: 1px solid var(--fm-clean-line) !important; }
      ${root} .bd_m_lst > li .rt_area h3 {
        color: var(--fm-clean-title) !important; font-size: 13px !important; font-weight: 400 !important; line-height: 1.35 !important;
        height: auto !important;
        white-space: normal !important; text-overflow: clip !important; overflow: visible !important;
      }
      ${root} .bd_m_lst > li.notice.pop0 .rt_area h3 { font-size: 12px !important; }
      ${root} .bd_m_lst > li .rt_area h3 > a { white-space: normal !important; }
      ${root} .bd_m_lst h3 .ellipsis-target {
        display: inline !important; white-space: normal !important; overflow: visible !important;
        max-width: none !important; text-overflow: clip !important;
      }
      ${root} .bd_m_lst h3 .no strong {
        background: var(--fm-clean-soft) !important; color: var(--fm-clean-accent) !important;
        border-radius: 999px !important; font-size: 10px !important;
      }
      ${root} .bd_m_lst > li .info { margin-top: 2px !important; line-height: 1.4 !important; font-size: 10.5px !important; }
      ${root} .bd_m_lst > li .rt_area h3 > a,
      ${root} .bd_m_lst > li .rt_area h3 > a :not(.comment_count) {
        color: var(--fm-clean-title) !important; text-shadow: none !important;
      }
      ${root} .bd_m_lst .blind, ${root} .bd_m_lst .blind * {
        color: var(--fm-clean-title) !important;
      }
      ${root} .bd_m_lst > li .rt_area h3 .comment_count,
      ${root} .bd_m_lst > li .visited .comment_count {
        color: var(--fm-clean-comment) !important;
      }
      ${root} .bd_m_lst > li .rt_area h3 .no strong {
        color: var(--fm-clean-accent) !important;
      }
      ${root} .bd_m_lst > li .info,
      ${root} .bd_m_lst > li .info :is(span, b, a, i) {
        color: var(--fm-clean-muted) !important; font-size: 10.5px !important;
      }
      ${root} .bd_m_lst .mrk,
      ${root} .bd_m_lst .mrk.update,
      ${root} .bd_m_lst .mrk.pop {
        color: var(--fm-clean-accent) !important; background: var(--fm-clean-soft) !important;
        border-radius: 999px !important;
      }
      ${root} .bd_m_lst > li:is(.notice.pop1, .select) {
        background: var(--fm-clean-raised) !important;
      }
      ${root} .bd_m_lst > li .tmb_wrp {
        background: var(--fm-clean-raised) !important; border-color: var(--fm-clean-line) !important;
      }
      ${root} :is(.tl_srch, .new_lst_btn, .bd_cnb, .bd_hd) {
        background: var(--fm-clean-surface) !important; color: var(--fm-clean-text) !important;
        border-color: var(--fm-clean-line) !important; box-shadow: none !important;
      }
      ${root} :is(.tl_srch, .new_lst_btn, .bd_cnb) { border-bottom: 1px solid var(--fm-clean-line) !important; }
      ${root} .tl_srch .bd_tl :is(h1, h1 a) { color: var(--fm-clean-text) !important; }
      ${root} .new_lst_btn :is(a, a i, .view_notice),
      ${root} .bd_hd .btn_img { color: var(--fm-clean-muted) !important; text-shadow: none !important; }
      ${root} .bd_hd .btn_img {
        background: var(--fm-clean-raised) !important; border: 1px solid var(--fm-clean-line) !important;
        border-radius: 999px !important; box-shadow: none !important;
      }
      ${root} .new_lst_btn :is(.view_notice .a, .pop_border .a, .lst_btn a) {
        background-color: var(--fm-clean-raised) !important; border-color: var(--fm-clean-line) !important;
        border-radius: 999px !important;
      }
      ${root} .new_lst_btn .lst_btn li.on a {
        background: var(--fm-clean-soft) !important; color: var(--fm-clean-accent) !important;
        border-color: var(--fm-clean-line) !important; border-radius: 999px !important;
      }
      ${root} .bd_cnb ul { background: transparent !important; border: 0 !important; }
      ${root} .bd_cnb li a {
        background: var(--fm-clean-raised) !important; border: 1px solid var(--fm-clean-line) !important;
        border-radius: 999px !important; color: var(--fm-clean-text) !important;
        text-shadow: none !important;
      }
      ${root} .bd_cnb li.on a, ${root} .bd_cnb li a.on, ${root} .bd_cnb .a1.on {
        background: var(--fm-clean-soft) !important; color: var(--fm-clean-accent) !important;
      }
      ${root} .bd_cnb .a1.on::before { content: none !important; }
      ${root} .fdb_lst_ul { background: var(--fm-clean-surface) !important; }
      ${root} .rd > .fdb_lst_wrp {
        margin-top: 8px !important; padding-top: 8px !important;
        border-top: 1px solid var(--fm-clean-line) !important;
      }
      ${root} .fdb_tag {
        background: var(--fm-clean-raised) !important; border: 0 !important;
        border-bottom: 1px solid var(--fm-clean-line) !important; border-radius: 0 !important; padding: 8px 10px !important;
      }
      ${root} .fdb_itm { padding-top: 6px !important; padding-bottom: 6px !important; }
      ${root} .fdb_itm > .meta { margin-bottom: 4px !important; }
      ${root} .fdb_itm :is(.meta, .meta .date, .meta a, .meta span) {
        color: var(--fm-clean-muted) !important; font-size: 11px !important;
      }
      ${root} .fdb_itm .member_plate { color: var(--fm-clean-text) !important; font-weight: 600; }
      ${root} .fdb_itm .meta [data-fm-clean-author] {
        display: inline-flex; align-items: center; flex: none; vertical-align: middle;
        padding: 2px 5px; border-radius: 999px; background: var(--fm-clean-soft);
        color: var(--fm-clean-accent) !important; font-size: 9px !important;
        font-weight: 600; line-height: 1.3; white-space: nowrap;
      }
      ${root} .fdb_itm .comment-content { color: var(--fm-clean-content) !important; font-size: 13px !important; line-height: 1.55 !important; }
      ${root} .fdb_itm .comment-content .xe_content { font-size: inherit !important; line-height: inherit !important; }
      ${root} .fdb_itm .comment-content > .xe_content:not([style*="color" i]) { color: inherit !important; }
      ${root} .fdb_itm .meta :is(.best, .icon-hit) {
        background: var(--fm-clean-soft) !important; color: var(--fm-clean-accent) !important;
        border: 0 !important; border-radius: 999px !important;
      }
      ${commentItem} {
        display: grid !important; grid-template-columns: minmax(0, 1fr) auto;
        column-gap: 6px; align-items: center;
      }
      ${commentItem}::after { content: none !important; display: none !important; }
      ${commentItem} > .meta {
        grid-row: 1; grid-column: 1; min-width: 0; margin-bottom: 4px !important;
        display: flex !important; align-items: center; flex-wrap: wrap; gap: 3px 6px;
        overflow: visible; white-space: normal;
      }
      ${commentItem} > .meta .member_plate {
        min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      ${commentItem} > .meta .date { padding: 0 !important; font-size: 10px !important; }
      ${commentItem} > .comment-content { grid-row: 2; grid-column: 1 / -1; }
      ${commentNav} {
        grid-row: 1; grid-column: 2; position: static !important; float: none !important;
        display: flex !important; align-items: center; justify-content: flex-end; gap: 3px;
        margin: 0 0 4px !important; padding: 0 !important; line-height: 1 !important;
      }
      ${commentItem}:not(:has(> .fdb_nav > :is(.findComment, .tv_focus_go))) { grid-template-columns: minmax(0, 1fr); }
      ${commentNav}:not(:has(> :is(.findComment, .tv_focus_go))) { display: none !important; }
      ${commentNav} a:is(.findComment, .tv_focus_go) {
        position: static !important; float: none !important; top: auto !important; right: auto !important;
        display: inline-flex !important; align-items: center; justify-content: center; gap: 3px;
        height: 24px !important; width: auto !important; min-width: 30px; box-sizing: border-box !important;
        margin: 0 !important; padding: 0 6px !important; overflow: visible !important; white-space: nowrap;
        border: 1px solid var(--fm-clean-line) !important; border-radius: 999px !important;
        background: var(--fm-clean-raised) !important; color: var(--fm-clean-muted) !important;
        font: 500 10px/1 Pretendard, -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', sans-serif !important;
        text-shadow: none !important; box-shadow: none !important; text-decoration: none !important;
      }
      ${commentNav} a:is(.findComment, .tv_focus_go) i { display: none !important; }
      ${commentNav} a:is(.findComment, .tv_focus_go) span { display: inline !important; }
      ${root} .bd_lst :is(.title, .title a, .title a > span) { color: var(--fm-clean-title) !important; }
      ${root} .bd_lst td.title, ${root} .bd_lst td.title a {
        font-size: 13px !important; font-weight: 400 !important; line-height: 1.35 !important;
      }
      ${root} .bd_lst td.title a span:not(.comment_count) { color: var(--fm-clean-title) !important; }
      ${root} .bd_lst td.title .comment_count { color: var(--fm-clean-comment) !important; font-size: 12px !important; }
      ${root} .bd_lst td.title a:is(.visited, :visited),
      ${root} .bd_lst td.title a:is(.visited, :visited) span:not(.comment_count) { color: var(--fm-clean-read) !important; }
      ${root} .bd_lst td { padding-top: 5px !important; padding-bottom: 5px !important; }
      ${root} .bd_lst th {
        background: var(--fm-clean-raised) !important; color: var(--fm-clean-muted) !important;
        border-color: var(--fm-clean-line) !important;
      }
      ${root} .bd_lst tr:is(.notice, .select) { background: var(--fm-clean-raised) !important; }
      ${root} .bd_lst :is(.author, .time, .count, .category) { color: var(--fm-clean-muted) !important; font-size: 10.5px !important; }
      ${root} .bd_m_lst :is(.title, .title a, .title a > span) { color: var(--fm-clean-title) !important; }
      ${root} .bd_m_lst :is(.author, .regdate, .m_no, .category) { color: var(--fm-clean-muted) !important; }
      ${root} .bd_m_lst > li .rt_area h3 > a:is(.visited, :visited),
      ${root} .bd_m_lst > li .rt_area h3 > a:is(.visited, :visited) :not(.comment_count) {
        color: var(--fm-clean-read) !important;
      }
      ${root} .fm_best_widget {
        background: var(--fm-clean-surface) !important; color: var(--fm-clean-text) !important;
        border-color: var(--fm-clean-line) !important; padding-inline: 0 !important;
      }
      ${root} .fm_best_widget li.li {
        background: var(--fm-clean-surface) !important;
        border-color: var(--fm-clean-line) !important; margin-inline: 0 !important;
        box-sizing: border-box;
      }
      ${root} .fm_best_widget li.li:is(.on, .li_best2_pop1) {
        background: var(--fm-clean-raised) !important;
      }
      ${root} .fm_best_widget div,
      ${root} .fm_best_widget :is(.category, .regdate, .author, .voted_count, .hotdeal_info) {
        color: var(--fm-clean-muted) !important; font-size: 10.5px !important;
      }
      ${root} .fm_best_widget :is(a, a:visited, .category a, .category a:visited) {
        color: var(--fm-clean-text) !important; text-shadow: none !important;
      }
      ${root} .fm_best_widget :is(a:hover, a:focus-visible, a:active, a.on),
      ${root} .fm_best_widget .hotdeal_info .strong {
        color: var(--fm-clean-accent) !important;
      }
      ${root} .fm_best_widget .title {
        color: var(--fm-clean-title) !important; font-size: 13px !important;
        font-weight: 400 !important; line-height: 1.35 !important;
      }
      ${root} .fm_best_widget .title a,
      ${root} .fm_best_widget .title a .ellipsis-target {
        color: var(--fm-clean-title) !important;
      }
      ${root} .fm_best_widget :is(.li_visited, .li_visited .title a, .li_visited .title .ellipsis-target),
      ${root} .fm_best_widget .title a:visited,
      ${root} .fm_best_widget .title a:visited .ellipsis-target {
        color: var(--fm-clean-read) !important;
      }
      ${root} .fm_best_widget .comment_count { color: var(--fm-clean-comment) !important; }
      ${root} .m_top_hotdeal::before {
        color: var(--fm-clean-accent) !important; background: var(--fm-clean-soft) !important;
        border-color: var(--fm-clean-line) !important; border-radius: 999px !important;
      }
      ${root} .fm_best_widget li:is(.li_best2_pop1, .li_best2_hotdeal1, .li_best2_politics1) .title::before {
        color: var(--fm-clean-accent) !important; background: var(--fm-clean-soft) !important;
        border: 0 !important; border-radius: 999px !important; font-size: 11px !important;
      }
      ${popularTabs}, ${popularTabs} > .if_lst_btn, ${popularTabs} .bd_cnb,
      ${popularTabList}, ${popularTabList} > li {
        background: transparent !important; border: 0 !important; box-shadow: none !important;
      }
      ${popularTabs} .bd_cnb { padding: 3px 6px !important; }
      ${popularTabList} {
        display: flex; align-items: center; gap: 4px; height: 28px !important; min-height: 28px !important;
        padding: 0 !important; overflow: visible !important;
      }
      ${popularTabList}::after { content: none !important; }
      ${popularTabList} > li { margin: 0 !important; }
      ${popularTabList} > li > :is(a, button) {
        display: inline-flex !important; align-items: center; justify-content: center;
        box-sizing: border-box !important; width: auto !important; height: 28px !important; margin: 0 !important;
        padding: 0 11px !important; font-size: 11px !important; line-height: 1 !important;
        border: 1px solid var(--fm-clean-line) !important; border-radius: 999px !important;
        box-shadow: none !important; text-shadow: none !important; white-space: nowrap;
        background: var(--fm-clean-raised) !important; color: var(--fm-clean-muted) !important;
      }
      ${popularTabList} > li.on > :is(a, button),
      ${popularTabList} > li > :is(a, button):is(.on, [aria-current="page"], [aria-expanded="true"], [aria-pressed="true"]) {
        color: var(--fm-clean-accent) !important; background: var(--fm-clean-soft) !important;
        border-color: var(--fm-clean-accent) !important;
      }
      ${popularTabList} > li > :is(a, button):focus-visible {
        outline: 2px solid var(--fm-clean-accent); outline-offset: 2px;
      }
      ${home} .fm_best_widget { padding: 0 !important; }
      ${home} .fm_best_widget > ul { margin: 0 !important; padding: 0 !important; }
      ${home} .fm_best_widget > ul > li.li {
        margin: 0 !important; min-height: 0 !important;
        background: transparent !important; border: 0 !important;
        border-bottom: 1px solid var(--fm-clean-line) !important;
      }
      ${home} .fm_best_widget > ul > li.li > div.li {
        padding: 0 !important; min-height: 0 !important;
      }
      ${home} .fm_best_widget .title {
        margin: 0 0 2px !important; font-size: 13px !important; font-weight: 400 !important; line-height: 1.4 !important;
        display: block !important; -webkit-line-clamp: unset !important;
        height: auto !important; max-height: none !important; white-space: normal !important;
        overflow: visible !important; text-overflow: clip !important;
      }
      ${home} .fm_best_widget .title > a {
        display: inline !important; white-space: normal !important;
        overflow: visible !important; text-overflow: clip !important;
      }
      ${home} .fm_best_widget .title .ellipsis-target {
        display: inline !important; white-space: normal !important; overflow: visible !important;
        max-width: none !important; text-overflow: clip !important;
      }
      ${home} .fm_best_widget li.li_best2_politics1 .title {
        white-space: nowrap !important; overflow: hidden !important; text-overflow: ellipsis !important;
      }
      ${home} .fm_best_widget li.li_best2_politics1 .title > a,
      ${home} .fm_best_widget li.li_best2_politics1 .title .ellipsis-target {
        white-space: nowrap !important;
      }
      ${home} .fm_best_widget > ul > li.li > div.li > div {
        display: inline !important; font-size: 10.5px !important; line-height: 1.4 !important;
      }
      ${home} .fm_best_widget .category { margin-right: 5px; }
      ${home} .fm_best_widget .title::before { margin-left: 0 !important; }
      ${home} .fm_best_widget li.li_best2_politics1 .title::before {
        color: var(--fm-clean-muted) !important; background: var(--fm-clean-raised) !important;
        border: 1px solid var(--fm-clean-line) !important;
      }
      ${root} .bd_m_lst > li .rt_area h3 > a,
      ${root} .bd_m_lst > li .rt_area h3 > a :not(.comment_count),
      ${root} .bd_lst td.title a,
      ${root} .bd_lst td.title a :not(.comment_count),
      ${root} .fm_best_widget .title > a,
      ${root} .fm_best_widget .title > a :not(.comment_count) { font-weight: 400 !important; }
      ${root} .fm_best_widget .li_visited :is(.title, .title a, .title .ellipsis-target),
      ${root} .bd_m_lst > li .rt_area h3 > a.visited,
      ${root} .bd_m_lst > li .rt_area h3 > a.visited :not(.comment_count),
      ${root} .bd_lst td.title a.visited,
      ${root} .bd_lst td.title a.visited span:not(.comment_count) {
        color: var(--fm-clean-read) !important; font-weight: 400 !important;
      }
      ${root} .fm_best_widget .li_visited .comment_count,
      ${root} .fm_best_widget .title a:visited .comment_count,
      ${root} .bd_m_lst > li .rt_area h3 > a:is(.visited, :visited) .comment_count,
      ${root} .bd_lst td.title a:is(.visited, :visited) .comment_count {
        color: var(--fm-clean-read) !important; font-weight: 400 !important;
      }
      ${root} :is(.fm_best_widget .title > a, .bd_m_lst > li .rt_area h3 > a, .bd_lst td.title a)[data-fm-clean-read],
      ${root} :is(.fm_best_widget .title > a, .bd_m_lst > li .rt_area h3 > a, .bd_lst td.title a)[data-fm-clean-read] * {
        color: var(--fm-clean-read) !important; font-weight: 400 !important;
      }
      ${root} #fm_alert {
        position: fixed !important; right: 12px !important; top: auto !important; transform: none !important;
        z-index: 10000 !important;
        max-width: calc(100vw - 24px) !important;
        bottom: calc(16px + env(safe-area-inset-bottom, 0px)) !important;
        padding: 0 !important; background: transparent !important; border: 0 !important; box-shadow: none !important;
      }
      ${root} #fm_alert .fm_alert_wrap {
        width: min(280px, calc(100vw - 24px)) !important;
        padding: 0 !important; border: 0 !important; background: transparent !important;
        box-shadow: none !important;
      }
      ${toast} {
        box-sizing: border-box; border: 1px solid var(--fm-clean-line) !important;
        border-left: 2px solid var(--fm-clean-accent) !important; border-radius: 10px !important;
        background-color: var(--fm-clean-surface) !important; color: var(--fm-clean-text) !important;
        box-shadow: 0 4px 16px #0002 !important; text-shadow: none !important;
        font: 500 13px/1.45 Pretendard, -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', sans-serif !important;
      }
      ${root} #fm_alert .fm_alert {
        padding: 10px 12px !important; background-image: none !important;
      }
      ${root} #fm_alert .msg { font: inherit !important; white-space: normal !important; overflow-wrap: anywhere; }
      ${root} .notice-wrap { max-width: calc(100vw - 40px); }
      ${root} .notice-wrap .notice-item > p {
        font: inherit !important; margin: 0 !important; padding: 0 !important; border: 0 !important;
        overflow-wrap: anywhere;
      }
      ${toast} :is(.msg, p, strong), ${toast} :is(.msg, p) * {
        color: var(--fm-clean-text) !important; text-shadow: none !important;
      }
      ${root} #fm_alert .msg[data-fm-clean-alert="linked"] { font-size: 0 !important; line-height: 0 !important; }
      ${root} #fm_alert .msg [data-fm-clean-alert-hidden] { display: none !important; }
      ${root} #fm_alert .msg [data-fm-clean-alert-path]:not([data-fm-clean-alert-title]) { display: contents !important; }
      ${root} #fm_alert .msg [data-fm-clean-alert-title] {
        display: -webkit-box !important; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
        overflow: hidden; white-space: normal !important; color: var(--fm-clean-text) !important;
        font: 500 13px/1.45 Pretendard, -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', sans-serif !important;
        text-decoration: none !important; text-shadow: none !important;
      }
      ${root} #fm_alert .msg [data-fm-clean-alert-title] * { color: inherit !important; font: inherit !important; }
      ${root} .bd_faq_srch {
        background: var(--fm-clean-surface) !important; border-color: var(--fm-clean-line) !important;
        color: var(--fm-clean-text) !important;
      }
      ${root} .bd_faq_srch.m_srch {
        width: 100% !important; max-width: none !important; margin: 0 !important;
        padding: 12px !important; box-sizing: border-box !important; border: 0 !important;
        border-top: 1px solid var(--fm-clean-line) !important; border-radius: 0 !important;
      }
      ${root} .bd_faq_srch :is(.itx, .select, select, .srch_itx, .bd_btn) {
        background: var(--fm-clean-raised) !important; color: var(--fm-clean-text) !important;
        border: 1px solid var(--fm-clean-line) !important; border-radius: 10px !important;
        box-shadow: none !important;
      }
      ${root} .bd_faq_srch .bd_btn {
        background: var(--fm-clean-soft) !important; color: var(--fm-clean-accent) !important;
        border-radius: 999px !important;
      }
      ${root} #search_assist_wrapper,
      ${root} #search_assist_wrapper :is(.search_bar, .contents, .keyword_ranking, .recent_searches, .recommend_boards, .recommend_keywords) {
        background: var(--fm-clean-surface) !important; color: var(--fm-clean-text) !important;
        border-color: var(--fm-clean-line) !important;
      }
      ${root} #search_assist_wrapper :is(.title, .list, .item, .loading, .feature-disabled-footer) {
        background: var(--fm-clean-surface) !important; border-color: var(--fm-clean-line) !important;
      }
      ${root} #search_assist_wrapper :is(h2, a, button, span) { color: var(--fm-clean-text) !important; }
      ${root} #search_assist_wrapper .search_input {
        background: var(--fm-clean-raised) !important; color: var(--fm-clean-text) !important;
        border-color: var(--fm-clean-line) !important; border-radius: 10px !important;
      }
      ${root} #search_assist_wrapper .search_bar button {
        color: var(--fm-clean-accent) !important; background: var(--fm-clean-soft) !important;
        border-color: var(--fm-clean-line) !important; border-radius: 999px !important;
      }
      ${root} :is(.cmt_wrt, .simple_wrt, #re_cmt) {
        background: var(--fm-clean-surface) !important; color: var(--fm-clean-text) !important;
        border-color: var(--fm-clean-line) !important;
      }
      ${root} :is(.cmt_wrt, .simple_wrt, #re_cmt) :is(textarea, input[type="text"], input[type="search"]) {
        background: var(--fm-clean-raised) !important; color: var(--fm-clean-text) !important;
        border: 1px solid var(--fm-clean-line) !important; border-radius: 10px !important;
      }
      ${root} :is(.cmt_wrt, .simple_wrt, #re_cmt) .bd_btn {
        background: var(--fm-clean-soft) !important; color: var(--fm-clean-accent) !important;
        border: 1px solid var(--fm-clean-line) !important; border-radius: 999px !important;
        box-shadow: none !important; text-shadow: none !important;
      }
      ${root} :is(.fm_navi, .fm_navi2, .bd_pg) {
        background: var(--fm-clean-surface) !important; color: var(--fm-clean-text) !important;
        border-color: var(--fm-clean-line) !important;
      }
      ${root} body > footer .ft {
        background: var(--fm-clean-bg) !important; padding: 8px 12px !important;
      }
      ${root} body > footer :is(.cr, .crhome) {
        background: var(--fm-clean-bg) !important; color: var(--fm-clean-muted) !important;
        font-size: 12px !important;
      }
      ${root} body > footer .ft :is(li, a) {
        background: transparent !important; border: 0 !important;
        color: var(--fm-clean-muted) !important; text-shadow: none !important; font-weight: 400 !important;
        border-radius: 999px !important;
      }
      ${root} :is(.fm_navi, .fm_navi2, .bd_pg, .fdb_tag) :is(a, button, input) {
        background: transparent !important; color: var(--fm-clean-muted) !important;
        border-color: var(--fm-clean-line) !important; border-radius: 999px !important;
        box-shadow: none !important; text-shadow: none !important;
      }
      ${root} .bd_pg { border-top: 1px solid var(--fm-clean-line) !important; padding: 10px 8px !important; }
      ${root} .bd_pg :is(a, strong) {
        display: inline-flex !important; align-items: center; justify-content: center;
        min-width: 36px !important; min-height: 44px !important; height: auto !important;
        padding: 0 6px !important; box-sizing: border-box !important;
        line-height: 1.2 !important; vertical-align: middle;
      }
      ${root} .fm_navi table a {
        display: flex !important; align-items: center; justify-content: center;
        min-width: 36px !important; min-height: 44px !important;
        padding: 0 2px !important; box-sizing: border-box !important; line-height: 1.2 !important;
      }
      ${root} .fm_navi :is(.js_prev, .js_next) {
        top: 0 !important; min-width: 36px !important; min-height: 44px !important;
        padding: 0 8px !important; box-sizing: border-box !important;
        line-height: 42px !important; text-align: center;
      }
      ${root} .fm_navi2 :is(a.direction, button.move) {
        display: inline-flex !important; align-items: center; justify-content: center;
        min-height: 44px !important; box-sizing: border-box !important; line-height: 1.2 !important;
      }
      ${root} :is(.fm_navi, .bd_pg, .fdb_tag) :is(.this, .active, strong) {
        color: var(--fm-clean-accent) !important; background: var(--fm-clean-soft) !important;
        border-color: transparent !important; border-radius: 999px !important;
      }
      ${root} :is(.fm_navi, .fm_navi2, .bd_pg, .fdb_tag) :is(a:hover, a:focus-visible, button:hover) {
        color: var(--fm-clean-accent) !important; background: var(--fm-clean-soft) !important;
      }
      ${root} .fm_navi2 input[type="number"] {
        background: var(--fm-clean-raised) !important; color: var(--fm-clean-text) !important;
        border: 1px solid var(--fm-clean-line) !important; border-radius: 10px !important;
        width: 44px !important; min-height: 44px !important; height: 44px !important;
        box-sizing: border-box !important; line-height: normal !important; text-align: center !important;
      }
      ${root} :is(.cmt_wrt, .bd_srch) :is(textarea, input[type=text], input[type=search]) {
        background: var(--fm-clean-bg) !important; color: var(--fm-clean-text) !important;
        border: 1px solid var(--fm-clean-line) !important; border-radius: 10px !important;
      }
      ${root} :is(a, button, input, textarea, select):focus-visible {
        outline: 2px solid var(--fm-clean-accent) !important; outline-offset: 2px;
      }
    `;
  }

  const mobileUI = 'html[data-fm-clean-mobile="true"][data-fm-clean-enabled="true"]';
  const memberMenu = `${scope('appearance')} #popup_menu_area`;
  const style = document.createElement('style');
  style.id = 'fm-clean-style';
  style.textContent = [
    // 회원 이름 안의 장식만 숨겨 본문 이미지·댓글 이모티콘·추천 아이콘을 보존합니다.
    hideRule('icons', [
      '.member_plate img:not(.image_name)', '.member_plate .level', '.member_plate .ico',
      '.member_plate .icon',
      'img.level[src*="/modules/point/icons/"]',
      '.rd_hd img[src*="/modules/point/icons/"]', '.fdb_itm .meta img[src*="/modules/point/icons/"]'
    ]),
    // 글 추천 버튼과, 본문 아래 도구 모음 및 댓글별 도구 모음은 각각 토글합니다.
    hideRule('votes', ['.rd .fm_vote .vote', '.rd .fm_vote .use_new_voted_count']),
    // 본문과 댓글 사이의 도구 모음 전체만 접습니다. 댓글 목록·페이지 이동·입력은 별도 영역입니다.
    hideRule('footer', ['.rd > .rd_ft', '.rd > .rd_ft_nav', '.rd .m_rd_nav_side', '.rd .rd_body > .document_address']),
    hideRule('header', ['.fm-recent-visited .footer', '.fm-recent-visited .item.feature-disabled', '.bd > nav.fmkorea_navi:has(~ .main_recent)']),
    hideRule('commentActions', ['.fdb_itm .fdb_nav > :not(.findComment, .tv_focus_go)']),
    hideRule('siteFooter', ['body > footer .cr', 'body > footer .crhome', '#footer']),
    cleanAppearance(),
    `
      ${mobileUI} .fdb_lst_ul > .tv_group[data-tvgroup="best"] { display: none !important; }
      ${mobileUI} .fdb_itm > .comment-content > .xe_content.tv_txt { cursor: text !important; }
      ${mobileUI} .fdb_itm > .meta > a.icon-hit { cursor: default !important; }
      ${scope('appearance')}[data-fm-clean-boot="true"] { background: #fff !important; }
      @media (prefers-color-scheme: dark) {
        ${scope('appearance')}[data-fm-clean-boot="true"] { background: #1b1b1a !important; }
      }
      ${scope('appearance')}[data-fm-clean-boot="true"]:has(body.night_mode) { background: #1b1b1a !important; }
      /* 홈은 즐겨찾기를 CSS로, 최근 방문이 없으면 JS로 부모까지 숨깁니다. 실제 저장 링크가 있을 때만 복원합니다. */
      ${scope('header')} .main_recent .fm-recent-visited:has(.list.swiper-wrapper .item.bookmark a[href]) {
        display: block !important;
      }
      ${scope('header')} .main_recent .fm-recent-visited .list .item.bookmark { display: inline-flex !important; }
      [data-fm-clean-badge], [data-fm-clean-board] { display: none !important; }
      ${scope('count')} [data-fm-clean-title] {
        display: flex !important; align-items: flex-start; gap: 6px;
        width: 100% !important; box-sizing: border-box; clear: both; overflow-wrap: anywhere;
      }
      ${scope('count')} [data-fm-clean-title] .np_18px_span {
        flex: 1 1 auto; min-width: 0; width: auto !important;
        white-space: normal !important; overflow-wrap: anywhere;
      }
      ${scope('boardLabel')} .rd_hd .btm_area [data-fm-clean-board] {
        display: inline-block !important; flex: 0 1 auto; vertical-align: middle;
        max-width: 40%; min-width: 0; height: 18px !important; box-sizing: border-box;
        margin: 0 !important; padding: 0 6px !important;
        border: 0; border-radius: 999px; background: var(--fm-clean-soft, #fff0e7);
        color: var(--fm-clean-accent, #9a4e26) !important; text-decoration: none !important;
        overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
        font: 500 10px/18px Pretendard, -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', sans-serif !important;
        letter-spacing: 0; text-indent: 0;
      }
      ${scope('boardLabel')} .rd_hd .btm_area .side:has(> [data-fm-clean-board]) {
        display: inline-flex !important; align-items: center; gap: 5px;
        min-width: 0; max-width: 100%; vertical-align: middle;
      }
      ${scope('boardLabel')} .rd_hd .btm_area .side:has(> [data-fm-clean-board]) > .member_plate {
        min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
      }
      ${scope('count')} [data-fm-clean-badge] {
        display: inline-block !important; flex: 0 0 auto; align-self: flex-start;
        height: 22px; box-sizing: border-box; margin: 2px 0 0 auto; padding: 0 8px;
        border: 0; border-radius: 999px;
        color: var(--fm-vote-color, var(--fm-vote-neutral));
        background: var(--fm-vote-tint, var(--fm-clean-raised, #f6f5f2)); white-space: nowrap;
        font: 600 12px/22px Pretendard, -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', sans-serif;
        letter-spacing: 0; text-indent: 0;
      }
      ${scope('count')} [data-fm-clean-badge]::before { content: '★'; margin-right: 4px; font-size: 10px; }
      ${scope('count')} [data-fm-clean-original-count] { display: none !important; }
      ${mobileUI} .rd_body > [data-fm-clean-capture-notice] { display: none !important; }
      ${mobileUI} #bd_capture:has(> .rd_body > [data-fm-clean-capture-notice]) {
        background-image: none !important;
      }
      ${mobileUI} .rd_body article .xe_content > :is([data-fm-clean-inven-separator], :has(~ [data-fm-clean-inven-separator])) {
        display: none !important;
      }
      ${mobileUI} {
        --fm-vote-red: #a54e59; --fm-vote-blue: #4e6b95; --fm-vote-neutral: #6b6862;
        --fm-vote-red-tint: #f9edef; --fm-vote-blue-tint: #edf2f9;
      }
      ${mobileUI}:has(body.night_mode) {
        --fm-vote-red: #d69ba2; --fm-vote-blue: #9ab3d8; --fm-vote-neutral: #b0ada6;
        --fm-vote-red-tint: #35262a; --fm-vote-blue-tint: #252e3d;
      }
      ${mobileUI} :is([data-fm-clean-vote-sign="up"], [data-fm-clean-vote-action="up"]) {
        --fm-vote-color: var(--fm-vote-red); --fm-vote-tint: var(--fm-vote-red-tint);
      }
      ${mobileUI} :is([data-fm-clean-vote-sign="down"], [data-fm-clean-vote-action="down"]) {
        --fm-vote-color: var(--fm-vote-blue); --fm-vote-tint: var(--fm-vote-blue-tint);
      }
      ${mobileUI} .bd_m_lst .info [data-fm-clean-vote-sign] > .fa-star,
      ${mobileUI} .bd_lst td.voted[data-fm-clean-vote-sign],
      ${mobileUI} .fm_best_widget :is(.voted_count, .pc_voted_count)[data-fm-clean-vote-sign],
      ${mobileUI} .fm_best_widget .pc_voted_count[data-fm-clean-vote-sign] > .count {
        color: var(--fm-vote-color) !important;
      }
      ${mobileUI} :is([data-fm-clean-comment-stats], [data-fm-clean-article-votes]) {
        display: flex; align-items: center; gap: 4px; flex: none;
      }
      ${mobileUI} [data-fm-clean-comment-stats] {
        display: inline-flex; gap: 2px; vertical-align: middle; white-space: nowrap;
      }
      ${mobileUI} [data-fm-clean-article-votes] {
        justify-content: flex-start; clear: both; margin: 0; padding: 14px 10px 8px;
      }
      ${mobileUI} [data-fm-clean-article-score] {
        display: inline-flex; align-items: center; justify-content: center; flex: none; gap: 4px;
        min-height: 22px; margin-inline-end: 3px; padding: 0 7px; border-radius: 999px;
        color: var(--fm-vote-color, var(--fm-vote-neutral));
        background: var(--fm-vote-tint, var(--fm-clean-raised, transparent));
        font: 600 11px/1 Pretendard, -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', sans-serif;
        font-variant-numeric: tabular-nums; white-space: nowrap; cursor: default;
      }
      ${mobileUI} [data-fm-clean-article-score]::before { content: '★'; font-size: 9px; }
      ${mobileUI} button[data-fm-clean-vote-action] {
        display: inline-flex; align-items: center; justify-content: center; gap: 3px;
        min-height: 24px; min-width: 24px; box-sizing: border-box; margin: 0; padding: 0 3px;
        border: 0; border-radius: 5px; background: transparent;
        color: var(--fm-vote-color, var(--fm-vote-neutral));
        font: 600 11px/1 Pretendard, -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', sans-serif;
        font-variant-numeric: tabular-nums; white-space: nowrap; cursor: pointer; touch-action: manipulation;
      }
      ${mobileUI} [data-fm-clean-article-votes] button {
        min-height: 28px; padding: 0 7px;
        border: 1px solid var(--fm-clean-line, #8885); border-radius: 7px;
        background: var(--fm-clean-raised, transparent);
      }
      ${mobileUI} button[data-fm-clean-vote-action="up"]::before { content: '↑'; }
      ${mobileUI} button[data-fm-clean-vote-action="down"]::before { content: '↓'; }
      ${mobileUI} [data-fm-clean-comment-stats] button[data-fm-clean-vote-action][aria-pressed] {
        gap: 1px; font-weight: 400;
      }
      ${mobileUI} [data-fm-clean-comment-stats] button[aria-pressed]:not([data-fm-clean-vote-counted]) {
        --fm-vote-color: var(--fm-vote-neutral);
        --fm-vote-tint: var(--fm-clean-raised, #80808022);
      }
      ${mobileUI} button[data-fm-clean-vote-action="delete"] {
        --fm-vote-tint: var(--fm-vote-red-tint);
      }
      ${mobileUI} button[data-fm-clean-vote-action="delete"]:is(:hover, :focus-visible) { color: var(--fm-vote-red); }
      ${mobileUI} [data-fm-clean-article-votes] button[data-fm-clean-vote-action]:is(:hover, :active, [aria-pressed="true"]),
      ${mobileUI} [data-fm-clean-comment-stats] button[data-fm-clean-vote-action]:active {
        background: var(--fm-vote-tint, var(--fm-clean-raised, transparent));
      }
      ${mobileUI} [data-fm-clean-comment-stats] button[aria-pressed="true"] {
        background: var(--fm-vote-tint);
      }
      ${mobileUI} [data-fm-clean-article-votes] button[data-fm-clean-vote-action][aria-pressed="true"] {
        border-color: var(--fm-vote-color);
      }
      ${mobileUI} button[data-fm-clean-vote-action]:focus-visible {
        outline: 2px solid var(--fm-vote-color, var(--fm-vote-neutral)) !important; outline-offset: 1px;
      }
      ${mobileUI} button[data-fm-clean-vote-action]:disabled { opacity: .55; cursor: default; }
      html[data-fm-clean-mobile="true"][data-fm-clean-enabled="true"] [data-fm-clean-media-collapsed] {
        height: auto !important; min-height: 0 !important;
      }
      html[data-fm-clean-mobile="true"][data-fm-clean-enabled="true"] [data-fm-clean-media-hidden] {
        display: none !important;
      }
      [data-fm-clean-media-placeholder] { display: none !important; }
      html[data-fm-clean-mobile="true"][data-fm-clean-enabled="true"] [data-fm-clean-media-placeholder] {
        display: inline-flex !important; align-items: center; justify-content: center; gap: 8px;
        max-width: 100%; min-height: 40px; box-sizing: border-box;
        margin: 4px 6px 8px 0 !important; padding: 6px 12px 6px 7px !important;
        border: 1px solid var(--fm-clean-line, #e7e4de) !important; border-radius: 13px;
        background: var(--fm-clean-raised, #faf9f7) !important; color: var(--fm-clean-text, #1c1b19) !important;
        font: 500 12px/1.3 Pretendard, -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', sans-serif !important;
        vertical-align: middle; text-align: left; text-decoration: none !important;
        box-shadow: none; cursor: pointer; touch-action: manipulation;
        transition: background-color 160ms ease, border-color 160ms ease;
      }
      [data-fm-clean-media-placeholder] [data-fm-clean-media-icon] {
        display: inline-flex; flex: 0 0 26px; align-items: center; justify-content: center;
        width: 26px; height: 26px; border-radius: 9px;
        background: var(--fm-clean-soft, #fff0e7); color: var(--fm-clean-accent, #9a4e26);
      }
      [data-fm-clean-media-placeholder] svg { display: block; width: 16px; height: 16px; }
      html[data-fm-clean-mobile="true"][data-fm-clean-enabled="true"] [data-fm-clean-media-placeholder]:is(:hover, :active) {
        background: var(--fm-clean-soft, #fff0e7) !important; border-color: var(--fm-clean-accent, #9a4e26) !important;
      }
      [data-fm-clean-media-placeholder]:focus-visible {
        outline: 2px solid var(--fm-clean-accent, #9a4e26); outline-offset: 2px;
      }
      @media (prefers-reduced-motion: reduce) {
        [data-fm-clean-media-placeholder] { transition: none !important; }
      }
      [data-fm-clean-media-notice] { display: none !important; }
      html[data-fm-clean-mobile="true"][data-fm-clean-enabled="true"] [data-fm-clean-media-notice] {
        display: block !important; width: 100%; box-sizing: border-box;
        margin: 8px 0 12px !important; padding: 10px 12px !important;
        min-height: 44px; border: 1px solid var(--fm-clean-line, #e7e4de);
        border-left: 3px solid var(--fm-clean-accent, #9a4e26); border-radius: 12px;
        background: var(--fm-clean-soft, #fff0e7); color: var(--fm-clean-accent, #9a4e26);
        font: 500 12px/1.5 Pretendard, -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', sans-serif;
        text-align: left; cursor: pointer; touch-action: manipulation;
      }
      [data-fm-clean-media-notice]:focus-visible {
        outline: 2px solid var(--fm-clean-accent, #9a4e26); outline-offset: 2px;
      }
      ${scope('commentComposer')} details[data-fm-clean-comment-composer] {
        margin: 8px 10px; border: 1px solid var(--fm-clean-line, #8885); border-radius: 10px;
        color: inherit; font: 500 13px/1.5 Pretendard, -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', sans-serif;
      }
      ${scope('commentComposer')} details[data-fm-clean-comment-composer] > summary {
        display: flex; align-items: center; justify-content: space-between; list-style: none;
        min-height: 36px; padding: 7px 10px; box-sizing: border-box; cursor: pointer;
      }
      ${scope('commentComposer')} details[data-fm-clean-comment-composer] > summary::-webkit-details-marker { display: none; }
      ${scope('commentComposer')} details[data-fm-clean-comment-composer] > summary::after {
        content: ''; width: 6px; height: 6px; margin: 0 3px 3px 10px;
        border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: rotate(45deg);
      }
      ${scope('commentComposer')} details[data-fm-clean-comment-composer][open] > summary::after { transform: rotate(225deg); }
      ${scope('commentComposer')} details[data-fm-clean-comment-composer] > summary:focus-visible {
        outline: 2px solid var(--fm-clean-accent, #9a4e26); outline-offset: 2px;
      }
      ${scope('commentComposer')} details[data-fm-clean-comment-composer] > .cmt_editor {
        /* 모바일 사이트의 하단 여백은 absolute로 배치된 등록 버튼 자리입니다. */
        margin: 0 !important; padding-inline: 10px !important;
      }
      html[data-fm-clean-mobile="true"][data-fm-clean-enabled="true"] body::after {
        content: '' !important; display: block !important; clear: both;
        height: var(--fm-clean-bottom-space, 0px);
        pointer-events: none;
      }
      ${mobileUI} #popup_menu_area ul {
        padding: 4px 6px !important;
      }
      ${mobileUI} #popup_menu_area li {
        margin-bottom: 0 !important;
      }
      ${mobileUI} #popup_menu_area li a {
        display: flex !important; align-items: center; box-sizing: border-box;
        min-height: 44px; padding: 10px 12px 10px 25px !important;
        line-height: 1.4 !important; touch-action: manipulation;
      }
      /* 메뉴 위치와 원본 링크는 사이트가 관리합니다. */
      ${memberMenu} {
        min-width: min(160px, calc(100vw - 24px)); max-width: min(240px, calc(100vw - 24px));
        box-sizing: border-box; padding: 0 !important; border: 1px solid var(--fm-clean-line) !important;
        border-radius: 14px !important; background: var(--fm-clean-surface) !important;
        box-shadow: 0 2px 4px #0001, 0 10px 28px #0003 !important;
      }
      ${memberMenu} ul {
        margin: 0 !important; padding: 5px !important;
        border: 0 !important; background: transparent !important; list-style: none;
      }
      ${memberMenu} li {
        padding: 0 !important; border: 0 !important; border-radius: 9px !important;
        background-color: transparent !important; background-position: 10px center !important;
        background-size: 16px !important; background-repeat: no-repeat !important; white-space: normal !important;
      }
      ${memberMenu} li + li { margin-top: 2px !important; }
      ${memberMenu} li:is(:hover, :focus-within) { background-color: var(--fm-clean-soft) !important; }
      ${memberMenu} li a {
        padding: 9px 12px 9px 35px !important; border-radius: inherit;
        color: var(--fm-clean-text) !important; background: transparent !important;
        text-decoration: none !important; overflow-wrap: anywhere;
        font: 500 13px/1.4 Pretendard, -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', sans-serif !important;
      }
      ${memberMenu} li a:is(:hover, :focus-visible) { color: var(--fm-clean-accent) !important; }
      ${memberMenu} li a:focus-visible { outline-offset: -2px; }
      #${HOST_ID} {
        all: initial !important; display: block !important; position: fixed !important;
        --fm-control-edge: max(132px, env(safe-area-inset-left, 0px));
        --fm-menu-left: max(12px, env(safe-area-inset-left, 0px));
        --fm-menu-right: max(12px, env(safe-area-inset-right, 0px));
        inset: 0 !important;
        z-index: 2147483647 !important; pointer-events: none !important;
      }
      #${HOST_ID}[data-side="right"] {
        --fm-control-edge: max(132px, env(safe-area-inset-right, 0px));
      }
    `
  ].join('\n');
  const styleText = style.textContent;

  const LIST_IMAGE_SELECTOR = '.fm_best_widget img, .bd_m_lst img, .bd_lst img';
  const LAZY_IMAGE_SELECTOR = `${LIST_IMAGE_SELECTOR}, .rd_body article .xe_content img[data-original], .rd_body article .xe_content img[data-src]`;
  const MEDIA_PLAYER_SELECTOR = '.auto_media_wrapper, .mejs__container, .video-js, video-js, .fluid_video_wrapper';
  const X_POST_FALLBACK = 'blockquote:is(.twitter-tweet, .twitter-video), .fm-twitter-tweet:not(a), .fm-twitter-oembed';
  const X_POST_WIDGET = '.twitter-tweet-rendered, .twitter-video-rendered, twitter-widget, iframe[id^="twitter-widget-"]';
  const X_POST_SELECTOR = `${X_POST_FALLBACK}, ${X_POST_WIDGET}`;
  const X_WIDGET_SCRIPT = 'script[src*="//platform.x.com/widgets.js"], script[src*="//platform.twitter.com/widgets.js"]';
  const listImages = { observer: null, tracked: new Set(), listening: false };
  const brightImages = {
    sources: new WeakMap(), cache: new Map(), visible: new WeakSet(), tracked: new Set(),
    observer: null, listening: false, active: false
  };

  function imageNearViewport(image, margin) {
    if (!image.isConnected || !image.getClientRects().length || image.closest(`[${AD_STATE_ATTRIBUTE}]`)) return false;
    const rect = image.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom >= -margin && rect.top <= window.innerHeight + margin &&
      rect.right >= -margin && rect.left <= window.innerWidth + margin && getComputedStyle(image).visibility !== 'hidden';
  }

  function loadListImage(image) {
    if (document.hidden || !settings.enabled || document.documentElement.getAttribute('data-fm-clean-mobile') !== 'true' ||
        !imageNearViewport(image, 360)) return false;
    if (image.loading !== 'eager') image.loading = 'eager';
    const source = image.getAttribute('data-original') || image.getAttribute('data-src');
    if (source && image.getAttribute('src') !== source) try {
      const url = new URL(source, location.href);
      if (/^https?:$/.test(url.protocol) || /^data:image\//i.test(source)) image.setAttribute('src', source);
    } catch (error) { /* 유효한 이미지 주소만 앞당겨 불러옵니다. */ }
    listImages.observer?.unobserve(image);
    listImages.tracked.delete(image);
    return true;
  }

  function syncListImages() {
    if (!settings.enabled || document.documentElement.getAttribute('data-fm-clean-mobile') !== 'true') {
      listImages.observer?.disconnect();
      listImages.tracked.clear();
      return;
    }
    if (!listImages.listening) {
      listImages.listening = true;
      if (window.IntersectionObserver) listImages.observer = new IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) if (isIntersecting) loadListImage(target);
      }, { rootMargin: '360px 0px' });
      window.addEventListener('pagehide', () => {
        listImages.observer?.disconnect();
        listImages.tracked.clear();
      });
    }
    for (const image of listImages.tracked) if (!image.isConnected || !image.matches(LAZY_IMAGE_SELECTOR)) {
      listImages.observer?.unobserve(image);
      listImages.tracked.delete(image);
    }
    document.querySelectorAll(LAZY_IMAGE_SELECTOR).forEach(image => {
      if (image.matches(LIST_IMAGE_SELECTOR)) {
        image.removeAttribute('data-fm-clean-bright-image');
        image.removeAttribute('data-fm-clean-bright-pending');
        image.removeAttribute('data-fm-clean-bright-normal');
      }
      const source = image.getAttribute('data-original') || image.getAttribute('data-src');
      if (image.complete && image.naturalWidth > 0 && (!source || image.getAttribute('src') === source)) return;
      if (loadListImage(image)) return;
      if (image.loading !== 'lazy') image.loading = 'lazy';
      if (!listImages.tracked.has(image)) {
        listImages.tracked.add(image);
        listImages.observer?.observe(image);
      }
    });
  }

  function brightImageModeActive() {
    return settings.dimArticleImages && settings.enabled && settings.appearance && document.body?.classList.contains('night_mode') &&
      document.documentElement.getAttribute('data-fm-clean-mobile') === 'true';
  }

  const MAX_BRIGHT_IMAGE_PIXELS = 4_000_000;

  function sampleImageBrightness(image) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    try {
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) return null;
      context.drawImage(image, 0, 0, 32, 32);
      const pixels = context.getImageData(0, 0, 32, 32).data;
      let white = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const low = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
        const high = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
        if (pixels[i + 3] >= 230 && low >= 220 && high - low <= 30) white++;
      }
      return white / (32 * 32) >= .5;
    } catch (error) { return null; }
    finally { canvas.width = canvas.height = 0; }
  }

  function rememberImageBrightness(url, value) {
    brightImages.cache.set(url, value);
    while (brightImages.cache.size > 64) brightImages.cache.delete(brightImages.cache.keys().next().value);
    return value;
  }

  function inspectBrightImage(image, url) {
    // 큰 원본과 CORS 없이 로드한 외부 사진은 캔버스에 그리지 않습니다.
    if (image.naturalWidth * image.naturalHeight > MAX_BRIGHT_IMAGE_PIXELS) return true;
    if (image.crossOrigin === null) {
      const source = new URL(url, location.href);
      if (/^https?:$/.test(source.protocol) && source.origin !== location.origin) return true;
    }
    if (brightImages.cache.has(url)) {
      const value = brightImages.cache.get(url);
      brightImages.cache.delete(url);
      brightImages.cache.set(url, value);
      return value;
    }
    return rememberImageBrightness(url, sampleImageBrightness(image) ?? true);
  }

  function classifyBrightImage(image) {
    if (!brightImageModeActive() || document.hidden || !image.complete || !image.naturalWidth) return;
    const url = image.currentSrc || image.src;
    if (!url || brightImages.sources.get(image)?.url === url || !imageNearViewport(image, 0)) return;
    const source = { url };
    brightImages.sources.set(image, source);
    const bright = image.naturalWidth >= 64 && image.naturalHeight >= 64 && inspectBrightImage(image, url);
    image.toggleAttribute('data-fm-clean-bright-image', bright);
    image.removeAttribute('data-fm-clean-bright-pending');
    image.removeAttribute('data-fm-clean-bright-normal');
    if (bright) return;
    // 초기의 낮은 밝기를 한 프레임 그린 뒤 일반 사진만 부드럽게 밝힙니다.
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      if (brightImageModeActive() && image.isConnected && brightImages.sources.get(image) === source &&
          (image.currentSrc || image.src) === url) image.setAttribute('data-fm-clean-bright-normal', '');
    }));
  }

  function syncBrightImages() {
    if (!brightImageModeActive()) {
      if (!brightImages.active) return;
      brightImages.observer?.disconnect();
      for (const image of brightImages.tracked) {
        image.removeAttribute('data-fm-clean-bright-image');
        image.removeAttribute('data-fm-clean-bright-pending');
        image.removeAttribute('data-fm-clean-bright-normal');
      }
      brightImages.tracked.clear();
      brightImages.sources = new WeakMap();
      brightImages.visible = new WeakSet();
      brightImages.active = false;
      return;
    }
    brightImages.active = true;
    if (!brightImages.listening) {
      brightImages.listening = true;
      if (window.IntersectionObserver) {
        brightImages.observer = new IntersectionObserver(entries => {
          for (const { target, isIntersecting } of entries) {
            if (isIntersecting) {
              brightImages.visible.add(target);
              classifyBrightImage(target);
            } else brightImages.visible.delete(target);
          }
        });
      }
      document.addEventListener('load', event => {
        const image = event.target;
        if (image instanceof HTMLImageElement && image.matches(BRIGHT_IMAGE_SELECTOR) &&
            (!brightImages.observer || brightImages.visible.has(image))) classifyBrightImage(image);
      }, true);
    }
    for (const image of brightImages.tracked) {
      if (image.isConnected && image.matches(BRIGHT_IMAGE_SELECTOR)) continue;
      brightImages.observer?.unobserve(image);
      brightImages.tracked.delete(image);
      brightImages.sources.delete(image);
      brightImages.visible.delete(image);
      image.removeAttribute('data-fm-clean-bright-image');
      image.removeAttribute('data-fm-clean-bright-pending');
      image.removeAttribute('data-fm-clean-bright-normal');
    }
    document.querySelectorAll(BRIGHT_IMAGE_SELECTOR).forEach(image => {
      if (brightImages.sources.get(image)?.url !== (image.currentSrc || image.src)) {
        brightImages.sources.delete(image);
        image.removeAttribute('data-fm-clean-bright-image');
        image.removeAttribute('data-fm-clean-bright-normal');
      }
      if (!brightImages.tracked.has(image)) {
        brightImages.tracked.add(image);
        brightImages.observer?.observe(image);
      }
      if (!brightImages.observer || brightImages.visible.has(image)) classifyBrightImage(image);
    });
  }

  function isVideoFrame(frame) {
    return ['src', 'data-src'].some(attribute => {
      const source = frame.getAttribute(attribute);
      if (!source) return false;
      try {
        const url = new URL(source, location.href);
        return /^https?:$/.test(url.protocol) && /^(?:(?:www\.|m\.)?(?:youtube\.com|youtube-nocookie\.com|youtu\.be|dailymotion\.com|streamable\.com|tv\.naver\.com)|geo\.dailymotion\.com|serviceapi\.nmv\.naver\.com|player\.vimeo\.com|(?:clips|player)\.twitch\.tv|(?:vod|play)\.afreecatv\.com|(?:vod|play)\.sooplive\.co\.kr|chzzk\.naver\.com)$/i.test(url.hostname);
      } catch (error) { return false; }
    });
  }

  function isXPostFrame(frame) {
    return ['src', 'data-src'].some(attribute => {
      const source = frame.getAttribute(attribute);
      if (!source) return false;
      try {
        const url = new URL(source, location.href);
        return /^https?:$/.test(url.protocol) && /^platform\.(?:x|twitter)\.com$/i.test(url.hostname) &&
          /^\/embed\/(?:tweet|index)\.html$/i.test(url.pathname);
      } catch (error) { return false; }
    });
  }

  function xPostTarget(embed, root) {
    let target = embed;
    for (let parent = embed.parentElement; parent && parent !== root; parent = parent.parentElement) {
      if (parent.matches(X_POST_SELECTOR)) target = parent;
    }
    const wrapper = target.parentElement;
    if (!wrapper || wrapper === root || wrapper.localName !== 'div') return target;
    // X는 로딩용 인용 바로 앞에 위젯을 먼저 삽입한 뒤 인용을 제거합니다.
    const isFallback = target.matches(X_POST_FALLBACK);
    const sibling = isFallback ? target.previousElementSibling : target.nextElementSibling;
    const samePost = sibling && (isFallback
      ? sibling.matches(X_POST_WIDGET) || (sibling.localName === 'iframe' && isXPostFrame(sibling))
      : sibling.matches(X_POST_FALLBACK));
    const standalone = Array.from(wrapper.childNodes).every(node => node === target || (samePost && node === sibling) ||
      node.nodeType === Node.COMMENT_NODE ||
      (node.nodeType === Node.TEXT_NODE && !node.textContent.trim()) ||
      (node instanceof Element && node.matches(X_WIDGET_SCRIPT)));
    return standalone ? wrapper : target;
  }

  function detailMediaTarget(media, root) {
    let target = media;
    for (let parent = media.parentElement; parent && parent !== root; parent = parent.parentElement) {
      if (parent.matches(MEDIA_PLAYER_SELECTOR)) target = parent;
    }
    return target;
  }

  function mediaSpaceTargets(root, mediaTargets) {
    const targets = new Set(mediaTargets);
    const empty = node => {
      if (targets.has(node) || node.nodeType === Node.COMMENT_NODE) return true;
      if (node.nodeType === Node.TEXT_NODE) return !node.textContent.replace(/[\s\u200b]/g, '');
      if (!(node instanceof Element)) return false;
      if (node.hasAttribute('data-fm-clean-media-placeholder')) return true;
      if (node.localName === 'br') return true;
      return node.matches('div, p, span, figure, a') && Array.from(node.childNodes).every(empty);
    };
    for (const media of mediaTargets) {
      let box = media;
      while (box.parentElement && box.parentElement !== root &&
          box.parentElement.matches('div, p, span, figure, a') &&
          Array.from(box.parentElement.childNodes).every(empty)) {
        box = box.parentElement;
        targets.add(box);
      }
      // 영상 앞뒤의 빈 문단·줄바꿈도 접고, 글이나 링크가 나오면 멈춥니다.
      for (const direction of ['previousSibling', 'nextSibling']) {
        for (let sibling = box[direction]; sibling && empty(sibling); sibling = sibling[direction]) {
          if (sibling instanceof Element && !sibling.hasAttribute('data-fm-clean-media-placeholder')) targets.add(sibling);
        }
      }
    }
    return targets;
  }

  function isContentImage(image, root, state) {
    // 설문 막대·테두리는 본문 사진이 아닌 결과 표시용 UI입니다.
    if (image.closest(`${MEDIA_PLAYER_SELECTOR}, ${X_POST_SELECTOR}, .mejs__poster, .mejs__controls, .poll_table, noscript, template, [${AD_STATE_ATTRIBUTE}]`)) return false;
    for (let node = image; node && node !== root; node = node.parentElement) {
      const display = state.hidden.get(node)?.value ?? node.style.getPropertyValue('display');
      if (node.hidden || display === 'none') return false;
    }
    const width = Number(image.getAttribute('width'));
    const height = Number(image.getAttribute('height'));
    return !(!state.resources.has(image) && width > 0 && width <= 2 && height > 0 && height <= 2 &&
      !image.hasAttribute('data-original') && !image.hasAttribute('data-src') && !image.hasAttribute('srcset'));
  }

  function syncMediaHidden(root, state, targets) {
    for (const [element, saved] of state.hidden) {
      if (targets.has(element) && root.contains(element)) continue;
      if (saved.value) element.style.setProperty('display', saved.value, saved.priority);
      else element.style.removeProperty('display');
      element.removeAttribute('data-fm-clean-media-hidden');
      state.hidden.delete(element);
    }
    for (const element of targets) {
      const value = element.style.getPropertyValue('display');
      const priority = element.style.getPropertyPriority('display');
      if (!state.hidden.has(element) || value !== 'none' || priority !== 'important') {
        state.hidden.set(element, { value, priority });
      }
      if (value !== 'none' || priority !== 'important') element.style.setProperty('display', 'none', 'important');
      element.setAttribute('data-fm-clean-media-hidden', '');
    }
  }

  function prepareDetailImages(root, state, images) {
    if (brightImageModeActive()) images.forEach(image => {
      if (!(image instanceof HTMLImageElement)) return;
      if (!image.matches(BRIGHT_IMAGE_SELECTOR) || !isContentImage(image, root, state)) return;
      image.setAttribute('data-fm-clean-bright-pending', '');
      brightImages.sources.delete(image);
      image.removeAttribute('data-fm-clean-bright-normal');
      classifyBrightImage(image);
    });
  }

  function isSilentVideo(media) {
    // 음소거한 유음 영상과 사이트가 무음으로 분류한 영상을 구분합니다.
    return media instanceof HTMLVideoElement && media.matches('.video-without-sound') && !media.matches('.video-with-sound');
  }

  function syncMediaPlaceholders(root, state, units, spaces) {
    const keys = new Set(units.map(unit => unit.key));
    for (const [key, item] of state.placeholders) {
      if (keys.has(key)) continue;
      item.button.remove();
      state.placeholders.delete(key);
    }
    const groups = new Map();
    for (const unit of units) {
      let item = state.placeholders.get(unit.key);
      if (!item) {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('data-fm-clean-media-placeholder', unit.kind);
        const shape = unit.kind === 'image'
          ? '<rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m4 17 5-5 4 4 3-3 5 5"/>'
          : '<rect x="3" y="3" width="18" height="18" rx="5"/><path d="m10 8 6 4-6 4Z"/>';
        const icon = unit.kind === 'x' ? 'X' : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${shape}</svg>`;
        const label = { image: '이미지 보기', video: '동영상 보기', x: 'X 게시물 보기' }[unit.kind];
        button.innerHTML = `<span data-fm-clean-media-icon aria-hidden="true">${icon}</span><span>${label}</span>`;
        item = { button, unit };
        button.addEventListener('click', event => {
          event.preventDefault();
          event.stopPropagation();
          if (detailMedia.get(root) !== state || !button.isConnected) return;
          const sources = new Set(item.unit.sources);
          sources.forEach(media => { state.revealedItems.add(media); restoreMediaResources(state, media); });
          prepareDetailImages(root, state, item.unit.sources);
          for (const [slot, frame] of state.frames) {
            if (!sources.has(frame)) continue;
            slot.replaceWith(frame);
            state.frames.delete(slot);
          }
          syncDetailMedia();
          for (const media of sources) if (isSilentVideo(media)) {
            try { media.play()?.catch(() => {}); } catch (error) { /* 재생이 제한되면 원래 플레이어 버튼을 사용합니다. */ }
          }
          scheduleRefresh();
        });
        state.placeholders.set(unit.key, item);
      }
      item.unit = unit;
      let anchor = unit.target;
      for (let parent = anchor.parentElement; parent && parent !== root; parent = parent.parentElement) {
        if (spaces.has(parent)) anchor = parent;
      }
      // 사진 링크·picture 내부에 버튼이 들어가지 않게 하고 원래 콘텐츠는 그대로 둡니다.
      const link = anchor.closest('a');
      if (link && root.contains(link)) anchor = link;
      if (!groups.has(anchor)) groups.set(anchor, []);
      groups.get(anchor).push(item);
    }
    for (const [anchor, items] of groups) {
      items.sort((a, b) => a.unit.target.compareDocumentPosition(b.unit.target) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
      let next = anchor;
      for (const item of items.reverse()) {
        if (item.button.nextSibling !== next) next.before(item.button);
        next = item.button;
      }
    }
  }

  function suspendMediaResources(media, state) {
    if (media instanceof HTMLVideoElement) {
      // MediaElement는 초기화 때 source 주소와 poster를 읽습니다. 제거하거나
      // load()로 초기화하면 source-not-found 오류 상태가 남을 수 있습니다.
      let saved = state.resources.get(media);
      if (!saved) { saved = new Map(); state.resources.set(media, saved); }
      if (!saved.has('preload')) saved.set('preload', media.getAttribute('preload'));
      if (media.preload !== 'none') media.preload = 'none';
      return;
    }
    const elements = [media];
    if (media.parentElement?.matches('picture')) elements.push(...media.parentElement.querySelectorAll('source'));
    for (const element of elements) {
      let saved = state.resources.get(element);
      if (!saved) { saved = new Map(); state.resources.set(element, saved); }
      for (const attribute of ['src', 'srcset', 'sizes', 'data-original', 'data-src', 'data-srcset']) {
        const value = element.getAttribute(attribute);
        if (value === null) continue;
        saved.set(attribute, value);
        element.removeAttribute(attribute);
      }
    }
  }

  function restoreMediaResources(state, media = null) {
    const elements = media ? new Set([media, ...media.querySelectorAll('source'),
      ...(media.parentElement?.matches('picture') ? media.parentElement.querySelectorAll('source') : [])]) : null;
    for (const [element, saved] of state.resources) {
      if (elements && !elements.has(element)) continue;
      for (const [attribute, value] of saved) {
        if (value === null) element.removeAttribute(attribute);
        else element.setAttribute(attribute, value);
      }
      state.resources.delete(element);
    }
  }

  function restoreDetailMedia(root, state) {
    const images = Array.from(state.resources.keys()).filter(media => media instanceof HTMLImageElement && root.contains(media));
    restoreMediaResources(state);
    prepareDetailImages(root, state, images);
    root.removeAttribute('data-fm-clean-media-collapsed');
    syncMediaHidden(root, state, new Set());
    for (const { button } of state.placeholders.values()) button.remove();
    state.placeholders.clear();
    for (const [slot, frame] of state.frames) slot.replaceWith(frame);
    state.frames.clear();
    for (const [video, saved] of state.videos) {
      video.removeEventListener('play', saved.stop);
    }
    state.videos.clear();
  }

  function syncManualVideos() {
    const active = settings.enabled && document.documentElement.getAttribute('data-fm-clean-mobile') === 'true';
    const videos = new Set(active ? Array.from(document.querySelectorAll('.rd:has(.rd_hd h1) .rd_body article video')).filter(video => !isSilentVideo(video)) : []);
    for (const [video, saved] of manualVideos) {
      if (videos.has(video)) continue;
      for (const [attribute, value] of saved) {
        if (value === null) video.removeAttribute(attribute);
        else video.setAttribute(attribute, value);
      }
      manualVideos.delete(video);
    }
    for (const video of videos) {
      if (!manualVideos.has(video)) {
        manualVideos.set(video, new Map(['autoplay', 'data-autoplay'].map(attribute => [attribute, video.getAttribute(attribute)])));
        try { if (!video.paused) video.pause(); } catch (error) { /* 초기 자동 재생만 중지합니다. */ }
      }
      video.removeAttribute('autoplay');
      // 소리 있는 영상은 사이트의 자동 재생도 막고 실제 재생 버튼을 사용합니다.
      if (video.getAttribute('data-autoplay') !== 'false') video.setAttribute('data-autoplay', 'false');
    }
  }

  function syncMediaNotice(root, state, available, hidden = {}) {
    const labels = { image: '이미지', video: '동영상', x: 'X 게시물' };
    const label = Object.keys(labels).filter(kind => available[kind]).map(kind => labels[kind]).join('·');
    if (!label) {
      state.notice?.remove();
      state.notice = null;
      return;
    }
    if (!state.notice) {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('data-fm-clean-media-notice', '');
      button.addEventListener('click', () => {
        state.expanded = root.hasAttribute('data-fm-clean-media-collapsed');
        state.revealedItems = new WeakSet();
        syncDetailMedia();
        scheduleRefresh();
      });
      state.notice = button;
    }
    const counts = Object.keys(labels).filter(kind => hidden[kind])
      .map(kind => `${kind === 'video' ? '비디오' : labels[kind]} ${hidden[kind]}개`).join(' · ');
    const text = counts ? `${label} 전체 보기 (${counts})` : `${label} 전체 가리기`;
    if (state.notice.textContent !== text) state.notice.textContent = text;
    if (root.previousSibling !== state.notice) root.before(state.notice);
  }

  function hasCopiedInvenLink(section, matchesDestination) {
    for (const link of section.querySelectorAll('a[href]')) {
      try {
        const url = new URL(link.href);
        // 펨코가 외부 주소를 안내 링크로 바꾼 뒤에도 원문 구조를 식별합니다.
        const destination = url.origin === 'https://link.fmkorea.org' && url.pathname === '/link.php'
          ? new URL(url.searchParams.get('url')) : url;
        if (destination.protocol === 'https:' && matchesDestination(destination)) return true;
      } catch (error) { /* 잘못된 링크 주소는 건너뜁니다. */ }
    }
    return false;
  }

  function syncCopiedInvenChrome(root) {
    const nav = root.firstElementChild;
    const hasInvenNav = nav?.localName === 'ul' && hasCopiedInvenLink(nav, url =>
      url.hostname === 'www.inven.co.kr' && url.pathname.startsWith('/best/'));
    const sections = hasInvenNav ? Array.from(root.children) : [];
    const separator = sections.find(section => section.matches('h3') && section.textContent.trim() === '본문 페이지');
    const header = separator?.nextElementSibling;
    const isCopiedPage = header?.matches('div:has(> h2)') &&
      sections.slice(0, sections.indexOf(separator)).map(section => section.localName).join(' ') === 'ul h2 div h3 ul div' &&
      hasCopiedInvenLink(header, url => url.hostname === 'm.inven.co.kr' &&
        url.pathname.startsWith('/board/') && url.hash === '#articleComment');
    const previous = root.querySelector(':scope > [data-fm-clean-inven-separator]');
    if (previous && (!isCopiedPage || previous !== separator)) previous.removeAttribute('data-fm-clean-inven-separator');
    if (isCopiedPage) separator.setAttribute('data-fm-clean-inven-separator', '');
  }

  function syncDetailMedia() {
    syncManualVideos();
    const active = settings.enabled &&
      document.documentElement.getAttribute('data-fm-clean-mobile') === 'true';
    const roots = new Set(active ? Array.from(document.querySelectorAll('.rd:has(.rd_hd h1) .rd_body article'))
      .filter(article => !article.parentElement.closest('article'))
      .map(article => article.querySelector('.xe_content') || article) : []);
    for (const [root, state] of detailMedia) {
      if (roots.has(root)) continue;
      restoreDetailMedia(root, state);
      state.notice?.remove();
      detailMedia.delete(root);
    }
    for (const root of roots) {
      syncCopiedInvenChrome(root);
      const id = root.closest('.rd').getAttribute('data-docsrl') || compactDetailLink() || '';
      let state = detailMedia.get(root);
      if (state && state.id !== id) {
        restoreDetailMedia(root, state);
        state.notice?.remove();
        state = null;
      }
      if (!state) {
        state = { id, showByDefault: settings.showMedia, expanded: null, revealedItems: new WeakSet(), notice: null,
          frames: new Map(), videos: new Map(), hidden: new Map(), placeholders: new Map(), resources: new Map() };
        detailMedia.set(root, state);
      }
      if (state.showByDefault !== settings.showMedia) {
        state.showByDefault = settings.showMedia;
        state.expanded = null;
        state.revealedItems = new WeakSet();
      }
      const expanded = state.expanded ?? state.showByDefault;
      if (expanded && state.hidden.size) restoreDetailMedia(root, state);
      for (const element of state.resources.keys()) if (!root.contains(element)) state.resources.delete(element);

      // 영상 iframe은 DOM에서 분리해 숨긴 상태의 소리와 자동 재생을 중단합니다.
      for (const [slot, frame] of state.frames) {
        if (root.contains(slot)) continue;
        slot.replaceWith(frame);
        state.frames.delete(slot);
      }
      const imageNodes = Array.from(root.querySelectorAll('img'));
      const videoNodes = Array.from(root.querySelectorAll('video'));
      const xPosts = new Set(Array.from(root.querySelectorAll(X_POST_SELECTOR), embed => xPostTarget(embed, root)));
      const frameNodes = Array.from(root.querySelectorAll('iframe')).filter(frame => {
        if (!isXPostFrame(frame)) return isVideoFrame(frame);
        xPosts.add(xPostTarget(frame, root));
        return false;
      });
      const hasVideos = Boolean(videoNodes.length || frameNodes.length || state.frames.size);
      const hasX = xPosts.size > 0;
      const contentImage = image => isContentImage(image, root, state);
      if (expanded) {
        syncMediaNotice(root, state, { image: imageNodes.some(contentImage), video: hasVideos, x: hasX });
        continue;
      }

      frameNodes.forEach(frame => {
        if (state.revealedItems.has(frame)) return;
        const slot = document.createElement('template');
        slot.setAttribute('data-fm-clean-media-frame', '');
        frame.replaceWith(slot);
        slot.content.appendChild(frame);
        state.frames.set(slot, frame);
      });
      const allImages = imageNodes.filter(contentImage);
      const contentImages = allImages.filter(image => !state.revealedItems.has(image));
      const images = contentImages.length;
      const videos = videoNodes.filter(video => !state.revealedItems.has(video));
      const videoUnits = new Map();
      const addVideo = (target, media, key = target) => {
        if (!videoUnits.has(target)) videoUnits.set(target, { key, target, kind: 'video', sources: [] });
        videoUnits.get(target).sources.push(media);
      };
      videos.forEach(video => addVideo(detailMediaTarget(video, root), video));
      for (const [slot, frame] of state.frames) {
        const target = detailMediaTarget(slot, root);
        addVideo(target, frame, target === slot ? frame : target);
      }
      const videoCount = videoUnits.size;
      const imageUnits = contentImages.map(image => ({ key: image,
        target: image.closest('picture') || image, kind: 'image', sources: [image] }));
      const xUnits = Array.from(xPosts).filter(post => !state.revealedItems.has(post))
        .map(post => ({ key: post, target: post, kind: 'x', sources: [post] }));
      const units = [...imageUnits, ...videoUnits.values(), ...xUnits];
      root.toggleAttribute('data-fm-clean-media-collapsed', units.length > 0);
      const spaces = mediaSpaceTargets(root, new Set([...contentImages, ...units.map(unit => unit.target)]));
      syncMediaPlaceholders(root, state, units, spaces);
      syncMediaHidden(root, state, new Set([...contentImages, ...videos, ...spaces]));
      const hiddenVideos = new Set(videos);
      for (const [video, saved] of state.videos) {
        if (root.contains(video) && hiddenVideos.has(video)) continue;
        video.removeEventListener('play', saved.stop);
        state.videos.delete(video);
      }
      contentImages.forEach(image => suspendMediaResources(image, state));
      videos.forEach(video => {
        if (!state.videos.has(video)) {
          const stop = () => { if (root.hasAttribute('data-fm-clean-media-collapsed')) video.pause(); };
          state.videos.set(video, { stop });
          video.addEventListener('play', stop);
        }
        video.autoplay = false;
        suspendMediaResources(video, state);
        // muted/volume 변경은 사이트의 저장된 음향 설정까지 덮으므로 일시정지만 합니다.
        try { if (!video.paused) video.pause(); } catch (error) { /* 로드 전 영상도 계속 숨깁니다. */ }
      });
      syncMediaNotice(root, state, { image: allImages.length > 0, video: hasVideos, x: hasX },
        { image: images, video: videoCount, x: xUnits.length });
    }
  }

  const voteButtonSources = new WeakMap();
  const voteActionOrder = ['up', 'down', 'delete'];

  function syncVoteButton(group, action, source, text, label, pressed = null) {
    let button = group.querySelector(`[data-fm-clean-vote-action="${action}"]`);
    if (!source || source.closest('[hidden], [aria-hidden="true"]')) {
      button?.remove();
      return;
    }
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('data-fm-clean-vote-action', action);
      button.addEventListener('click', () => {
        const original = voteButtonSources.get(button);
        if (original?.isConnected) original.click();
      });
      const order = voteActionOrder.indexOf(action);
      const next = Array.from(group.children).find(item =>
        voteActionOrder.indexOf(item.getAttribute('data-fm-clean-vote-action')) > order);
      group.insertBefore(button, next || null);
    }
    voteButtonSources.set(button, source);
    button.disabled = !source.matches('a, button, label') || source.matches(':disabled, [aria-disabled="true"]');
    if (button.textContent !== text) button.textContent = text;
    button.setAttribute('aria-label', label);
    if (pressed !== null) button.setAttribute('aria-pressed', String(pressed));
    return button;
  }

  function syncCommentActions() {
    const active = settings.enabled && settings.commentActions &&
      document.documentElement.getAttribute('data-fm-clean-mobile') === 'true';
    if (!active) {
      document.querySelectorAll('[data-fm-clean-comment-stats]').forEach(stats => stats.remove());
      return;
    }
    document.querySelectorAll('.fdb_itm').forEach(item => {
      const meta = item.querySelector(':scope > .meta');
      const nav = item.querySelector(':scope > .fdb_nav');
      if (!meta) return;
      const vote = nav?.querySelector('.vote');
      const votedCount = vote?.querySelector('.voted_count');
      const blamedCount = vote?.querySelector('.blamed_count');
      const up = votedCount?.closest('a, button') || vote?.querySelector('a[title="추천"], a[onclick*="fm_vote_comment("]') || votedCount;
      const down = blamedCount?.closest('a, button') || vote?.querySelector('a[title="비추천"], a[onclick*="fm_vote_comment2("]') || blamedCount;
      const remove = nav?.querySelector(':is(a, button)[onclick*="deleteComment("], a[href*="act=dispBoardDeleteComment"], :is(a, button)[title="삭제"]');
      let stats = meta.querySelector(':scope > [data-fm-clean-comment-stats]');
      if (!up && !down && !remove) { stats?.remove(); return; }
      if (!stats) {
        stats = document.createElement('span');
        stats.setAttribute('data-fm-clean-comment-stats', '');
        stats.setAttribute('role', 'group');
        stats.setAttribute('aria-label', '댓글 도구');
        meta.appendChild(stats);
      }
      const upCount = readCount(votedCount) ?? '0';
      const downCount = readCount(blamedCount) ?? (blamedCount?.textContent.trim() === '-' ? '–' : '0');
      const upButton = syncVoteButton(stats, 'up', up, upCount, `댓글 추천 ${upCount}`, Boolean(vote?.classList.contains('my_vote_up')));
      const downButton = syncVoteButton(stats, 'down', down, downCount, `댓글 비추천 ${downCount}`, Boolean(vote?.classList.contains('my_vote_down')));
      upButton?.toggleAttribute('data-fm-clean-vote-counted', Number(upCount.replaceAll(',', '')) > 0);
      downButton?.toggleAttribute('data-fm-clean-vote-counted', Number(downCount.replaceAll(',', '')) > 0);
      syncVoteButton(stats, 'delete', remove, '삭제', '내 댓글 삭제');
      if (!stats.firstChild) stats.remove();
    });
  }

  function syncArticleVotes() {
    const active = settings.enabled && (settings.votes || settings.footer) &&
      document.documentElement.getAttribute('data-fm-clean-mobile') === 'true';
    if (!active) {
      document.querySelectorAll('[data-fm-clean-article-votes]').forEach(group => group.remove());
      return;
    }
    document.querySelectorAll('.rd').forEach(article => {
      const body = article.querySelector('.rd_body');
      if (!body) return;
      const vote = article.querySelector('.fm_vote');
      const up = vote?.querySelector('a.vote_label, :is(a, button, label)[onclick*="fm_vote("]');
      const down = vote?.querySelector('a.vote3, :is(a, button, label):is([onclick*="fm_vote2("], [onclick*="fm_vote3("])');
      let group = body.querySelector(':scope > [data-fm-clean-article-votes]');
      if (!up && !down) { group?.remove(); return; }
      if (!group) {
        group = document.createElement('div');
        group.setAttribute('data-fm-clean-article-votes', '');
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', '게시글 추천·비추천');
        body.appendChild(group);
      }
      syncVoteButton(group, 'up', up, '추천', '게시글 추천', vote.classList.contains('my_vote_up'));
      syncVoteButton(group, 'down', down, '비추천', '게시글 비추천', vote.classList.contains('my_vote_down'));
      if (!group.querySelector('button')) group.remove();
    });
  }

  function syncCommentAuthors() {
    const active = settings.enabled && settings.appearance &&
      document.documentElement.getAttribute('data-fm-clean-mobile') === 'true';
    document.querySelectorAll('.fdb_itm').forEach(item => {
      const name = item.querySelector(':scope > .meta .member_plate');
      const author = active && name && item.querySelector(':scope > .comment-content.document_writer');
      const badge = item.querySelector('[data-fm-clean-author]');
      if (!author) { badge?.remove(); return; }
      if (badge) return;
      const label = document.createElement('span');
      label.setAttribute('data-fm-clean-author', '');
      label.textContent = '작성자';
      name.after(label);
    });
  }

  function readDocumentId(href) {
    if (!href) return null;
    try {
      const url = new URL(href, MAIN_URL);
      if (!/^https?:$/.test(url.protocol) || !/^(?:m\.|www\.)?fmkorea\.com$/i.test(url.hostname)) return null;
      const queryId = url.searchParams.get('document_srl');
      if (queryId !== null) return /^[1-9]\d{0,19}$/.test(queryId) ? queryId : null;
      return url.pathname.match(/^\/(?:[A-Za-z_][A-Za-z0-9_-]*\/)?([1-9]\d{0,19})\/?$/)?.[1] || null;
    } catch (error) { return null; }
  }

  function readHistoryEntries(saved, now) {
    const entries = new Map();
    if (saved?.version !== 1 || !Array.isArray(saved.entries)) return entries;
    for (const entry of saved.entries) {
      if (!Array.isArray(entry) || entry.length !== 2) continue;
      const [id, timestamp] = entry;
      if (typeof id !== 'string' || !/^[1-9]\d{0,19}$/.test(id) ||
          typeof timestamp !== 'number' || !Number.isFinite(timestamp) ||
          timestamp > now || now - timestamp >= READ_HISTORY_AGE) continue;
      if (timestamp > (entries.get(id) || 0)) entries.set(id, timestamp);
    }
    return entries;
  }

  function loadReadHistory(now) {
    try { return readHistoryEntries(GM_getValue(READ_HISTORY_KEY, {}), now); }
    catch (error) { return new Map(); }
  }

  function saveReadHistory(now) {
    // 다른 탭이 저장한 글도 합치며, 개수로 자르지 않고 지난 7일 기록을 유지합니다.
    const merged = loadReadHistory(now);
    for (const [id, timestamp] of readHistory) {
      if (timestamp <= now && now - timestamp < READ_HISTORY_AGE && timestamp > (merged.get(id) || 0)) {
        merged.set(id, timestamp);
      }
    }
    readHistory = merged;
    try { GM_setValue(READ_HISTORY_KEY, { version: 1, entries: Array.from(merged) }); }
    catch (error) { /* 저장이 막혀도 현재 화면의 읽음 표시와 글 읽기는 유지합니다. */ }
  }

  function syncReadHistory() {
    const active = settings.enabled && settings.readHistory &&
      document.documentElement.getAttribute('data-fm-clean-mobile') === 'true';
    if (!active) {
      document.querySelectorAll('[data-fm-clean-read]').forEach(link => link.removeAttribute('data-fm-clean-read'));
      recordedReadId = null;
      return;
    }
    const now = Date.now();
    if (!readHistory) readHistory = loadReadHistory(now);
    if (!readHistoryListening) {
      readHistoryListening = true;
      window.addEventListener('pageshow', event => {
        if (!event.persisted) return;
        readHistory = null;
        recordedReadId = null;
        scheduleRefresh();
      });
      try {
        if (typeof GM_addValueChangeListener === 'function') GM_addValueChangeListener(READ_HISTORY_KEY,
          (_key, _old, saved, remote) => {
            if (!remote) return;
            const updatedAt = Date.now();
            const incoming = readHistoryEntries(saved, updatedAt);
            const missing = Array.from(readHistory || []).some(([id, timestamp]) => timestamp <= updatedAt &&
              updatedAt - timestamp < READ_HISTORY_AGE && timestamp > (incoming.get(id) || 0));
            if (missing && saved?.version === 1) saveReadHistory(updatedAt);
            else readHistory = incoming;
            scheduleRefresh();
          });
      } catch (error) { /* 원격 변경 알림이 없으면 다음 글 저장 때 최신 기록을 합칩니다. */ }
    }
    const detailId = readDocumentId(compactDetailLink());
    if (detailId && detailId !== recordedReadId) {
      recordedReadId = detailId;
      readHistory.set(detailId, now);
      saveReadHistory(now);
    } else if (!detailId) recordedReadId = null;
    // 사이트의 읽음 클래스를 가져오거나 덮어쓰지 않아 목록을 볼 때마다 보관 기한이 늘어나지 않습니다.
    document.querySelectorAll(`${READ_LINK_SELECTOR}, a[data-fm-clean-read]`).forEach(link => {
      const id = readDocumentId(link.getAttribute('href'));
      const timestamp = readHistory.get(id);
      const read = link.matches(READ_LINK_SELECTOR) && timestamp !== undefined &&
        timestamp <= now && now - timestamp < READ_HISTORY_AGE;
      if (read && link.getAttribute('data-fm-clean-read') !== id) link.setAttribute('data-fm-clean-read', id);
      else if (!read && link.hasAttribute('data-fm-clean-read')) link.removeAttribute('data-fm-clean-read');
    });
  }

  const readingState = {
    host: null, bar: null, title: null, voteCount: null, progress: null, fill: null, percent: null,
    heading: null, end: null, frame: 0, resizeObserver: null, body: null
  };

  function scheduleReadingProgress() {
    if (!readingState.frame) readingState.frame = window.requestAnimationFrame(updateReadingProgress);
  }

  function updateReadingProgress() {
    readingState.frame = 0;
    const { bar, heading, progress, fill, percent } = readingState;
    if (!bar) return;
    const active = settings.enabled && settings.readingHeader && heading?.isConnected &&
      document.documentElement.getAttribute('data-fm-clean-mobile') === 'true';
    const wasHidden = bar.hidden;
    bar.hidden = !active || heading.getBoundingClientRect().bottom > 0;
    if (bar.hidden) {
      bar.removeAttribute('data-ready');
      return;
    }
    if (wasHidden) bar.removeAttribute('data-ready');
    // 댓글 끝이 화면 상단에 도달하면 100%이며, 댓글 영역이 없으면 본문 끝을 기준으로 합니다.
    const end = readingState.end?.isConnected ? readingState.end : heading;
    const endY = window.scrollY + end.getBoundingClientRect().bottom;
    const range = Math.max(0, endY);
    const value = range ? Math.round(Math.min(1, Math.max(0, window.scrollY / range)) * 1000) / 10 : 100;
    if (progress.value !== value) progress.value = value;
    const scale = `scaleX(${value / 100})`;
    if (fill.style.transform !== scale) fill.style.transform = scale;
    const label = `${Math.round(value)}%`;
    if (percent.textContent !== label) percent.textContent = label;
    if (wasHidden) window.requestAnimationFrame(() => {
      if (!bar.hidden) bar.setAttribute('data-ready', '');
    });
  }

  function syncReadingHeader() {
    const active = settings.enabled && settings.readingHeader && document.body &&
      document.documentElement.getAttribute('data-fm-clean-mobile') === 'true';
    const heading = active ? document.querySelector('.rd .rd_hd h1') : null;
    readingState.heading = heading;
    const article = heading?.closest('.rd');
    readingState.end = article?.querySelector('.fdb_lst_wrp') || article?.querySelector('.fdb_lst') ||
      article?.closest('.bd')?.querySelector('.fdb_lst_wrp, .fdb_lst') ||
      article?.querySelector('.rd_body article') || article?.querySelector('.rd_body') || heading;
    if (!heading) {
      if (readingState.bar) readingState.bar.hidden = true;
      return;
    }
    if (!readingState.host) {
      const host = document.createElement('div');
      host.id = 'fm-clean-reading-header';
      const shadow = host.attachShadow({ mode: 'open' });
      shadow.innerHTML = `
        <style>
          :host {
            all: initial !important; display: block !important; position: fixed !important;
            top: 0 !important; left: 0 !important; right: 0 !important;
            z-index: 2147483646 !important; pointer-events: none !important;
            --reader-surface: var(--fm-clean-surface, #fff);
            --reader-title: var(--fm-clean-title, #1c1b19);
            --reader-muted: var(--fm-clean-muted, #6b6862);
            --reader-line: var(--fm-clean-line, #e7e4de);
            --reader-accent: var(--fm-clean-accent, #9a4e26);
          }
          :host([data-night]) {
            --reader-surface: var(--fm-clean-surface, #1b1b1a);
            --reader-title: var(--fm-clean-title, #dad7d1);
            --reader-muted: var(--fm-clean-muted, #b0ada6);
            --reader-line: var(--fm-clean-line, #2f2e2b);
            --reader-accent: var(--fm-clean-accent, #f0b58f);
          }
          [hidden] { display: none !important; }
          .bar { background: var(--reader-surface); border-bottom: 1px solid var(--reader-line); }
          .row {
            display: flex; align-items: center; gap: 6px; padding: 9px 10px 8px 12px;
            padding-top: calc(9px + env(safe-area-inset-top, 0px));
            font-family: Pretendard, -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', sans-serif;
          }
          .title {
            flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
            pointer-events: auto; cursor: pointer; touch-action: manipulation; text-align: left;
            border: 0; padding: 0; background: transparent; font-family: inherit;
            color: var(--reader-title); font-size: 12px; font-weight: 600; line-height: 1.5;
          }
          .title:focus-visible { outline: 2px solid var(--reader-accent); outline-offset: 2px; }
          .vote-count {
            display: inline-flex; align-items: center; flex: none; gap: 3px; padding: 2px 6px;
            border-radius: 999px; color: var(--reader-muted); background: var(--fm-clean-raised, transparent);
            font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums;
          }
          .vote-count::before { content: '★'; font-size: 9px; }
          .vote-count[data-fm-clean-vote-sign="up"] { color: var(--fm-vote-red); background: var(--fm-vote-red-tint); }
          .vote-count[data-fm-clean-vote-sign="down"] { color: var(--fm-vote-blue); background: var(--fm-vote-blue-tint); }
          .percent {
            display: grid; justify-items: end; flex: none;
            color: var(--reader-muted); font-size: 10px; font-variant-numeric: tabular-nums;
          }
          .percent::before, .percent-value { grid-area: 1 / 1; }
          .percent::before { content: '100%'; visibility: hidden; }
          progress {
            position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; border: 0;
            overflow: hidden; clip: rect(0, 0, 0, 0); clip-path: inset(50%);
          }
          .track { height: 3px; overflow: hidden; background: var(--reader-line); }
          .fill {
            display: block; width: 100%; height: 100%; background: var(--reader-accent);
            transform: scaleX(0); transform-origin: left center;
            transition: transform 200ms cubic-bezier(.22, .61, .36, 1);
          }
          .bar:not([data-ready]) .fill { transition: none; }
          @media (prefers-reduced-motion: reduce) { .fill { transition: none; } }
        </style>
        <div class="bar" hidden>
          <div class="row">
            <button class="title" type="button"></button>
            <span class="vote-count" role="img" hidden></span>
            <span class="percent" aria-hidden="true"><span class="percent-value">0%</span></span>
          </div>
          <progress max="100" value="0" aria-label="화면 상단 기준 댓글 끝까지의 스크롤 진행률"></progress>
          <div class="track" aria-hidden="true"><span class="fill"></span></div>
        </div>
      `;
      readingState.host = host;
      readingState.bar = shadow.querySelector('.bar');
      readingState.title = shadow.querySelector('.title');
      readingState.voteCount = shadow.querySelector('.vote-count');
      readingState.progress = shadow.querySelector('progress');
      readingState.fill = shadow.querySelector('.fill');
      readingState.percent = shadow.querySelector('.percent-value');
      readingState.title.addEventListener('click', () => {
        window.scrollTo({ top: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      });
      window.addEventListener('scroll', scheduleReadingProgress, { passive: true });
      window.addEventListener('resize', scheduleReadingProgress, { passive: true });
      if (window.ResizeObserver) readingState.resizeObserver = new ResizeObserver(scheduleReadingProgress);
    }
    if (!readingState.host.isConnected) document.body.appendChild(readingState.host);
    readingState.host.toggleAttribute('data-night', document.body.classList.contains('night_mode'));
    const original = heading.querySelector('.np_18px_span');
    const text = (original ? original.textContent : Array.from(heading.childNodes)
      .filter(node => !(node instanceof Element && node.matches('[data-fm-clean-board], [data-fm-clean-badge]')))
      .map(node => node.textContent).join('')).replace(/\s+/g, ' ').trim();
    if (!text) {
      readingState.heading = null;
      readingState.bar.hidden = true;
      return;
    }
    if (readingState.title.textContent !== text) {
      readingState.title.textContent = text;
      readingState.title.title = `${text} · 맨 위로 이동`;
      readingState.title.setAttribute('aria-label', `${text} · 맨 위로 이동`);
    }
    if (readingState.body !== document.body) {
      readingState.resizeObserver?.disconnect();
      readingState.resizeObserver?.observe(document.body);
      readingState.body = document.body;
    }
    scheduleReadingProgress();
  }

  function syncReadingVoteCount() {
    const { heading, voteCount } = readingState;
    if (!voteCount) return;
    const count = settings.count && heading?.querySelector('[data-fm-clean-badge]')?.textContent;
    voteCount.hidden = !count;
    if (!count) return;
    updateVoteCountBadge(voteCount, count);
  }

  function mountLauncherNavigation() {
    const dragSlop = 16;
    let gesture = null;
    let clickUntil = 0;
    let suppressNextClick = false;
    const active = () => settings.enabled &&
      document.documentElement.getAttribute('data-fm-clean-mobile') === 'true';
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const direction = (dx, dy) => {
      if (dx >= 20 && dx > Math.abs(dy) * 1.2) return 'reload';
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 32) return null;
      if (Math.abs(dy) > Math.abs(dx) * 1.2) return dy < 0 ? 'top' : 'bottom';
      return -dx > Math.abs(dy) * 1.2 ? 'comments' : null;
    };
    const reset = () => {
      const pointer = gesture?.id;
      gesture = null;
      launcher.removeAttribute('data-dragging');
      launcher.removeAttribute('data-ready');
      launcher.style.removeProperty('transform');
      if (pointer !== undefined && launcher.hasPointerCapture(pointer)) launcher.releasePointerCapture(pointer);
    };
    const suppressClick = () => {
      clickUntil = performance.now() + 500;
      suppressNextClick = true;
      window.clearTimeout(launcherClickTimer);
      launcherClickTimer = null;
    };
    const navigate = destination => {
      if (!active()) return;
      if (destination === 'reload') { window.location.reload(); return; }
      let top = 0;
      if (destination === 'bottom') {
        top = document.scrollingElement.scrollHeight;
        const article = document.querySelector('.rd:has(.rd_hd h1)');
        if (article) {
          const board = article.closest('.bd') || document;
          const afterArticle = element => !article.contains(element) &&
            !element.closest('.xe_content, .fm_best_widget') &&
            Boolean(article.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) &&
            element.getBoundingClientRect().height > 0 && getComputedStyle(element).visibility !== 'hidden';
          const list = Array.from(board.querySelectorAll('.bd_lst_wrp')).find(afterArticle) ||
            Array.from(board.querySelectorAll('.bd_m_lst, .bd_lst')).find(afterArticle);
          if (list) {
            const headerHeight = readingState.bar && !readingState.bar.hidden ? readingState.bar.getBoundingClientRect().height : 0;
            const listTop = window.scrollY + list.getBoundingClientRect().top - Math.max(56, headerHeight + 8);
            if (listTop > window.scrollY + 2) top = listTop;
          }
        }
      } else if (destination === 'comments') {
        const article = document.querySelector('.rd:has(.rd_hd h1)');
        if (!article) return;
        const board = article.closest('.bd') || document;
        const comments = board.querySelector('.fdb_lst_wrp') || board.querySelector('#comment, .fdb_lst, .cmt_editor');
        if (!comments) return;
        const headerHeight = readingState.bar && !readingState.bar.hidden ? readingState.bar.getBoundingClientRect().height : 0;
        top = window.scrollY + comments.getBoundingClientRect().top - Math.max(56, headerHeight + 8);
      }
      window.scrollTo({ top: Math.max(0, top), behavior: reducedMotion.matches ? 'auto' : 'smooth' });
    };
    launcher.addEventListener('pointerdown', event => {
      if (gesture || !event.isPrimary || event.button !== 0) { reset(); return; }
      if (!active() || !panel.hidden) return;
      suppressNextClick = false;
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, dragged: false };
      launcher.setPointerCapture(event.pointerId);
    });
    launcher.addEventListener('pointermove', event => {
      if (gesture?.id !== event.pointerId) return;
      if (!active()) { reset(); return; }
      const dx = event.clientX - gesture.x;
      const dy = event.clientY - gesture.y;
      if (Math.hypot(dx, dy) >= dragSlop) gesture.dragged = true;
      if (!gesture.dragged) return;
      suppressClick();
      launcher.setAttribute('data-dragging', '');
      const destination = direction(dx, dy);
      launcher.toggleAttribute('data-ready', Boolean(destination &&
        (destination !== 'comments' || document.querySelector('.rd .rd_hd h1'))));
      if (!reducedMotion.matches) {
        const moveX = Math.max(-40, Math.min(40, dx * .45));
        launcher.style.transform = `translate3d(${moveX}px, ${Math.max(-40, Math.min(40, dy * .45))}px, 0)`;
      }
    });
    launcher.addEventListener('pointerup', event => {
      if (gesture?.id !== event.pointerId) return;
      const dx = event.clientX - gesture.x;
      const dy = event.clientY - gesture.y;
      const dragged = gesture.dragged || Math.hypot(dx, dy) >= dragSlop;
      const destination = dragged ? direction(dx, dy) : null;
      if (dragged) suppressClick();
      reset();
      if (destination) navigate(destination);
    });
    launcher.addEventListener('pointercancel', event => {
      if (gesture?.id !== event.pointerId) return;
      if (gesture.dragged) suppressClick();
      reset();
    });
    launcher.addEventListener('lostpointercapture', event => {
      if (gesture?.id !== event.pointerId || launcher.hasPointerCapture(event.pointerId)) return;
      if (gesture.dragged) suppressClick();
      reset();
    });
    launcher.addEventListener('click', event => {
      if (!event.detail || !suppressNextClick || performance.now() >= clickUntil) return;
      suppressNextClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
    launcher.addEventListener('keydown', event => { if (event.key === 'Escape') reset(); });
    window.addEventListener('pagehide', reset);
    let viewportWidth = window.innerWidth;
    window.addEventListener('resize', () => {
      if (window.innerWidth !== viewportWidth) { viewportWidth = window.innerWidth; reset(); }
    }, { passive: true });
    document.addEventListener('visibilitychange', () => { if (document.hidden) reset(); });
  }

  const swipeBackState = { host: null, reset: null };

  function syncSwipeBack() {
    const enabled = () => settings.enabled && settings.swipeBack && document.body &&
      document.documentElement.getAttribute('data-fm-clean-mobile') === 'true';
    const zoomed = () => (window.visualViewport?.scale || 1) > 1.01;
    if (!enabled()) {
      swipeBackState.reset?.();
      return;
    }
    if (swipeBackState.host) {
      if (!swipeBackState.host.isConnected) document.body.appendChild(swipeBackState.host);
      swipeBackState.host.toggleAttribute('data-night', document.body.classList.contains('night_mode'));
      return;
    }
    const host = document.createElement('div');
    host.id = 'fm-clean-swipe-back';
    host.setAttribute('aria-hidden', 'true');
    host.toggleAttribute('data-night', document.body.classList.contains('night_mode'));
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host {
          all: initial !important; position: fixed !important; inset: 0 !important;
          z-index: 2147483645 !important; pointer-events: none !important;
          --swipe-surface: var(--fm-clean-surface, #fff);
          --swipe-line: var(--fm-clean-line, #e7e4de);
          --swipe-accent: var(--fm-clean-accent, #9a4e26);
          --swipe-soft: var(--fm-clean-soft, #fff0e7);
        }
        :host([data-night]) {
          --swipe-surface: var(--fm-clean-surface, #1b1b1a);
          --swipe-line: var(--fm-clean-line, #2f2e2b);
          --swipe-accent: var(--fm-clean-accent, #f0b58f);
          --swipe-soft: var(--fm-clean-soft, #3b2a23);
        }
        .cue {
          position: absolute; left: 12px; top: 50%; width: 44px; height: 44px;
          display: grid; place-items: center; box-sizing: border-box; border-radius: 50%;
          border: 1px solid var(--swipe-line); background: var(--swipe-surface);
          color: var(--swipe-accent); box-shadow: 0 4px 16px #0002;
          opacity: 0; transform: translate3d(-64px, 0, 0) scale(.9);
        }
        .cue[data-ready] { background: var(--swipe-soft); border-color: var(--swipe-accent); }
        @media (prefers-reduced-motion: reduce) { .cue { transition: none !important; } }
      </style>
      <div class="cue"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m12 5-7 7 7 7M5 12h14"/></svg></div>
    `;
    const cue = shadow.querySelector('.cue');
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let gesture = null;
    let frame = 0;
    let backTimer = 0;
    let clickUntil = 0;
    let clickTarget = null;
    const reset = () => {
      window.clearTimeout(backTimer);
      window.cancelAnimationFrame(frame);
      backTimer = 0; frame = 0; gesture = null; clickTarget = null; clickUntil = 0;
      cue.style.transition = 'none';
      cue.style.opacity = '0';
      cue.style.transform = 'translate3d(-64px, 0, 0) scale(.9)';
      cue.removeAttribute('data-ready');
    };
    const paint = () => {
      frame = 0;
      if (!gesture?.claimed) return;
      const ratio = Math.min(1, Math.max(0, gesture.dx / gesture.threshold));
      cue.style.opacity = String(Math.min(1, Math.max(0, gesture.dx / 32)));
      cue.style.transform = reducedMotion.matches ? 'none' :
        `translate3d(${-64 + Math.min(100, Math.max(0, gesture.dx) * .65)}px, 0, 0) scale(${.9 + ratio * .1})`;
      cue.toggleAttribute('data-ready', ratio === 1);
    };
    const settle = commit => {
      const claimed = gesture?.claimed;
      const target = gesture?.target;
      window.cancelAnimationFrame(frame);
      frame = 0; gesture = null;
      if (!claimed) return;
      clickUntil = performance.now() + 450;
      clickTarget = target;
      cue.style.transition = 'transform 180ms cubic-bezier(.22,.61,.36,1), opacity 180ms ease-out';
      cue.style.transform = reducedMotion.matches ? 'none' :
        `translate3d(${commit ? 62 : -64}px, 0, 0) scale(${commit ? 1.04 : .9})`;
      cue.style.opacity = '0';
      if (commit) backTimer = window.setTimeout(() => {
        if (enabled() && !zoomed() && history.length > 1) history.back();
        // 동일 문서의 history 항목이나 이동이 취소된 경우에도 다시 사용할 수 있습니다.
        backTimer = window.setTimeout(reset, 700);
      }, reducedMotion.matches ? 0 : 150);
    };
    const ignoredTarget = event => event.composedPath().some(element => {
      if (!(element instanceof Element)) return false;
      if (element.matches(`#${HOST_ID}, #fm-clean-reading-header, nav, #gnb, .fm-recent-visited,
        input, textarea, select, button, summary, video, audio, iframe, canvas,
        [contenteditable]:not([contenteditable="false"]), [role="slider"], a[download],
        .swiper, .swiper-container, .swiper-wrapper, .slick-slider, [data-fm-clean-swipe-ignore]`)) return true;
      return element !== document.body && element !== document.documentElement &&
        element.scrollWidth > element.clientWidth + 4 && /auto|scroll/.test(getComputedStyle(element).overflowX) &&
        (element.scrollLeft > 2 || getComputedStyle(element).direction === 'rtl');
    });
    document.addEventListener('touchstart', event => {
      clickTarget = null;
      if (zoomed()) { reset(); return; }
      if (event.touches.length !== 1) { settle(false); return; }
      if (!enabled() || backTimer || history.length < 2 || document.hidden ||
        (panel && !panel.hidden) || document.querySelector('dialog[open], [aria-modal="true"]') ||
        window.getSelection()?.isCollapsed === false || ignoredTarget(event)) return;
      const touch = event.touches[0];
      // 가장자리 제스처는 브라우저에 맡기고 화면 가운데에서 시작한 동작만 처리합니다.
      if (touch.clientX < 32 || touch.clientX > window.innerWidth - 48 ||
        touch.clientY < 48 || touch.clientY > window.innerHeight - 40) return;
      gesture = { id: touch.identifier, x: touch.clientX, y: touch.clientY,
        target: event.target.closest?.('a') || event.target,
        scrollY: window.scrollY, start: performance.now(), dx: 0, dy: 0, claimed: false,
        threshold: Math.min(88, Math.max(64, window.innerWidth * .2), window.innerWidth - touch.clientX - 12) };
    }, { passive: true, capture: true });
    document.addEventListener('touchmove', event => {
      if (!gesture) return;
      if (zoomed()) { reset(); return; }
      const touch = Array.from(event.touches).find(item => item.identifier === gesture.id);
      if (!enabled() || event.touches.length !== 1 || !touch) { settle(false); return; }
      gesture.dx = touch.clientX - gesture.x;
      gesture.dy = touch.clientY - gesture.y;
      const dx = gesture.dx;
      const dy = Math.abs(gesture.dy);
      if (!event.cancelable) {
        if (gesture.claimed || Math.abs(window.scrollY - gesture.scrollY) > 12) settle(false);
        return;
      }
      if (!gesture.claimed) {
        if (Math.max(Math.abs(dx), dy) < 10) return;
        // 작은 대각선 흔들림은 기다리고, 가로 방향이 분명해지면 제스처를 잡습니다.
        if (dx < -10 || dy > Math.max(18, Math.abs(dx) * 1.25) ||
          Math.abs(window.scrollY - gesture.scrollY) > 12) { settle(false); return; }
        if (dx < 10 || dx < dy * 1.25) return;
        gesture.claimed = true;
        cue.style.transition = 'none';
        cue.style.top = `${Math.max(60, Math.min(window.innerHeight - 84, gesture.y - 22))}px`;
      }
      if (dx < -8 || dy > Math.max(36, Math.abs(dx) * .85)) { settle(false); return; }
      event.preventDefault();
      if (!frame) frame = window.requestAnimationFrame(paint);
    }, { passive: false, capture: true });
    document.addEventListener('touchend', event => {
      if (!gesture) return;
      if (zoomed()) { reset(); return; }
      const touch = Array.from(event.changedTouches).find(item => item.identifier === gesture.id);
      if (!touch) return;
      gesture.dx = touch.clientX - gesture.x;
      gesture.dy = touch.clientY - gesture.y;
      const duration = Math.max(1, performance.now() - gesture.start);
      const distance = gesture.dx >= gesture.threshold || (gesture.dx >= 44 && gesture.dx / duration >= .5);
      const commit = enabled() && gesture.claimed && distance &&
        Math.abs(gesture.dy) <= gesture.dx * .8 && duration < 4000;
      if (gesture.claimed && event.cancelable) event.preventDefault();
      settle(commit);
    }, { passive: false, capture: true });
    document.addEventListener('touchcancel', () => settle(false), { passive: true, capture: true });
    document.addEventListener('click', event => {
      if (event.detail && clickTarget && performance.now() < clickUntil && event.composedPath().includes(clickTarget)) {
        clickTarget = null;
        event.preventDefault(); event.stopImmediatePropagation();
      }
    }, true);
    window.addEventListener('pageshow', reset);
    window.addEventListener('pagehide', reset);
    window.addEventListener('popstate', reset);
    let viewportWidth = window.innerWidth;
    window.addEventListener('resize', () => {
      // Safari 주소창이 접히는 높이 변화로 진행 중인 스와이프를 취소하지 않습니다.
      if (window.innerWidth !== viewportWidth) { viewportWidth = window.innerWidth; reset(); }
    }, { passive: true });
    window.visualViewport?.addEventListener('resize', () => { if (zoomed()) reset(); }, { passive: true });
    document.addEventListener('visibilitychange', () => { if (document.hidden) reset(); });
    swipeBackState.host = host;
    swipeBackState.reset = reset;
    document.body.appendChild(host);
  }

  function savedMenuLinks(kind = 'bookmark') {
    const seen = new Set();
    const links = [];
    document.querySelectorAll(`.fm-recent-visited .list .item.${kind} > a[href]`).forEach(link => {
      const text = (link.querySelector('.title') || link).textContent.replace(/\s+/g, ' ').trim();
      if (!text) return;
      try {
        const url = new URL(link.getAttribute('href'), location.href);
        if (!/^https?:$/.test(url.protocol) ||
          !(url.hostname === location.hostname || /(^|\.)fmkorea\.com$/i.test(url.hostname))) return;
        const key = url.pathname + url.search;
        if (seen.has(key)) return;
        seen.add(key);
        links.push({ text, href: url.href });
      } catch (error) { /* 유효한 게시판 메뉴만 표시합니다. */ }
    });
    return links;
  }

  function compactDetailLink() {
    const article = document.querySelector('.rd:has(.rd_hd h1)');
    if (!article) return null;
    let id = article.getAttribute('data-docsrl')?.trim();
    if (!/^\d+$/.test(id || '')) {
      const content = article.querySelector('.rd_body article .xe_content');
      id = Array.from(content?.classList || []).map(name => name.match(/^document_(\d+)_/))
        .find(Boolean)?.[1];
    }
    if (!id) {
      const sources = [
        article.querySelector('.document_address a[href]')?.getAttribute('href'),
        article.querySelector('.document_address [data-clipboard-text]')?.getAttribute('data-clipboard-text'),
        document.querySelector('link[rel="canonical"]')?.href,
        document.querySelector('meta[property="og:url"]')?.content,
        location.href
      ];
      for (const source of sources) {
        if (!source) continue;
        try {
          const url = new URL(source, location.href);
          if (!/^https?:$/.test(url.protocol) ||
            !(url.hostname === location.hostname || /(^|\.)fmkorea\.com$/i.test(url.hostname))) continue;
          const queryId = url.searchParams.get('document_srl');
          id = /^\d+$/.test(queryId || '') ? queryId : url.pathname.split('/').find(part => /^\d+$/.test(part));
          if (id) break;
        } catch (error) { /* 다음 상세 주소를 확인합니다. */ }
      }
    }
    return id ? `https://www.fmkorea.com/${id}` : null;
  }

  function menuBoardKey(href) {
    if (!href) return null;
    try {
      const url = new URL(href, location.href);
      if (!/^https?:$/.test(url.protocol) ||
        !(url.hostname === location.hostname || /(^|\.)fmkorea\.com$/i.test(url.hostname))) return null;
      const key = url.searchParams.get('mid') || url.pathname.split('/').filter(Boolean)[0] || 'home';
      return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(key) ? key.toLowerCase() : null;
    } catch (error) { return null; }
  }

  function currentMenuBoard() {
    const page = menuBoardKey(location.href);
    const article = document.querySelector('.rd:has(.rd_hd h1)');
    if (page === 'home' && !article) return null;
    if (article) {
      const board = article.closest('.bd');
      const headingLink = board?.querySelector(':scope > .tl_srch .bd_tl h1 a[href]');
      const fromHeading = menuBoardKey(headingLink?.getAttribute('href'));
      if (fromHeading && fromHeading !== 'home') return fromHeading;
      for (const menu of document.querySelectorAll('nav.fmkorea_navi, #gnb')) {
        const link = menu.querySelector(
          'li.on > a, li.active > a, a.on, a.active, a[aria-current]:not([aria-current="false"]), [aria-current]:not([aria-current="false"]) > a'
        );
        const fromMenu = menuBoardKey(link?.getAttribute('href'));
        if (fromMenu && fromMenu !== 'home') return fromMenu;
      }
    }
    return page === 'home' ? null : page;
  }

  function syncMenuPanel() {
    if (!panel) return;
    const list = panel.querySelector('[data-saved-menus]');
    let links = savedMenuLinks();
    const useRecent = !links.length;
    if (useRecent) links = savedMenuLinks('recent');
    list.setAttribute('aria-label', useRecent ? '최근 방문 메뉴' : '내 게시판 메뉴');
    panel.setAttribute('aria-label', useRecent ? '최근 방문 메뉴' : '저장한 메뉴');
    const signature = JSON.stringify(links);
    if (list.getAttribute('data-menu-signature') !== signature) {
      const items = links.map(({ text, href }) => {
        const link = document.createElement('a');
        link.textContent = text;
        link.href = href;
        return link;
      });
      list.replaceChildren(...items);
      list.setAttribute('data-menu-signature', signature);
    }
    const current = currentMenuBoard();
    list.querySelectorAll('a').forEach(link => {
      if (current && menuBoardKey(link.href) === current) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    const notice = panel.querySelector('[data-menu-empty]');
    notice.textContent = links.length
      ? '저장한 메뉴가 없어 최근 방문 메뉴를 표시합니다.'
      : '이 브라우저에 저장한 메뉴나 최근 방문이 없습니다.';
    notice.hidden = links.length > 0 && !useRecent;
    const url = compactDetailLink();
    panel.querySelector('.copy-link').hidden = !url;
    const detail = Boolean(document.querySelector('.rd .rd_hd h1'));
    panel.querySelector('.detail-actions').hidden = !detail;
  }

  async function copyDetailLink() {
    const url = compactDetailLink();
    if (!url) return;
    const status = panel.querySelector('[data-copy-status]');
    const button = panel.querySelector('.copy-link');
    button.removeAttribute('data-copied');
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        copied = true;
      }
    } catch (error) { /* 클립보드 API가 막히면 브라우저의 복사 명령을 사용합니다. */ }
    if (!copied) {
      const input = document.createElement('textarea');
      input.value = url;
      input.readOnly = true;
      input.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px';
      const focused = host.shadowRoot.activeElement || document.activeElement;
      const selection = window.getSelection();
      const ranges = Array.from({ length: selection?.rangeCount || 0 }, (_, index) => selection.getRangeAt(index).cloneRange());
      try {
        document.body.appendChild(input);
        input.focus({ preventScroll: true });
        input.select();
        input.setSelectionRange(0, url.length);
        copied = document.execCommand('copy');
      } catch (error) { /* 실패 여부는 패널 안에서 안내합니다. */ }
      finally {
        input.remove();
        if (focused?.isConnected) focused.focus({ preventScroll: true });
        if (selection && ranges.length) {
          selection.removeAllRanges();
          ranges.filter(range => range.commonAncestorContainer.isConnected).forEach(range => selection.addRange(range));
        }
      }
    }
    button.toggleAttribute('data-copied', copied);
    button.setAttribute('aria-label', copied ? '링크 복사 완료' : '링크 복사');
    status.textContent = copied ? '' : '복사하지 못했습니다. 다시 눌러 주세요.';
  }

  const bottomSpace = { frame: 0, observer: null, body: null, listening: false };

  function scheduleBottomSpace() {
    if (!bottomSpace.frame) bottomSpace.frame = window.requestAnimationFrame(updateBottomSpace);
  }

  function updateBottomSpace() {
    bottomSpace.frame = 0;
    if (!settings.enabled || document.documentElement.getAttribute('data-fm-clean-mobile') !== 'true' ||
        !document.body || !launcher?.isConnected) return;
    const visible = element => element.getClientRects().length > 0 &&
      getComputedStyle(element).visibility !== 'hidden' && !element.closest(`[${AD_STATE_ATTRIBUTE}]`);
    const forms = Array.from(document.querySelectorAll('.fm_navi2 a.direction2[href]')).filter(visible);
    const others = Array.from(document.querySelectorAll(
      '.fm_navi a.js_next[href], .bd_pg a.next[href], .bd_pg a[rel="next"][href]'
    )).filter(visible);
    const target = forms[forms.length - 1] || others[others.length - 1];
    let height = 0;
    if (target && document.scrollingElement) {
      const currentSpace = Number.parseFloat(getComputedStyle(document.body, '::after').height) || 0;
      const naturalHeight = document.scrollingElement.scrollHeight - currentSpace;
      const targetTop = window.scrollY + target.getBoundingClientRect().top;
      const anchorBottom = launcher.parentElement.getBoundingClientRect().bottom;
      // 최대 스크롤에서 다음 페이지가 둥근 버튼 바로 아래에 오도록 푸터 높이를 빼 줍니다.
      height = Math.max(0, Math.round(window.innerHeight - anchorBottom - 8 - (naturalHeight - targetTop)));
    }
    const value = `${height}px`;
    if (document.documentElement.style.getPropertyValue('--fm-clean-bottom-space') !== value) {
      document.documentElement.style.setProperty('--fm-clean-bottom-space', value);
    }
  }

  function syncBottomSpace() {
    const active = settings.enabled && document.documentElement.getAttribute('data-fm-clean-mobile') === 'true' &&
      document.body && launcher?.isConnected;
    if (!active) {
      if (bottomSpace.frame) window.cancelAnimationFrame(bottomSpace.frame);
      bottomSpace.frame = 0;
      bottomSpace.observer?.disconnect();
      bottomSpace.body = null;
      if (document.documentElement.style.getPropertyValue('--fm-clean-bottom-space')) {
        document.documentElement.style.removeProperty('--fm-clean-bottom-space');
      }
      return;
    }
    if (!bottomSpace.listening) {
      bottomSpace.listening = true;
      window.addEventListener('resize', scheduleBottomSpace, { passive: true });
      window.visualViewport?.addEventListener('resize', scheduleBottomSpace, { passive: true });
      if (window.ResizeObserver) bottomSpace.observer = new ResizeObserver(scheduleBottomSpace);
    }
    if (bottomSpace.body !== document.body) {
      bottomSpace.observer?.disconnect();
      bottomSpace.observer?.observe(document.body);
      bottomSpace.body = document.body;
    }
    scheduleBottomSpace();
  }

  function applySettings(sections = null) {
    const needs = section => !sections || sections.has(section);
    if (!sections) for (const [key, value] of Object.entries(settings)) {
      document.documentElement.setAttribute(`data-fm-clean-${key}`, String(value));
    }
    if (needs('layout')) {
      document.querySelectorAll('.rd .rd_hd h1').forEach(syncDetailTitle);
      syncCaptureNotices();
    }
    if (needs('media')) syncDetailMedia();
    // 숨김 처리 후 검사해 감춘 사진은 로드하지 않고, 펼친 지연 사진은 다시 등록합니다.
    if (needs('list') || needs('media')) syncListImages();
    if (needs('list')) syncListVoteColors();
    if (needs('votes')) {
      syncArticleVotes();
      if (settings.enabled && document.documentElement.dataset.fmCleanMobile === 'true') updateDetailCounts();
    }
    if (needs('read')) syncReadHistory();
    if (needs('layout')) syncReadingHeader();
    if (needs('layout') || needs('votes')) syncReadingVoteCount();
    if (needs('bright')) syncBrightImages();
    if (needs('comments')) { syncCommentActions(); syncCommentAuthors(); }
    if (!sections) syncSwipeBack();
    if (!launcher || (sections && !needs('layout'))) return;
    launcher.toggleAttribute('data-off', !settings.enabled);
    host.setAttribute('data-side', settings.launcherRight ? 'right' : 'left');
    host.toggleAttribute('data-night', Boolean(document.body?.classList.contains('night_mode')));
    const downLabel = document.querySelector('.rd .rd_hd h1') ? '하단 글 목록(목록부터는 맨 아래)' : '맨 아래';
    launcher.title = `${settings.enabled ? '' : '화면 정리 꺼짐 · '}한 번 누르면 FM코리아 메인, 두 번 누르면 저장 메뉴 · 위로 끌면 맨 위, 아래로 끌면 ${downLabel}, 오른쪽으로 밀면 새로고침 · 상세에서 왼쪽으로 끌면 댓글`;
    launcher.setAttribute('aria-label', launcher.title);
    for (const input of panel.querySelectorAll('input[name]')) input.checked = settings[input.name];
    if (!panel.hidden) syncMenuPanel();
    syncBottomSpace();
  }

  function setPanelOpen(open) {
    if (open) {
      syncMenuPanel();
      panel.querySelector('[data-copy-status]').textContent = '';
      panel.querySelector('.copy-link').removeAttribute('data-copied');
      panel.querySelector('.copy-link').setAttribute('aria-label', '링크 복사');
    }
    panel.hidden = !open;
    backdrop.hidden = !open;
    launcher.setAttribute('aria-expanded', String(open));
    if (open) panel.focus({ preventScroll: true });
    else launcher.focus({ preventScroll: true });
  }

  function handleLauncherClick() {
    if (launcherClickTimer !== null) {
      window.clearTimeout(launcherClickTimer);
      launcherClickTimer = null;
      setPanelOpen(panel.hidden);
      return;
    }
    // 첫 탭에서 바로 이동하면 두 번째 탭을 받을 수 없어 잠깐 기다립니다.
    launcherClickTimer = window.setTimeout(() => {
      launcherClickTimer = null;
      window.location.assign(MAIN_URL);
    }, DOUBLE_TAP_MS);
  }

  function mountControls() {
    if (!document.body) return;
    if (host) {
      if (!host.isConnected) document.body.appendChild(host);
      return;
    }
    host = document.createElement('div');
    host.id = HOST_ID;
    host.setAttribute('data-fm-clean-version', SCRIPT_VERSION);
    const shadow = host.attachShadow({ mode: 'open' });
    // Shadow DOM으로 사이트의 버튼/입력 스타일과 충돌하지 않게 합니다.
    shadow.innerHTML = `
      <style>
        :host {
          color-scheme: light;
          --fm-control-bg: var(--fm-clean-bg, #f6f5f2);
          --fm-control-surface: var(--fm-clean-surface, #fff);
          --fm-control-raised: var(--fm-clean-raised, #faf9f7);
          --fm-control-text: var(--fm-clean-text, #1c1b19);
          --fm-control-muted: var(--fm-clean-muted, #6b6862);
          --fm-control-line: var(--fm-clean-line, #e7e4de);
          --fm-control-accent: var(--fm-clean-accent, #9a4e26);
          --fm-control-ready: #2f8068;
          --fm-control-soft: var(--fm-clean-soft, #fff0e7);
        }
        :host([data-night]) {
          color-scheme: dark;
          --fm-control-bg: var(--fm-clean-bg, #121211);
          --fm-control-surface: var(--fm-clean-surface, #1b1b1a);
          --fm-control-raised: var(--fm-clean-raised, #232321);
          --fm-control-text: var(--fm-clean-text, #f0efeb);
          --fm-control-muted: var(--fm-clean-muted, #b0ada6);
          --fm-control-line: var(--fm-clean-line, #2f2e2b);
          --fm-control-accent: var(--fm-clean-accent, #f0b58f);
          --fm-control-ready: #82d1b2;
          --fm-control-soft: var(--fm-clean-soft, #3b2a23);
        }
        * { box-sizing: border-box; }
        button, a { font: inherit; touch-action: manipulation; }
        button { cursor: pointer; }
        .backdrop {
          position: absolute; inset: 0; z-index: 0; pointer-events: auto; touch-action: none;
        }
        .control-anchor {
          position: absolute; left: var(--fm-control-edge, 132px); width: 48px; z-index: 1; pointer-events: none;
          /* svh와 정적 안전 영역으로 주소창 변화에 따른 좌표 이동을 막습니다. */
          top: calc(100vh - 272px - env(safe-area-max-inset-bottom, 0px));
          top: calc(100svh - 272px - env(safe-area-max-inset-bottom, 0px));
          transform: translateY(-100%);
        }
        :host([data-side="right"]) .control-anchor { left: auto; right: var(--fm-control-edge, 132px); }
        .control-anchor:has(.launcher[data-dragging])::after {
          content: ''; position: absolute; left: 50%; top: 50%; z-index: 2;
          width: 4px; height: 4px; border-radius: 50%; pointer-events: none;
          transform: translate(-50%, -50%); background: var(--fm-control-accent);
          box-shadow: 0 0 0 1px var(--fm-control-surface);
        }
        .control-anchor:has(.launcher[data-ready])::after { background: var(--fm-control-ready); }
        .launcher {
          pointer-events: auto;
          display: grid; place-items: center; width: 48px; min-width: 48px; height: 48px; padding: 0;
          border: 1.5px solid currentColor; border-radius: 999px;
          background: transparent; color: var(--fm-control-accent);
          box-shadow: none; opacity: .55; touch-action: none;
          user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent;
          transition: transform 180ms ease-out, opacity 120ms;
        }
        .launcher[data-dragging] { opacity: .75; transition: opacity 120ms; }
        .launcher[data-ready] { color: var(--fm-control-ready); opacity: .92; }
        @media (prefers-reduced-motion: reduce) { .launcher { transition: none; } }
        :host([data-side="right"]) .launcher { margin-left: auto; }
        .launcher[data-off] { color: var(--fm-control-muted); opacity: .25; }
        button:focus-visible, a:focus-visible {
          outline: none;
        }
        .launcher:focus, .launcher:focus-visible { outline: none; }
        .panel {
          position: absolute; bottom: calc(100% + 8px); left: calc(var(--fm-menu-left, 12px) - var(--fm-control-edge, 132px));
          display: flex; flex-direction: column; width: 256px; margin: 0; pointer-events: auto;
          max-width: calc(100vw - var(--fm-menu-left, 12px) - var(--fm-menu-right, 12px));
          max-height: calc(100svh - 356px - env(safe-area-max-inset-bottom, 0px));
          overflow: hidden; padding: 13px; border: 1px solid var(--fm-control-line);
          border-radius: 14px; background: var(--fm-control-surface); color: var(--fm-control-text);
          box-shadow: 0 12px 36px #0004;
          font: 13px/1.5 Pretendard, -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', sans-serif;
        }
        :host([data-side="right"]) .panel {
          left: auto; right: calc(var(--fm-menu-right, 12px) - var(--fm-control-edge, 132px));
        }
        @media (max-height: 600px) {
          .panel { bottom: auto; top: calc(100% + 8px); max-height: 252px; }
        }
        [hidden] { display: none !important; }
        .panel:focus { outline: none; }
        [data-saved-menus] {
          display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-auto-rows: min-content;
          align-content: start; gap: 6px; flex: 0 1 auto; min-height: 0;
          overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain;
          -webkit-overflow-scrolling: touch; scrollbar-width: thin;
        }
        [data-menu-empty] { flex: none; }
        [data-saved-menus] a {
          display: flex; align-items: center; min-height: 36px; padding: 7px 10px;
          border: 1px solid transparent; border-radius: 10px;
          background: var(--fm-control-raised); color: var(--fm-control-text);
          text-decoration: none; overflow-wrap: anywhere; font-size: 12px; font-weight: 500;
        }
        [data-saved-menus] a:hover {
          background: var(--fm-control-soft); color: var(--fm-control-accent);
        }
        [data-saved-menus] a[aria-current="page"] {
          border-color: var(--fm-control-accent); background: var(--fm-control-soft); color: var(--fm-control-accent);
        }
        [data-saved-menus] a:focus-visible {
          outline: none;
        }
        .position-control {
          display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
          flex: none; align-items: center; gap: 6px; white-space: nowrap;
          margin-top: 4px; padding-top: 4px; min-height: 28px; border-top: 1px solid var(--fm-control-line);
          color: var(--fm-control-muted); font-size: 10px;
        }
        .position-control > span { grid-area: 1 / 1; justify-self: start; }
        .position-control > .position-toggle { grid-area: 1 / 3; justify-self: end; }
        :host([data-side="right"]) .position-control > span { grid-column: 3; justify-self: end; }
        :host([data-side="right"]) .position-control > .position-toggle { grid-column: 1; justify-self: start; }
        .position-toggle { display: flex; align-items: center; min-height: 28px; cursor: pointer; }
        .position-toggle input {
          appearance: none; -webkit-appearance: none; position: relative; flex: none;
          width: 34px; height: 20px; margin: 0; border: 1px solid var(--fm-control-line); border-radius: 999px;
          background: var(--fm-control-raised); cursor: pointer; accent-color: var(--fm-control-accent);
        }
        .position-toggle input::before {
          content: ''; position: absolute; top: 3px; left: 3px; width: 12px; height: 12px; border-radius: 50%;
          background: var(--fm-control-muted); transition: transform 140ms ease-out;
        }
        .position-toggle input:checked { background: var(--fm-control-soft); border-color: var(--fm-control-accent); }
        .position-toggle input:checked::before { transform: translateX(14px); background: var(--fm-control-accent); }
        .position-toggle input:focus-visible { outline: 2px solid var(--fm-control-accent); outline-offset: 2px; }
        @media (prefers-reduced-motion: reduce) { .position-toggle input::before { transition: none; } }
        .detail-actions {
          display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; flex: none;
          margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--fm-control-line);
        }
        .media-control, .image-dimming-control {
          justify-content: space-between; gap: 3px; min-width: 0; min-height: 32px;
          padding: 3px 4px; border: 1px solid var(--fm-control-line); border-radius: 8px;
          background: var(--fm-control-raised); color: var(--fm-control-muted); font-size: 10px; line-height: 1.2;
        }
        :is(.media-control, .image-dimming-control):has(input:checked) { color: var(--fm-control-text); }
        .copy-link {
          grid-area: 1 / 2; display: flex; align-items: center; justify-content: center; gap: 4px;
          min-height: 28px; padding: 4px 8px; border: 0; border-radius: 8px;
          background: var(--fm-control-soft); color: var(--fm-control-accent); font-size: 11px; font-weight: 600;
        }
        .copy-link[data-copied] { background: var(--fm-control-accent); color: var(--fm-control-surface); }
        p { font-size: 11px; color: var(--fm-control-muted); margin: 8px 0 0; }
        [data-copy-status] { grid-row: 2; grid-column: 1 / -1; margin: 0; text-align: center; white-space: normal; }
        [data-copy-status]:empty, .copy-link[hidden] ~ [data-copy-status] { display: none; }
      </style>
      <div class="backdrop" aria-hidden="true" hidden></div>
      <div class="control-anchor">
        <section class="panel" id="fm-clean-panel" aria-label="저장한 메뉴" tabindex="-1" hidden>
          <nav data-saved-menus aria-label="내 게시판 메뉴"></nav>
          <p data-menu-empty hidden>이 브라우저에 저장한 메뉴나 최근 방문이 없습니다.</p>
          <div class="detail-actions" hidden>
            <label class="media-control position-toggle"><span>미디어 표시</span>
              <input type="checkbox" role="switch" name="showMedia" aria-label="이미지·동영상·X 게시물 기본 표시">
            </label>
            <label class="image-dimming-control position-toggle"><span>이미지 어둡게</span>
              <input type="checkbox" role="switch" name="dimArticleImages" aria-label="밝은 이미지 어둡게">
            </label>
          </div>
          <div class="position-control"><span>버튼 위치</span>
            <button class="copy-link" type="button" hidden><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/></svg><span>링크 복사</span></button>
            <label class="position-toggle">
              <input type="checkbox" role="switch" name="launcherRight" aria-label="홈 버튼 오른쪽에 두기">
            </label>
            <p data-copy-status role="status"></p>
          </div>
          <!-- 저장된 설정과 기존 DOM 연동은 유지하되 메뉴 화면에는 설정 UI를 노출하지 않습니다. -->
          <div hidden data-settings-compat>
            <button class="close" type="button" aria-label="메뉴 닫기">×</button>
            ${options.map(([key, label]) => `<label><input type="checkbox" name="${key}">${label}</label>`).join('')}
            <p data-save-status>설정이 자동 저장됩니다.</p>
          </div>
        </section>
        <button class="launcher" type="button" aria-label="한 번 누르면 FM코리아 메인, 두 번 누르면 저장 메뉴" aria-expanded="false" aria-controls="fm-clean-panel">
        </button>
      </div>
    `;
    backdrop = shadow.querySelector('.backdrop');
    panel = shadow.querySelector('.panel');
    launcher = shadow.querySelector('.launcher');
    launcher.addEventListener('click', handleLauncherClick);
    mountLauncherNavigation();
    launcher.addEventListener('keydown', event => {
      if (event.key !== 'ArrowDown') return;
      event.preventDefault();
      window.clearTimeout(launcherClickTimer);
      launcherClickTimer = null;
      setPanelOpen(true);
    });
    shadow.querySelector('.close').addEventListener('click', () => setPanelOpen(false));
    shadow.querySelector('.copy-link').addEventListener('click', copyDetailLink);
    // 패널 안의 터치는 사이트의 전역 메뉴·새로고침 처리로 전파하지 않습니다.
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'touchstart', 'touchmove', 'touchend', 'click', 'dblclick']) {
      shadow.addEventListener(type, event => event.stopPropagation(), { passive: true });
    }
    panel.addEventListener('change', event => {
      const input = event.target;
      if (!Object.prototype.hasOwnProperty.call(defaults, input.name)) return;
      settings[input.name] = input.checked;
      saveSettings();
      refresh();
    });
    // 클릭이 끝날 때까지 배경을 유지해 닫기 터치가 뒤쪽 링크에 전달되지 않게 합니다.
    backdrop.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      setPanelOpen(false);
    });
    shadow.addEventListener('keydown', event => {
      if (event.key === 'Escape') setPanelOpen(false);
    });
    document.body.appendChild(host);
    applySettings();
  }

  function readCount(element) {
    if (!element) return null;
    const text = (element.querySelector('.voted_count') || element).textContent;
    const match = text.match(/(?:[+−-]\s*)?\d[\d,]*(?:\.\d+)?/);
    return match ? match[0].replace(/\s/g, '').replace('−', '-') : null;
  }

  function colorVoteCount(element, count) {
    const number = Number(count?.replaceAll(',', ''));
    if (number > 0) element.setAttribute('data-fm-clean-vote-sign', 'up');
    else if (number < 0) element.setAttribute('data-fm-clean-vote-sign', 'down');
    else element.removeAttribute('data-fm-clean-vote-sign');
  }

  function updateVoteCountBadge(badge, count) {
    if (badge.textContent !== count) badge.textContent = count;
    badge.setAttribute('aria-label', `추천 수 ${count}`);
    colorVoteCount(badge, count);
  }

  function syncListVoteColors() {
    if (!settings.enabled || document.documentElement.dataset.fmCleanMobile !== 'true') return;
    document.querySelectorAll(LIST_VOTE_SELECTOR).forEach(element => {
      colorVoteCount(element, readCount(element.querySelector('b, .count') || element));
    });
  }

  function syncDetailTitle(title) {
    const active = settings.enabled && settings.count && title.querySelector('[data-fm-clean-badge]');
    title.toggleAttribute('data-fm-clean-title', Boolean(active));
  }

  function syncCaptureNotices() {
    document.querySelectorAll('.rd #bd_capture > .rd_body > strong').forEach(notice => {
      const captureNotice = /^\s*\[?\s*퍼가기가\s*금지된\s*글입니다[\s.\-–—]*캡처\s*방지/.test(notice.textContent);
      notice.toggleAttribute('data-fm-clean-capture-notice', captureNotice);
    });
  }

  function updateBoardLabels() {
    function fromLink(link) {
      const text = link?.textContent.replace(/\s+/g, ' ').trim();
      if (!text) return null;
      const href = link.getAttribute('href');
      try {
        if (href && /^https?:$/.test(new URL(href, location.href).protocol)) return { text, href };
      } catch (error) { /* URL이 없거나 잘못된 경우 게시판 이름만 표시합니다. */ }
      return { text, href: null };
    }

    document.querySelectorAll('.rd').forEach(article => {
      const board = article.closest('.bd');
      let identity = fromLink(board?.querySelector('.tl_srch .bd_tl h1 a'));
      if (!identity) {
        for (const menu of document.querySelectorAll('nav.fmkorea_navi, #gnb')) {
          identity = fromLink(menu.querySelector(
            'li.on > a, li.active > a, a.on, a.active, a[aria-current]:not([aria-current="false"]), [aria-current]:not([aria-current="false"]) > a'
          ));
          if (identity) break;
        }
      }
      if (!identity) {
        const parts = document.title.split(' - ').map(part => part.trim()).filter(Boolean);
        if (parts.length > 1 && /에펨코리아|fmkorea/i.test(parts[parts.length - 1])) {
          identity = { text: parts[parts.length - 2], href: null };
        }
      }

      article.querySelectorAll('.rd_hd h1').forEach(title => {
        const header = title.closest('.rd_hd');
        const author = header.querySelector('.btm_area .member_plate');
        let chip = header.querySelector('[data-fm-clean-board]');
        if (!identity || !author) {
          chip?.remove();
          syncDetailTitle(title);
          return;
        }
        const tag = identity.href ? 'a' : 'span';
        if (!chip || chip.localName !== tag) {
          const replacement = document.createElement(tag);
          replacement.setAttribute('data-fm-clean-board', '');
          if (chip) chip.replaceWith(replacement);
          chip = replacement;
        }
        if (chip.textContent !== identity.text) chip.textContent = identity.text;
        if (identity.href && chip.getAttribute('href') !== identity.href) chip.setAttribute('href', identity.href);
        if (author.previousSibling !== chip) author.before(chip);
        syncDetailTitle(title);
      });
    });
  }

  function updateDetailCounts() {
    // .rd는 글 상세에만 존재합니다. 목록 제목/댓글 추천수는 변경하지 않습니다.
    document.querySelectorAll('.rd').forEach(article => {
      const title = article.querySelector('.rd_hd h1.np_18px, .rd_hd h1');
      const footer = article.querySelector('.rd_body > [data-fm-clean-article-votes]');
      if (!footer && (!settings.count || !title)) return;
      const metadata = Array.from(article.querySelectorAll('.rd_hd .btm_area .side > span'))
        .find(item => /^\s*추천\s*수\s*/.test(item.textContent));
      const source = article.querySelector('.fm_vote .new_voted_count, .fm_vote .vote [id^="fm_vote"]:not([id^="fm_vote2"])');
      const count = readCount(source) ?? readCount(metadata?.querySelector('b'));
      if (footer) {
        let score = footer.querySelector('[data-fm-clean-article-score]');
        if (count === null) score?.remove();
        else {
          if (!score) {
            score = document.createElement('span');
            score.setAttribute('data-fm-clean-article-score', '');
            score.setAttribute('role', 'img');
            footer.prepend(score);
          }
          updateVoteCountBadge(score, count);
        }
      }
      if (!settings.count || !title) return;
      let badge = title.querySelector('[data-fm-clean-badge]');
      if (count === null) {
        badge?.remove();
        syncDetailTitle(title);
        metadata?.removeAttribute('data-fm-clean-original-count');
        return;
      }
      if (!badge) {
        badge = document.createElement('span');
        badge.setAttribute('data-fm-clean-badge', '');
        title.appendChild(badge);
      }
      updateVoteCountBadge(badge, count);
      syncDetailTitle(title);
      metadata?.setAttribute('data-fm-clean-original-count', '');
    });
  }

  const commentComposers = new Map();

  function updateCommentComposers(active) {
    for (const [editor, disclosure] of commentComposers) {
      if (active && editor.isConnected && disclosure.isConnected && editor.parentElement === disclosure) continue;
      // 원본 에디터를 그대로 되돌려 입력값·업로드·사이트 이벤트를 유지합니다.
      if (editor.parentElement === disclosure) disclosure.replaceWith(editor);
      else disclosure.remove();
      commentComposers.delete(editor);
    }
    if (!active || document.readyState === 'loading') return;
    document.querySelectorAll('.bd .cmt_editor').forEach(editor => {
      if (editor.closest('#re_cmt, [data-fm-clean-comment-composer], [data-fm-clean-ad-original]') ||
          editor.hidden || getComputedStyle(editor).display === 'none') return;
      const disclosure = document.createElement('details');
      disclosure.setAttribute('data-fm-clean-comment-composer', '');
      const summary = document.createElement('summary');
      summary.textContent = '댓글 쓰기';
      editor.before(disclosure);
      disclosure.append(summary, editor);
      commentComposers.set(editor, disclosure);
    });
  }

  const bestAlertOriginalText = new Map();

  function updateBestAlerts(active) {
    for (const [node, record] of bestAlertOriginalText) {
      if (!node.isConnected || !active) {
        if (node.isConnected && node.nodeValue === record.cleaned) node.nodeValue = record.original;
        bestAlertOriginalText.delete(node);
      } else if (node.nodeValue !== record.cleaned) bestAlertOriginalText.delete(node);
    }

    const messages = document.querySelectorAll('#fm_alert .fm_alert_wrap:is(.best, .pop) .fm_alert .msg');
    messages.forEach(message => {
      const elements = message.querySelectorAll('*');
      if (!active) {
        message.removeAttribute('data-fm-clean-alert');
        elements.forEach(element => {
          element.removeAttribute('data-fm-clean-alert-path');
          element.removeAttribute('data-fm-clean-alert-hidden');
          element.removeAttribute('data-fm-clean-alert-title');
        });
        return;
      }

      const links = Array.from(message.querySelectorAll('a[href]'));
      const label = /^\s*(?:\[\s*포텐\s*터짐\s*\]|【\s*포텐\s*터짐\s*】|포텐\s*터짐)\s*(?:[!！:：|·•\-–—]\s*)?/u;
      const titleLinks = links.filter(link => {
        const text = link.textContent.trim();
        return text && (text.replace(label, '').trim() || !label.test(text));
      });
      const documentLink = titleLinks.find(link => {
        try {
          const url = new URL(link.getAttribute('href'), location.href);
          return /^https?:$/.test(url.protocol) && (
            /(?:^|\/)\d+(?:\/|$)/.test(url.pathname) ||
            /^\d+$/.test(url.searchParams.get('document_srl') || '')
          );
        } catch (error) { return false; }
      });
      const title = documentLink || titleLinks[titleLinks.length - 1];

      elements.forEach(element => {
        element.removeAttribute('data-fm-clean-alert-path');
        element.removeAttribute('data-fm-clean-alert-hidden');
        element.removeAttribute('data-fm-clean-alert-title');
      });

      const stripLeadingLabel = root => {
        const text = root.textContent;
        const match = text.match(label);
        if (!match || !text.slice(match[0].length).trim()) return;
        let remaining = match[0].length;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let node;
        while (remaining > 0 && (node = walker.nextNode())) {
          const current = node.nodeValue;
          const length = Math.min(remaining, current.length);
          if (!length) continue;
          const cleaned = current.slice(length);
          const previous = bestAlertOriginalText.get(node);
          const original = previous && previous.cleaned === current ? previous.original : current;
          bestAlertOriginalText.set(node, { original, cleaned });
          node.nodeValue = cleaned;
          remaining -= length;
        }
      };

      if (!title) {
        message.setAttribute('data-fm-clean-alert', 'plain');
        stripLeadingLabel(message);
        return;
      }

      message.setAttribute('data-fm-clean-alert', 'linked');
      const path = new Set();
      for (let node = title; node && node !== message; node = node.parentElement) path.add(node);
      title.querySelectorAll('*').forEach(node => path.add(node));
      elements.forEach(element => {
        element.setAttribute(path.has(element) ? 'data-fm-clean-alert-path' : 'data-fm-clean-alert-hidden', '');
      });
      title.setAttribute('data-fm-clean-alert-title', '');
      stripLeadingLabel(title);
    });
  }

  function mutationSections(record) {
    const target = record.target instanceof Element ? record.target : record.target.parentElement;
    if (!target) return [];
    if (record.type === 'attributes' && record.oldValue === target.getAttribute(record.attributeName)) return [];
    // 검색어 티커의 주기적 위치 보정은 본문·광고가 바뀐 것이 아닙니다.
    if (record.attributeName === 'style' && target.matches('.keyword_rank_ticker')) return [];
    // 자체 하단 여백과 스와이프 효과는 콘텐츠 재검사가 필요하지 않습니다.
    if (target.matches('#fm-clean-swipe-back')) return [];
    if (target === document.documentElement && record.attributeName === 'style') {
      const withoutSpace = value => (value || '').replace(/--fm-clean-bottom-space\s*:[^;]*(;|$)/g, '').trim();
      if (withoutSpace(record.oldValue) === withoutSpace(target.getAttribute('style'))) return [];
    }
    const sections = new Set();
    // 동적 광고와 리소스 교체는 변경된 영역에서만 확인합니다.
    const adSelector = currentAdSelectors.join(',');
    if (target.closest(adSelector)) sections.add('shell');
    if (target.matches('link, script, form, input') && target.closest('head, form')) sections.add('shell');
    for (const node of [...record.addedNodes, ...record.removedNodes]) {
      if (node instanceof Element && (node.matches(adSelector) || node.querySelector(adSelector) ||
          node.matches('link, script, form') || node.querySelector('link, script, form'))) sections.add('shell');
    }
    if (target.closest('#fm_alert')) sections.add('alerts');
    else if (target.closest('.fdb_itm, .fdb_lst_wrp, .fdb_lst, .cmt_editor')) sections.add('comments');
    else if (target.closest('.fm_vote')) sections.add('votes');
    else if (target.closest('.rd_body article')) {
      // 플레이어 시각 표시와 조작부 애니메이션에는 미디어를 재검사하지 않습니다.
      if (!target.closest('.mejs__controls, .vjs-control-bar, .fluid_controls_container')) {
        sections.add('media'); sections.add('bright');
      }
    } else if (target.closest('.fm_best_widget, .bd_m_lst, .bd_lst')) {
      sections.add('list'); sections.add('read');
    } else if (!sections.size) sections.add('all');
    return sections;
  }

  const observerOptions = {
    childList: true, subtree: true, characterData: true,
    attributes: true, attributeOldValue: true,
    attributeFilter: ['class', 'id', 'src', 'srcset', 'data-src', 'data-srcset', 'data-original', 'href', 'style', 'rel', 'media', 'disabled', 'hidden', 'autoplay', 'data-autoplay']
  };
  const observer = new MutationObserver(records => {
    const sections = new Set();
    for (const record of records) {
      if (record.type === 'attributes' && record.target.matches('link[href], script[src]')) {
        rememberAdResource(record.target.getAttribute('href') || record.target.getAttribute('src'));
        if (['href', 'src'].includes(record.attributeName) && record.oldValue) rememberAdResource(record.oldValue);
      }
      for (const node of [...record.addedNodes, ...record.removedNodes]) rememberAdNode(node);
      if (document.hidden) { dirtySections.add('all'); continue; }
      for (const section of mutationSections(record)) sections.add(section);
    }
    if (sections.size) scheduleRefresh(sections);
  });
  let booting = document.readyState === 'loading';

  function finishBoot() {
    booting = false;
    document.documentElement.removeAttribute('data-fm-clean-boot');
  }

  function refresh(scheduled = false) {
    if (refreshFrame) window.cancelAnimationFrame(refreshFrame);
    refreshFrame = 0;
    pending = false;
    if (document.hidden) { dirtySections.add('all'); return; }
    const sections = scheduled !== true || !dirtySections.size || dirtySections.has('all') ? null : new Set(dirtySections);
    dirtySections.clear();
    const needs = section => !sections || sections.has(section);
    observer.disconnect();
    try {
      if (!sections) {
        if (style.textContent !== styleText) style.textContent = styleText;
        if (!style.isConnected) (document.head || document.documentElement).appendChild(style);
        const mobileView = isMobileView();
        document.documentElement.setAttribute('data-fm-clean-mobile', String(mobileView));
        if (booting && mobileView && settings.enabled) document.documentElement.setAttribute('data-fm-clean-boot', 'true');
        else document.documentElement.removeAttribute('data-fm-clean-boot');
      }
      const mobile = document.documentElement.getAttribute('data-fm-clean-mobile') === 'true';
      applySettings(sections);
      if (needs('shell')) {
        currentAdSelectors = discoverAdSelectors();
        const adTargets = collectAdTargets();
        const headerTargets = collectHeaderTargets(adTargets);
        syncHiddenElements('header', mobile && settings.enabled && settings.header, headerTargets);
        syncHiddenElements('ads', mobile && settings.enabled && settings.ads, adTargets);
      }
      if (needs('alerts')) updateBestAlerts(mobile && settings.enabled && settings.appearance);
      if (needs('comments')) updateCommentComposers(mobile && settings.enabled && settings.commentComposer);
      if (needs('layout')) {
        if (mobile) {
          mountControls();
          if (host) host.hidden = false;
          if (settings.enabled && settings.boardLabel) updateBoardLabels();
        } else if (host) {
          host.remove();
          window.clearTimeout(launcherClickTimer);
          launcherClickTimer = null;
        }
      }
    } finally { observer.observe(document.documentElement, observerOptions); }
  }

  function scheduleRefresh(sections = null) {
    if (!(sections instanceof Set)) dirtySections.add('all');
    else for (const section of sections) dirtySections.add(section);
    if (document.hidden) return;
    const urgent = dirtySections.has('all') || dirtySections.has('shell') || dirtySections.has('media') || dirtySections.has('alerts');
    if (urgent) {
      if (refreshFrame) window.cancelAnimationFrame(refreshFrame);
      refreshFrame = 0;
      if (pending) return;
      pending = true;
      queueMicrotask(() => { if (pending) refresh(true); });
    } else if (!pending && !refreshFrame) refreshFrame = window.requestAnimationFrame(() => refresh(true));
  }

  // 펨코는 목록에서는 BEST 링크를 대신 누르고, 대화 보기에서는 캡처 단계에서 바로 이동합니다.
  function guardCommentJump(event) {
    const target = event.target;
    if (!(target instanceof Element) || !document.documentElement.matches(mobileUI)) return;
    const item = target.closest('.fdb_itm');
    if (!item) return;
    if (target.closest('.meta > a.icon-hit')) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!target.closest('.comment-content > .xe_content') ||
        target.closest('a, button, input, textarea, select, label, img, video, audio, iframe, [onclick], .mejs__container')) return;
    if (item.matches('[data-tv="best"], .comment_best') || item.querySelector(':scope > .meta > a.icon-hit')) {
      event.stopPropagation();
    }
  }

  function start() {
    document.addEventListener('click', guardCommentJump, true);
    booting = document.readyState === 'loading';
    // 초기 정리에 오류가 나거나 외부 스크립트가 늦어도 빈 화면에 머물지 않습니다.
    if (booting) window.setTimeout(finishBoot, 1500);
    observer.observe(document.documentElement, observerOptions);
    refresh();
    document.addEventListener('DOMContentLoaded', () => {
      try { refresh(); }
      finally { finishBoot(); }
    }, { once: true });
    document.addEventListener('load', event => {
      if (event.target instanceof HTMLLinkElement && event.target.relList.contains('stylesheet')) scheduleRefresh();
    }, true);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        dirtySections.add('all');
        if (refreshFrame) window.cancelAnimationFrame(refreshFrame);
        refreshFrame = 0;
      } else scheduleRefresh();
    });
    window.addEventListener('pageshow', event => {
      if (event.persisted) settings.dimArticleImages = loadSettings(settings).dimArticleImages;
      scheduleRefresh();
    });
    if (!window.IntersectionObserver) {
      window.addEventListener('resize', () => scheduleRefresh(new Set(['list', 'bright'])), { passive: true });
    }
    narrowScreen.addEventListener('change', scheduleRefresh);
  }
  if (document.documentElement) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
}());
