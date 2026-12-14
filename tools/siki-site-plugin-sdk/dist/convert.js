"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.THREAD_COLUMNS = exports.SUBJECT_COLUMNS = void 0;
exports.checkRef = checkRef;
exports.escapeField = escapeField;
exports.formatDateText = formatDateText;
exports.hostMatchesDomains = hostMatchesDomains;
exports.isSafeKey = isSafeKey;
exports.isSafePostId = isSafePostId;
exports.isSafeThreadKey = isSafeThreadKey;
exports.threadTotal = threadTotal;
exports.toDatText = toDatText;
exports.toSubjectText = toSubjectText;
// Pure conversion from plugin results to the dat / subject.txt lines Siki parses.
// Siki and the SDK test helpers share this module. See docs/Site_Plugin_V1_Plan.md §6.

/** Board keys become folder names, so keep them compact and path-safe. */
function isSafeKey(key) {
  return typeof key === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(key) && key !== '.' && key !== '..';
}

/**
 * Post ids (seq) are never file names; they may carry opaque site tokens such as base64
 * (+, /, =) in addition to safe key characters, up to 128 characters.
 */
function isSafePostId(key) {
  return typeof key === 'string' && /^[A-Za-z0-9_.+/=-]{1,128}$/.test(key) && key !== '.' && !key.includes('..');
}

/**
 * Thread keys become file names; percent-encoded URL slugs (such as non-ASCII names) and
 * URI-safe filename characters are allowed up to 200 characters.
 */
function isSafeThreadKey(key) {
  return typeof key === 'string' && key.length >= 1 && key.length <= 200 && /^(?:[A-Za-z0-9_.!~'()-]|%[0-9A-Fa-f]{2})+$/.test(key) && key !== '.' && key !== '..';
}

/** True when the host, without port, is one of the domains or a subdomain of one. */
function hostMatchesDomains(host, domains) {
  const name = String(host || '').toLowerCase().replace(/:\d+$/, '');
  return domains.some(d => name === d || name.endsWith('.' + d));
}

/** Returns a reason when a plugin's SiteRef cannot be used, else undefined. */
function checkRef(ref, domains) {
  if (!ref) return 'no reference';
  if (ref.type !== 'board' && ref.type !== 'thread') return `unknown type ${JSON.stringify(ref.type)}`;
  if (typeof ref.host !== 'string' || !hostMatchesDomains(ref.host, domains)) return `host ${JSON.stringify(ref.host)} is outside the plugin domains`;
  if (!isSafeKey(ref.board)) return `invalid board ${JSON.stringify(ref.board)}`;
  if (ref.type === 'thread') {
    if (!isSafeThreadKey(ref.threadkey)) return `invalid threadkey ${JSON.stringify(ref.threadkey)}`;
    if (ref.res !== undefined && !(Number.isInteger(ref.res) && ref.res >= 1)) return `invalid res ${JSON.stringify(ref.res)}`;
    if (ref.postId !== undefined && !isSafePostId(ref.postId)) return `invalid postId ${JSON.stringify(ref.postId)}`;
  }
}

/** Drops line breaks and the dat field delimiter from an HTML field. */
function escapeField(value) {
  return String(value ?? '').replace(/\r?\n|\r/g, '').replace(/<>/g, '&lt;&gt;');
}

/** Turns plain text into a field; Siki turns &lt; and &gt; back when it reads titles. */
function escapeText(value) {
  return String(value ?? '').replace(/\r?\n|\r/g, ' ').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
const finiteOrEmpty = n => typeof n === 'number' && Number.isFinite(n) ? n : '';

/**
 * Columns of a subject line, in order; the adapter's dsv_board_header matches it.
 * Siki copies the last four as they are and shows the names as text.
 */
const SUBJECT_COLUMNS = exports.SUBJECT_COLUMNS = ['threadkey', 'title_resnum', 'pubdate', 'speed', 'lastres_unix', 'location', 'publisher', 'boardname', 'thumb'];

/** Plain text that Siki shows as text: no line breaks and no field delimiter. */
function plainField(value) {
  return typeof value === 'string' ? value.replace(/[\r\n]+/g, ' ').replace(/<>/g, '< >').trim() : '';
}

/** An absolute http(s) URL in its normalized form, else undefined. */
function httpUrl(value) {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
  } catch {}
}
function toSubjectText(rows) {
  const warnings = [];
  const lines = [];
  if (!Array.isArray(rows)) return {
    text: '',
    warnings: ['getThreadList did not return an array']
  };
  rows.forEach((row, i) => {
    if (!isSafeThreadKey(row?.threadkey)) return warnings.push(`row ${i}: invalid threadkey ${JSON.stringify(row?.threadkey)}`);
    if (typeof row.title !== 'string' || !row.title.trim()) return warnings.push(`row ${i}: empty title`);
    const resCount = Number.isInteger(row.resCount) && row.resCount >= 0 ? row.resCount : 0;
    const updated = typeof row.updatedAt === 'number' && Number.isFinite(row.updatedAt) ? Math.floor(row.updatedAt / 1000) : '';
    const url = httpUrl(row.url);
    if (row.url !== undefined && !url) warnings.push(`row ${i}: url is not an http(s) URL`);
    const thumbnail = httpUrl(row.thumbnail);
    if (row.thumbnail !== undefined && !thumbnail) warnings.push(`row ${i}: thumbnail is not an http(s) URL`);
    const fields = [row.threadkey, `${escapeText(row.title.trim())} (${resCount})`, finiteOrEmpty(row.createdAt), finiteOrEmpty(row.speed), updated, url ?? '', plainField(row.author), plainField(row.boardName), thumbnail ?? ''];
    // Rows without the optional columns keep the five-column form.
    while (fields.length > 5 && fields[fields.length - 1] === '') fields.pop();
    lines.push(fields.join('<>'));
  });
  return {
    text: lines.join('\n'),
    warnings
  };
}
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
const pad = n => String(n).padStart(2, '0');

/** Local time as yyyy/MM/dd(曜) HH:mm:ss, the form Siki's date parser reads. */
function formatDateText(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}(${WEEKDAYS[d.getDay()]}) ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * Columns of a dat line, in order; the adapter's dsv_thread_header matches it. The
 * timestamp and seq columns are optional; Siki ignores an empty timestamp column.
 */
const THREAD_COLUMNS = exports.THREAD_COLUMNS = ['num', 'namew', 'mail', 'dateid', 'body', 'title', 'timestamp', 'seq', 'good', 'bad'];
const voteCount = n => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
function datLine(post, title, warnings) {
  const postedAt = typeof post.postedAt === 'number' && Number.isFinite(post.postedAt) ? post.postedAt : undefined;
  const date = post.dateText ?? (postedAt !== undefined ? formatDateText(postedAt) : '');
  const dateid = post.id && !post.deleted ? `${date} ID:${post.id}`.trim() : date;
  const fields = [post.num, escapeField(post.name), escapeField(post.mail), escapeField(dateid), escapeField(post.body), post.num === 1 ? escapeText(title ?? '') : ''];
  let postId;
  if (post.postId !== undefined) {
    if (isSafePostId(post.postId)) postId = post.postId;else warnings.push(`post ${post.num}: invalid postId ${JSON.stringify(post.postId)}`);
  }
  const up = voteCount(post.votes?.up),
    down = voteCount(post.votes?.down);
  const votes = up !== undefined || down !== undefined;
  if (postedAt !== undefined || postId !== undefined || votes) fields.push(postedAt ?? '');
  if (postId !== undefined || votes) fields.push(postId ?? '');
  if (votes) fields.push(up ?? '', down ?? '');
  return fields.join('<>');
}

/**
 * Places posts at (num - 1). When the first post sent is not number 1, the text starts
 * with %%IDX_OFFSET=n%% because Siki discards dat text whose first line has no fields;
 * empty lines in between keep the stored posts.
 */
function toDatText(page) {
  const warnings = [];
  if (!page || !Array.isArray(page.posts)) return {
    text: '',
    warnings: ['getThread did not return posts']
  };
  const byNum = new Map();
  for (const post of page.posts) {
    if (!(Number.isInteger(post?.num) && post.num >= 1)) {
      warnings.push(`invalid post number ${JSON.stringify(post?.num)}`);
      continue;
    }
    if (byNum.has(post.num)) warnings.push(`duplicate post number ${post.num}`);
    byNum.set(post.num, post);
  }
  if (!byNum.size) return {
    text: '',
    warnings
  };
  const nums = [...byNum.keys()];
  const first = Math.min(...nums);
  const last = Math.max(...nums);
  const lines = [];
  for (let n = first; n <= last; n++) {
    const post = byNum.get(n);
    lines.push(post ? datLine(post, page.title, warnings) : '');
  }
  const prefix = first > 1 ? `%%IDX_OFFSET=${first - 1}%%` : '';
  return {
    text: prefix + lines.join('\n'),
    warnings
  };
}

/**
 * The number of posts a partial thread has (siki.thread.partial): ThreadPage.total, but
 * never fewer than the highest post number returned. Undefined when neither is known.
 */
function threadTotal(page, warnings = []) {
  let highest = 0;
  for (const post of Array.isArray(page?.posts) ? page.posts : []) {
    if (Number.isInteger(post?.num) && post.num > highest) highest = post.num;
  }
  const total = page?.total;
  if (total === undefined) return highest || undefined;
  if (!Number.isInteger(total) || total < 0) {
    warnings.push(`invalid total ${JSON.stringify(total)}`);
    return highest || undefined;
  }
  if (total < highest) warnings.push(`total ${total} is less than post ${highest}`);
  return Math.max(total, highest) || undefined;
}