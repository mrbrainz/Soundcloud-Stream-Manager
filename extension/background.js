// Extension service worker. Its only job: save a CSV built by
// content/features/playlistExport.js through the browser's normal download
// flow - content scripts can't call chrome.downloads themselves.
//
// Uses a data: URL, not a blob: URL - MV3 service workers have no
// URL.createObjectURL, so a blob: URL can't be minted here.
'use strict';

// UTF-8 BOM first so Excel opens the file as UTF-8 rather than guessing a
// legacy codepage (titles routinely carry non-ASCII characters).
function csvToDataUrl(csv) {
  const bytes = new TextEncoder().encode('﻿' + csv);
  let binary = '';
  const CHUNK = 0x8000; // String.fromCharCode.apply has an argument-count limit
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return 'data:text/csv;charset=utf-8;base64,' + btoa(binary);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== 'scsm:download-csv') return false;
  chrome.downloads.download(
    { url: csvToDataUrl(String(message.csv || '')), filename: String(message.filename || 'playlist.csv'), saveAs: false },
    (downloadId) => {
      if (chrome.runtime.lastError || downloadId === undefined) {
        sendResponse({ ok: false, error: (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'download was not started' });
      } else {
        sendResponse({ ok: true, downloadId });
      }
    }
  );
  return true; // async sendResponse
});
