// Parse Google Sheets tab URLs.

const ID_RE = /\/spreadsheets\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)/;

/**
 * @param {string | undefined | null} url
 * @returns {{ spreadsheetId: string, gid: number | null } | null}
 */
export function parseSheetUrl(url) {
  if (!url) return null;
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.hostname !== 'docs.google.com') return null;
  const m = u.pathname.match(ID_RE);
  if (!m) return null;
  const gidStr = new URLSearchParams(u.hash.replace(/^#/, '')).get('gid') ?? u.searchParams.get('gid');
  const gid = gidStr != null && /^\d+$/.test(gidStr) ? Number(gidStr) : null;
  return { spreadsheetId: m[1], gid };
}

/** @param {string | undefined | null} url */
export function isSheetsUrl(url) {
  return parseSheetUrl(url) !== null;
}
