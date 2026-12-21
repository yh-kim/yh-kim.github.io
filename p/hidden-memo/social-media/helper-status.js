(function () {
  'use strict';

  const setup = document.getElementById('helper-setup');
  const update = document.getElementById('helper-update');
  const note = document.getElementById('helper-version-note');
  const link = document.getElementById('helper-update-link');
  const root = document.documentElement;
  const scriptUrl = new URL(link.href);
  let latest = update.dataset.latestVersion;
  let lastCheck = 0;
  let checking = false;

  function versionParts(value) {
    return /^\d+(?:\.\d+)*$/.test(value || '') ? value.split('.').map(Number) : null;
  }

  function isNewer(candidate, installed) {
    const next = versionParts(candidate);
    const current = versionParts(installed);
    if (!next || !current) return false;
    for (let index = 0; index < Math.max(next.length, current.length); index++) {
      const difference = (next[index] || 0) - (current[index] || 0);
      if (difference !== 0) return difference > 0;
    }
    return false;
  }

  function scriptVersion(source) {
    const header = source.split('// ==/UserScript==')[0];
    return header.match(/^\s*\/\/\s*@version\s+(\d+(?:\.\d+)*)\s*$/m)?.[1] || null;
  }

  function render() {
    const installed = root.dataset.socialMediaHelperVersion;
    // 버전을 보고하지 않는 기존 도우미도 설치 안내를 숨기므로 구버전으로 판단합니다.
    const legacy = setup.hidden && !versionParts(installed);
    const available = legacy || Boolean(installed && isNewer(latest, installed));
    update.hidden = !available;
    if (!available) return;
    note.textContent = (legacy ? '이전 버전 설치됨' : `현재 ${installed}`) +
      ` · 최신 ${latest} · 업데이트 후 새로고침하세요.`;
    const installUrl = new URL(scriptUrl);
    installUrl.searchParams.set('v', latest);
    link.href = installUrl.href;
  }

  async function checkLatest() {
    if (checking || Date.now() - lastCheck < 60_000) return;
    if (!setup.hidden && !root.dataset.socialMediaHelperVersion) return;
    checking = true;
    lastCheck = Date.now();
    try {
      const url = new URL(scriptUrl);
      url.searchParams.set('version-check', String(lastCheck));
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) return;
      const version = scriptVersion(await response.text());
      if (version && isNewer(version, latest)) latest = version;
    } catch { /* 페이지에 기록된 최신 버전을 계속 사용합니다. */ }
    finally {
      checking = false;
      render();
    }
  }

  function sync() {
    render();
    void checkLatest();
  }

  const observer = new MutationObserver(sync);
  observer.observe(root, { attributes: true, attributeFilter: ['data-social-media-helper-version'] });
  observer.observe(setup, { attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) sync();
  });
  window.addEventListener('pageshow', sync);
  sync();
}());
