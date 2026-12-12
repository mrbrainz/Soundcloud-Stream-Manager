// Popup entry point. Wires the toggles/threshold inputs in popup.html to
// lib/settings.js - see the "Popup UI shell" board card.
(function () {
  'use strict';

  const TOGGLE_IDS = [
    'showRepostAge',
    'showPlaylistMembership',
    'hideOldTracks',
    'hideLongTracks',
    'hideTracksInPlaylist',
    'hideGenres',
    'showSearchLinks',
    'showDownloadButton',
  ];
  // Which toggle each threshold input belongs to, so its "not active yet"
  // styling (and only that) tracks the toggle without needing its own
  // entry in TOGGLE_IDS.
  const THRESHOLD_IDS = {
    hideOldTracks: 'hideOldTracksDays',
    hideLongTracks: 'hideLongTracksMinutes',
  };
  // #65's page-type scope chips - separate from TOGGLE_IDS since they
  // write into ONE array setting (enabledPageTypes) rather than each
  // having their own boolean key.
  const PAGE_TYPES = ['feed', 'discover', 'track', 'profile', 'playlist'];

  function applyToForm(settings) {
    TOGGLE_IDS.forEach((id) => {
      const el = document.getElementById(id);
      if (el && el.checked !== settings[id]) el.checked = settings[id];
    });
    Object.entries(THRESHOLD_IDS).forEach(([toggleId, thresholdId]) => {
      const thresholdEl = document.getElementById(thresholdId);
      if (!thresholdEl) return;
      // Don't clobber a value the user is actively typing into.
      if (document.activeElement !== thresholdEl) thresholdEl.value = settings[thresholdId];
      // Deliberately NOT `.disabled` - a user should be able to set their
      // preferred threshold before turning the feature on, not be forced
      // to enable it first just to type a number. The dimmed style is a
      // "doesn't apply yet" hint only, not a block on editing.
      thresholdEl.classList.toggle('threshold--inactive', !settings[toggleId]);
    });
    renderGenreChips(settings.hiddenGenres);

    const enabledPageTypes = Array.isArray(settings.enabledPageTypes) ? settings.enabledPageTypes : PAGE_TYPES;
    PAGE_TYPES.forEach((type) => {
      const el = document.getElementById('pageType-' + type);
      const shouldBeChecked = enabledPageTypes.includes(type);
      if (el && el.checked !== shouldBeChecked) el.checked = shouldBeChecked;
    });
  }

  // The hidden-genres chip list is fully derived from settings - re-render
  // wholesale on every apply rather than diffing, same as everything else
  // in this popup. Each chip's own "×" reads the CURRENT settings at click
  // time (not a value captured at render time) so a rapid-fire series of
  // removals still targets the right list.
  function renderGenreChips(genres) {
    const container = document.getElementById('hiddenGenreChips');
    if (!container) return;
    container.innerHTML = '';
    (genres || []).forEach((genre) => {
      const chip = document.createElement('span');
      chip.className = 'genre-chip';

      const label = document.createElement('span');
      label.textContent = genre;
      chip.appendChild(label);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.textContent = '×';
      removeBtn.setAttribute('aria-label', `Remove ${genre} from hidden genres`);
      removeBtn.addEventListener('click', async () => {
        const settings = await window.SCSMSettings.get();
        const next = (settings.hiddenGenres || []).filter((g) => g !== genre);
        window.SCSMSettings.set({ hiddenGenres: next });
      });
      chip.appendChild(removeBtn);

      container.appendChild(chip);
    });
  }

  function initGenreInput() {
    const input = document.getElementById('hiddenGenreInput');
    const addBtn = document.getElementById('hiddenGenreAdd');
    if (!input || !addBtn) return;

    async function addGenre() {
      const value = input.value.trim();
      if (!value) return;
      const settings = await window.SCSMSettings.get();
      const existing = settings.hiddenGenres || [];
      // Case-insensitive de-dupe - "Techno" and "techno" shouldn't both
      // end up in the list as separate entries.
      const alreadyThere = existing.some((g) => g.toLowerCase() === value.toLowerCase());
      if (!alreadyThere) {
        await window.SCSMSettings.set({ hiddenGenres: [...existing, value] });
      }
      input.value = '';
    }

    addBtn.addEventListener('click', addGenre);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addGenre();
      }
    });
  }

  async function init() {
    const settings = await window.SCSMSettings.get();
    applyToForm(settings);

    TOGGLE_IDS.forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('change', () => {
        window.SCSMSettings.set({ [id]: el.checked });
      });
    });

    Object.values(THRESHOLD_IDS).forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('change', () => {
        const n = parseInt(el.value, 10);
        if (Number.isFinite(n) && n > 0) {
          window.SCSMSettings.set({ [id]: n });
        }
      });
    });

    PAGE_TYPES.forEach((type) => {
      const el = document.getElementById('pageType-' + type);
      if (!el) return;
      el.addEventListener('change', async () => {
        const current = await window.SCSMSettings.get();
        const existing = Array.isArray(current.enabledPageTypes) ? current.enabledPageTypes : PAGE_TYPES;
        const next = el.checked ? [...new Set([...existing, type])] : existing.filter((t) => t !== type);
        window.SCSMSettings.set({ enabledPageTypes: next });
      });
    });

    // Live-apply both ways: reflect settings changed elsewhere (e.g. a
    // future "reset to defaults" affordance) back into this popup's form
    // too, not just write one-way.
    window.SCSMSettings.onChange(applyToForm);
  }

  // Hovering "SCSM" shows images/fellow-kids.webp following the cursor -
  // a pure easter egg, no settings involved. Positioned via inline
  // top/left (not CSS :hover) so it can track mousemove, and un-hidden
  // only for the duration of the hover.
  function initHoverEasterEgg() {
    const titleblock = document.getElementById('titleblock');
    const egg = document.getElementById('hoverEasterEgg');
    if (!titleblock || !egg) return;

    function moveTo(e) {
      egg.style.left = e.clientX + 12 + 'px';
      egg.style.top = e.clientY + 12 + 'px';
    }

    titleblock.addEventListener('mouseenter', (e) => {
      egg.hidden = false;
      moveTo(e);
    });
    titleblock.addEventListener('mousemove', moveTo);
    titleblock.addEventListener('mouseleave', () => {
      egg.hidden = true;
    });
  }

  // "Download playlist metadata CSV" - an action, not a setting. The URL
  // box pre-fills from the active tab when it's a set page, so it's one
  // click from there. The actual work runs in the SoundCloud tab's
  // content script (content/features/playlistExport.js, which has
  // same-origin access to soundcloud.com and the API helpers), and the
  // file is saved by background.js - so the download still completes even
  // if this popup closes mid-export; only this status line is lost.
  const SET_URL_RE = /^https:\/\/(?:www\.|m\.)?soundcloud\.com\/[^/?#]+\/sets\/[^/?#]+(?:\/s-[A-Za-z0-9]+)?\/?(?:[?#].*)?$/;

  function setExportStatus(text, kind) {
    const el = document.getElementById('playlistExportStatus');
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || '';
    el.className = 'export-status' + (kind ? ' export-status--' + kind : '');
  }

  function getActiveTab() {
    return new Promise((resolve) => {
      if (!window.chrome || !chrome.tabs) return resolve(null);
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => resolve((tabs && tabs[0]) || null));
    });
  }

  function sendToTab(tabId, message) {
    return new Promise((resolve) => {
      chrome.tabs.sendMessage(tabId, message, { frameId: 0 }, (response) => {
        if (chrome.runtime.lastError) resolve({ ok: false, noReceiver: true, error: chrome.runtime.lastError.message });
        else resolve(response || { ok: false, error: 'no response from the SoundCloud tab' });
      });
    });
  }

  function describeResult(r) {
    const lines = [`wrote ${r.rows} row${r.rows === 1 ? '' : 's'} → ${r.filename}`];
    if (typeof r.trackCount === 'number' && r.trackCount !== r.rows) {
      lines.push(`heads up: set says ${r.trackCount} tracks`);
    }
    if (r.unresolved.length) {
      const list = r.unresolved.map((u) => `#${u.position}${u.id ? ' (id ' + u.id + ')' : ''}`).join(', ');
      lines.push(`${r.unresolved.length} track${r.unresolved.length === 1 ? '' : 's'} couldn't be resolved (rows kept, mostly empty): ${list}`);
    } else {
      lines.push('0 unresolved tracks');
    }
    return lines.join('\n');
  }

  async function initPlaylistExport() {
    const input = document.getElementById('playlistExportUrl');
    const btn = document.getElementById('playlistExportBtn');
    if (!input || !btn) return;

    const activeTab = await getActiveTab();
    if (activeTab && SET_URL_RE.test(activeTab.url || '') && !input.value) input.value = activeTab.url;

    async function runExport() {
      const url = input.value.trim();
      if (!SET_URL_RE.test(url)) {
        setExportStatus("that's not a SoundCloud set URL (soundcloud.com/<user>/sets/<name>)", 'error');
        return;
      }
      const tab = await getActiveTab();
      if (!tab || !/^https:\/\/(?:www\.|m\.)?soundcloud\.com\//.test(tab.url || '')) {
        setExportStatus('open a soundcloud.com tab first - the export runs from there', 'error');
        return;
      }
      btn.disabled = true;
      setExportStatus('gathering tracks…');
      try {
        const r = await sendToTab(tab.id, { type: 'scsm:export-playlist-csv', url });
        if (r.ok) {
          setExportStatus(describeResult(r), r.unresolved.length ? 'warn' : 'ok');
        } else if (r.noReceiver) {
          setExportStatus('reload the SoundCloud tab (the extension was updated since it loaded), then try again', 'error');
        } else {
          setExportStatus(r.error, 'error');
        }
      } finally {
        btn.disabled = false;
      }
    }

    btn.addEventListener('click', runExport);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        runExport();
      }
    });
  }

  init();
  initGenreInput();
  initHoverEasterEgg();
  initPlaylistExport();
})();
