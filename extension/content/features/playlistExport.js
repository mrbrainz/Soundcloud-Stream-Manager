// "Download playlist metadata CSV" - a one-shot popup ACTION, not a
// live-applied toggle like every other feature file here, so it doesn't
// subscribe to SCSMDom.onScan()/SCSMSettings.onChange(). The popup sends
// {type: 'scsm:export-playlist-csv', url} to this tab's top frame; this
// file gathers the set's track metadata, builds the CSV, and hands it to
// background.js (the service worker - the only context with
// chrome.downloads) to save through the browser's normal download flow.
//
// Where the data comes from: the set page's own server-rendered
// `window.__sc_hydration = [...]` <script>, fetched fresh and parsed here,
// rather than read via content/mainWorldBridge.js from the LIVE page's
// window.__sc_hydration. Two reasons, both live-verified:
// - SoundCloud is an SPA: after an in-app navigation, the live global
//   still describes whatever page was loaded first, not the set the user
//   is now looking at (or typed into the popup).
// - SoundCloud's own bundle hydrates stub tracks into that live array
//   in place as it renders, so what a main-world read sees depends on
//   timing/scroll position. The fetched HTML is the same every time.
// Parsing the fetched HTML also works for any set URL, not just the one
// currently open in this tab.
//
// Stub tracks (entries that are null or carry only id/kind/policy) are
// resolved in batches through api-v2's /tracks?ids= endpoint (see
// SCSMApi.getTracksByIds), passing the set's own playlistId/secret token
// so tracks only reachable through a private set still resolve.
(function () {
  'use strict';

  // Only the top frame answers - SoundCloud renders standalone pages
  // inside a same-origin iframe, and content scripts run in all_frames.
  if (window.top !== window) return;

  const COLUMNS = [
    'position',
    'track_id',
    'title',
    'artist_username',
    'permalink_url',
    'downloadable',
    'download_url',
    'purchase_url',
    'duration_ms',
    'created_at',
    'genre',
    'playback_count',
    'likes_count',
  ];

  // https://soundcloud.com/<user>/sets/<set-slug>[/<secret-token>]
  const SET_URL_RE = /^https:\/\/(?:www\.|m\.)?soundcloud\.com\/[^/?#]+\/sets\/([^/?#]+)(?:\/(s-[A-Za-z0-9]+))?\/?(?:[?#].*)?$/;

  function isSetUrl(url) {
    return SET_URL_RE.test(String(url || '').trim());
  }

  function setSlugFromUrl(url) {
    const m = String(url || '').trim().match(SET_URL_RE);
    return m ? m[1] : null;
  }

  // ---- CSV ----

  function cell(value) {
    if (value === null || value === undefined) return '""';
    return '"' + String(value).replace(/"/g, '""') + '"';
  }

  function stripQuery(url) {
    if (typeof url !== 'string' || !url) return null;
    return url.split(/[?#]/)[0];
  }

  function nonEmptyString(v) {
    return typeof v === 'string' && v.trim() !== '' ? v : null;
  }

  function finiteNumber(v) {
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  }

  // One CSV row's values, in COLUMNS order. `track` may be a full track
  // object, a bare stub ({id}), or null - missing fields become empty
  // cells, never "null"/"undefined".
  function rowValues(position, track) {
    const t = track || {};
    return [
      position,
      finiteNumber(t.id),
      nonEmptyString(t.title),
      t.user ? nonEmptyString(t.user.username) : null,
      stripQuery(nonEmptyString(t.permalink_url)),
      typeof t.downloadable === 'boolean' ? String(t.downloadable) : null,
      // Never invented: only whatever the track object itself carries
      // (api-v2 has stopped returning download_url at all - see
      // SCSMApi.getDownloadRedirectUrl - so this is usually empty).
      nonEmptyString(t.download_url),
      nonEmptyString(t.purchase_url),
      finiteNumber(t.duration),
      nonEmptyString(t.created_at),
      nonEmptyString(t.genre),
      finiteNumber(t.playback_count),
      finiteNumber(t.likes_count),
    ];
  }

  // Excel needs CRLF and a BOM (the BOM is added by background.js when it
  // encodes the bytes, so this stays a plain string).
  function buildCsv(tracks) {
    const lines = [COLUMNS.map(cell).join(',')];
    tracks.forEach((track, i) => lines.push(rowValues(i + 1, track).map(cell).join(',')));
    return lines.join('\r\n') + '\r\n';
  }

  function slugify(s) {
    return String(s || '')
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80);
  }

  function localDateStamp(date) {
    const d = date || new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function makeFilename(title, url, date) {
    const slug = slugify(title) || slugify(setSlugFromUrl(url)) || 'set';
    return `playlist-${slug}-${localDateStamp(date)}.csv`;
  }

  // ---- hydration ----

  // Pulls the `window.__sc_hydration = [...];` array out of a set page's
  // HTML. Returns null if the page has none.
  function parseHydrationFromHtml(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    for (const script of doc.querySelectorAll('script')) {
      const text = script.textContent || '';
      const at = text.indexOf('__sc_hydration');
      if (at === -1) continue;
      const start = text.indexOf('[', at);
      const end = text.lastIndexOf(']');
      if (start === -1 || end <= start) continue;
      try {
        const parsed = JSON.parse(text.slice(start, end + 1));
        if (Array.isArray(parsed)) return parsed;
      } catch (e) {
        // keep looking - not the script we want
      }
    }
    return null;
  }

  function isHydratedTrack(t) {
    return !!(t && typeof t.id === 'number' && typeof t.title === 'string');
  }

  function exportError(message) {
    const err = new Error(message);
    err.isExportError = true;
    return err;
  }

  async function fetchSetHydration(url) {
    let res;
    try {
      res = await fetch(url, { credentials: 'include' });
    } catch (e) {
      throw exportError(`Couldn't load the set page: ${e.message}`);
    }
    if (!res.ok) throw exportError(`Couldn't load the set page (HTTP ${res.status}).`);
    const hydration = parseHydrationFromHtml(await res.text());
    if (!hydration) throw exportError('That page has no __sc_hydration data - is it a real SoundCloud set page?');
    const playlistEntry = hydration.find((e) => e && e.hydratable === 'playlist');
    if (!playlistEntry || !playlistEntry.data) {
      throw exportError('That page has hydration data but no playlist in it - is the set private or deleted?');
    }
    const apiClient = hydration.find((e) => e && e.hydratable === 'apiClient');
    return {
      playlist: playlistEntry.data,
      clientId: (apiClient && apiClient.data && apiClient.data.id) || null,
    };
  }

  // Gathers every track of the set in playlist order. Returns
  // {title, trackCount, tracks, unresolved} where `tracks` has one entry
  // per position (a full track object, a bare {id} stub, or null) and
  // `unresolved` lists the positions that never got full metadata.
  async function gatherPlaylist(url) {
    const { playlist, clientId } = await fetchSetHydration(url);
    const secretToken = playlist.secret_token || null;
    const trackCount = finiteNumber(playlist.track_count);
    let tracks = Array.isArray(playlist.tracks) ? playlist.tracks.slice() : [];

    // A null entry has no id to resolve, and the list can be shorter than
    // track_count - in either case ask the API for the set's full id list.
    if (tracks.some((t) => !t || typeof t.id !== 'number') || (trackCount !== null && tracks.length < trackCount)) {
      const result = await window.SCSMApi.getPlaylistTrackIds(playlist.id, { secretToken, clientId });
      if (!result.ok) throw exportError(`Couldn't load the set's track list (${result.error}).`);
      const byId = new Map(tracks.filter((t) => t && typeof t.id === 'number').map((t) => [t.id, t]));
      tracks = result.ids.map((id) => byId.get(id) || { id });
    }

    const stubIds = tracks.filter((t) => t && typeof t.id === 'number' && !isHydratedTrack(t)).map((t) => t.id);
    if (stubIds.length) {
      const result = await window.SCSMApi.getTracksByIds(stubIds, {
        playlistId: playlist.id,
        secretToken,
        clientId,
      });
      if (!result.ok) throw exportError(`Couldn't resolve ${stubIds.length} stub track(s) (${result.error}).`);
      const resolved = new Map(result.tracks.filter(isHydratedTrack).map((t) => [t.id, t]));
      tracks = tracks.map((t) => (t && resolved.has(t.id) ? resolved.get(t.id) : t));
    }

    const unresolved = [];
    tracks.forEach((t, i) => {
      if (!isHydratedTrack(t)) unresolved.push({ position: i + 1, id: t && typeof t.id === 'number' ? t.id : null });
    });
    return { title: playlist.title || null, trackCount, tracks, unresolved };
  }

  function sendToBackground(message) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
        } else {
          resolve(response || { ok: false, error: 'no response from the extension background worker' });
        }
      });
    });
  }

  async function exportPlaylistCsv(url) {
    url = String(url || '').trim();
    if (!isSetUrl(url)) throw exportError("That's not a SoundCloud set URL (expected soundcloud.com/<user>/sets/<name>).");
    const { title, trackCount, tracks, unresolved } = await gatherPlaylist(url);
    const filename = makeFilename(title, url);
    const download = await sendToBackground({ type: 'scsm:download-csv', filename, csv: buildCsv(tracks) });
    if (!download.ok) throw exportError(`Download failed: ${download.error}`);
    return { ok: true, filename, title, rows: tracks.length, trackCount, unresolved };
  }

  if (window.chrome && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (!message || message.type !== 'scsm:export-playlist-csv') return false;
      exportPlaylistCsv(message.url)
        .then(sendResponse)
        .catch((e) => {
          if (!e.isExportError) console.error('[SCSM playlistExport]', e);
          sendResponse({ ok: false, error: e.message || String(e) });
        });
      return true; // async sendResponse
    });
  }

  // Exposed for the mock test harness (test/fixtures/playlistexport-selfcheck.html).
  window.SCSMPlaylistExport = {
    COLUMNS,
    isSetUrl,
    buildCsv,
    makeFilename,
    parseHydrationFromHtml,
    gatherPlaylist,
    exportPlaylistCsv,
  };
})();
