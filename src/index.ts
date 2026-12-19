// Siki site plugin for あにまん掲示板 (bbs.animanch.com).
//
//   https://bbs.animanch.com/                            → board all (all categories)
//   https://bbs.animanch.com/(category|archive|update)/  → board all
//   https://bbs.animanch.com/(category|archive|update)<n>/ → board <n>
//   https://bbs.animanch.com/board/<id>/[?res=<num>]     → thread <id>[, res <num>]
//
// Board and thread keys match the built-in interpreter ("all" or numeric category id,
// numeric thread id), so logs it stored continue directly. When a thread URL is opened
// directly, its board is read from the store or from the thread page's breadcrumb (and
// Siki's legacyBoard reads the built-in t2b.json so existing logs keep their board).
//
// Writing needs no sign-in: replies and new threads post to /inc/comment.php (after
// ?preCheck), attached images upload to /upload/ after the text post succeeds, and up
// votes post to /inc/comment.php.

import type {
  BoardInfo, BoardMenuCategory, BoardMenuEntry, BoardRef, FetchResult, Post, PostContext, PostDraft, PostFile,
  PostResult, SiteContext, SitePlugin, SiteRef, ThreadDraft, ThreadFetchOptions, ThreadPage, ThreadRef, ThreadRow,
  VoteKind, VoteResult,
} from '@romtenma/siki-site-plugin-sdk'

export const HOST = 'bbs.animanch.com'
const ORIGIN = `https://${HOST}`
export const ALL_BOARD = 'all'
const NONAME = '二次元好きの匿名さん'
const BOARDS_KEPT = 3000
const THREAD_CACHE_TTL = 10_000
const THREAD_CACHE_MAX = 20

const COMMENT_POST_URL = `${ORIGIN}/inc/comment.php`
const UPLOAD_URL = `${ORIGIN}/upload/`

const BOARD_RE = /^(?:all|\d{1,6})$/
const CATEGORY_RE = /^\d{1,6}$/
const KEY_RE = /^\d{1,12}$/

const threadOk = (ref: ThreadRef) => ref.host === HOST && BOARD_RE.test(ref.board) && KEY_RE.test(ref.threadkey)

export const boardUrl = (board: string) => board === ALL_BOARD ? `${ORIGIN}/` : `${ORIGIN}/category${board}/`
export const archiveUrl = (board: string, page = 1) =>
  `${ORIGIN}/archive${board === ALL_BOARD ? '' : board}/${page > 1 ? `page:${page}` : ''}`
export const threadUrl = (key: string, res?: number) =>
  `${ORIGIN}/board/${key}/${res && Number.isInteger(res) && res >= 1 ? `?res=${res}` : ''}`

const decodeEntities = (s: string) => s
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&')

export const plainText = (html: string) =>
  decodeEntities(html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]*>/g, ''))
    .replace(/[ \t\r\n\f\v]+/g, ' ')
    .replace(/^ | $/g, '')

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土']
const pad = (n: number) => String(n).padStart(2, '0')

/** Parses "2026/12/14(月) 12:34:56" or "26/12/14(月) 12:34:56" as Japan time (UTC+9). */
export function siteTime(text: string): { ms: number, text: string } | undefined {
  const m = text.match(/(\d{2,4})\/(\d{1,2})\/(\d{1,2})(?:\(([^)]*)\))?\s*(\d{1,2}):(\d{2}):(\d{2})/)
  if (!m) return
  const year = m[1].length === 2 ? 2000 + Number(m[1]) : Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const hour = Number(m[5])
  const min = Number(m[6])
  const sec = Number(m[7])
  const ms = Date.UTC(year, month - 1, day, hour - 9, min, sec)
  const jst = new Date(ms + 9 * 3600_000)
  const dow = m[4] || WEEKDAYS[jst.getUTCDay()]
  return {
    ms,
    text: `${year}/${pad(month)}/${pad(day)}(${dow}) ${pad(hour)}:${pad(min)}:${pad(sec)}`,
  }
}

/** End index after the matching closing tag of a nested element starting at `start`. */
export function elementEnd(html: string, start: number, tag: string): number {
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi')
  re.lastIndex = start
  let depth = 0
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[1] ? -1 : 1
    if (depth === 0) return re.lastIndex
  }
  return html.length
}

function innerOf(html: string, open: RegExp, tag: string): string | undefined {
  const m = open.exec(html)
  if (!m) return
  const end = elementEnd(html, m.index, tag)
  return html.slice(m.index + m[0].length, end).replace(new RegExp(`</${tag}>\\s*$`, 'i'), '')
}

function normalizeUrl(raw: string | undefined): string | undefined {
  if (!raw) return
  const cleaned = decodeEntities(raw.trim()).replace(/^['"]|['"]$/g, '')
  if (!cleaned) return
  try {
    const u = new URL(cleaned, ORIGIN)
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.href
  } catch { /* ignore */ }
}

/** Extracts the numeric category id from a thread page's breadcrumb. */
export function extractCategoryFromThread(html: string): string | undefined {
  const patterns = [
    /<a\b[^>]*\bhref=["'](?:https?:\/\/bbs\.animanch\.com)?\/category(\d{1,6})\/?["'][^>]*\bitemprop=["']url["']/i,
    /<a\b[^>]*\bitemprop=["']url["'][^>]*\bhref=["'](?:https?:\/\/bbs\.animanch\.com)?\/category(\d{1,6})\/?["']/i,
    /<a\b[^>]*\bhref=["'](?:https?:\/\/bbs\.animanch\.com)?\/category(\d{1,6})\/?["'][^>]*>[\s\S]{0,120}?カテゴリ/i,
  ]
  for (const re of patterns) {
    const id = html.match(re)?.[1]
    if (id && CATEGORY_RE.test(id)) return id
  }
}

/** Extracts the page title before "｜", as the built-in interpreter did. */
export function parsePageTitle(html: string): string | undefined {
  const raw = html.match(/<title>([\s\S]*?)<\/title>/i)?.[1]
  if (!raw) return
  const before = raw.split('｜')[0]
  return plainText(before) || undefined
}

/** Parses an archive page (/archive/ or /archive<n>/) into thread rows. */
export function parseThreadList(html: string): ThreadRow[] {
  const rows: ThreadRow[] = []
  const seen = new Set<string>()
  const links = [...html.matchAll(/<a\b[^>]*\bhref=["'](?:https?:\/\/bbs\.animanch\.com)?\/board\/(\d{1,12})\/?["'][^>]*>/gi)]
  for (let i = 0; i < links.length; i++) {
    const m = links[i]
    const key = m[1]
    if (seen.has(key)) continue
    const start = m.index!
    const aEnd = elementEnd(html, start, 'a')
    let block = html.slice(start, aEnd)
    const countRe = /<p\b[^>]*\bclass=["'][^"']*\bthreadCount\b[^"']*["'][^>]*>\s*(\d+)\s*<\/p>/i
    if (!countRe.test(block)) {
      const nextStart = links[i + 1]?.index ?? html.length
      const liClose = html.indexOf('</li>', start)
      const fallbackEnd = liClose >= 0 && liClose < nextStart ? liClose : nextStart
      block = html.slice(start, fallbackEnd)
    }

    const countMatch = block.match(countRe)
    if (!countMatch) continue

    const spans = [...block.matchAll(/<span\b[^>]*>([\s\S]*?)<\/span>/gi)].map(s => plainText(s[1]))
    let title = ''
    let createdAt: number | undefined
    for (const s of spans) {
      const parsed = siteTime(s)
      if (parsed && createdAt === undefined) {
        createdAt = parsed.ms
      } else if (!title && s) {
        title = s
      }
    }
    if (!title) continue

    seen.add(key)
    const row: ThreadRow = { threadkey: key, title, resCount: Number(countMatch[1]) }
    if (createdAt !== undefined) row.createdAt = createdAt

    const bgThumb = block.match(/background-image\s*:\s*url\(([^)]+)\)/i)?.[1]
    const imgThumb = block.match(/<img\b[^>]*\s(?:data-src|src)=["']([^"']+)["']/i)?.[1]
    const thumb = normalizeUrl(bgThumb ?? imgThumb)
    if (thumb) row.thumbnail = thumb

    rows.push(row)
  }
  return rows
}

/** Formats a post's HTML body into Siki's dat HTML, matching the built-in interpreter. */
export function formatBody(rawHtml: string): string {
  let body = rawHtml.replace(/<!--[\s\S]*?-->/g, '')
  body = body.replace(/(?:<br\s*\/?>)?\s*<div\b[^>]*\bclass=["'][^"']*\breply\b[^"']*["'][^>]*>[\s\S]*$/i, '')
  body = body.replace(/<p\b[^>]*\bclass=["'][^"']*\bimginfo\b[^"']*["'][^>]*>[\s\S]*?<\/p>/gi, '')
  body = body.replace(
    /<blockquote\b[^>]*\bclass=["'][^"']*\btwitter-tweet\b[^"']*["'][\s\S]*?<a\b[^>]*\bhref=["'](?:https?:)?\/\/(?:twitter|x)\.com\/([^?"']+)[\s\S]*?<\/blockquote>/gi,
    'https://twitter.com/$1<br>',
  )
  body = body.replace(
    /<blockquote\b[^>]*\bclass=["'][^"']*\bogp\b[^"']*["'][\s\S]*?<a\b[^>]*\bhref=["'](https?:\/\/[^"']+)["'][\s\S]*?<\/blockquote>/gi,
    '$1<br>',
  )
  body = body.replace(
    /<div\b[^>]*\bid=["']sm(\d+)["'][^>]*>[\s\S]*?<\/div>/gi,
    'https://www.nicovideo.jp/watch/sm$1<br>',
  )
  body = body.replace(
    /<a\b[^>]*\bclass=["'][^"']*\byoutube\b[^"']*["'][^>]*\bdata=["']([^"']+)["'][^>]*>[\s\S]*?<\/a>/gi,
    'https://www.youtube.com/watch?v=$1 ',
  )
  body = body.replace(
    /<a\b[^>]*\bhref=["']((?:https?:\/\/bbs\.animanch\.com)?\/(?:storage\/|arc\/)?(?:img|thumb_m)\/[\d\/]+(?:\.[a-z0-9]+)?)["'][^>]*>[\s\S]*?<\/a>/gi,
    (_, href: string) => {
      const full = href.startsWith('http') ? href : `${ORIGIN}${href}`
      return `${full.replace(/\/thumb_m\//g, '/img/')} `
    },
  )
  body = body.replace(/\/thumb_m\//g, '/img/')
  body = body.replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, '$1\n')
  body = body.replace(/<br\s*\/?>/gi, '\n')
  body = body.replace(/<\/?div\b[^>]*>/gi, '')
  body = body.replace(/&#0?39;/g, "'")
  body = body.trim().replace(/\r?\n/g, '<br>')
  return body
}

/** Parses one <li id="resN"> block. */
export function parsePost(num: number, inner: string): Post | undefined {
  const nameHtml = inner.match(/<span\b[^>]*\bclass=["'][^"']*\bresname\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1]
  const dateMatch = inner.match(/<span\b[^>]*\bclass=["'][^"']*\bresposted\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)
  if (nameHtml === undefined || !dateMatch) return

  const parsedTime = siteTime(plainText(dateMatch[1]))
  const goodRaw = inner.match(/<span\b[^>]*\bclass=["'][^"']*\bvcount\b[^"']*["'][^>]*>\s*(\d*)\s*<\/span>/i)?.[1]

  let bodyHtml = innerOf(inner, /<div\b[^>]*\bclass=["'][^"']*\bresbody\b[^"']*["'][^>]*>/i, 'div')
  if (bodyHtml === undefined) {
    const headerMatch = /<div\b[^>]*\bclass=["'][^"']*\bresheader\b[^"']*["'][^>]*>/i.exec(inner)
    if (headerMatch) {
      bodyHtml = inner.slice(elementEnd(inner, headerMatch.index, 'div'))
    } else {
      const afterVote = inner.match(/<\/button>\s*<\/div>([\s\S]*)$/i)?.[1]
      if (afterVote !== undefined) {
        bodyHtml = afterVote
      } else {
        const afterDate = dateMatch.index! + dateMatch[0].length
        bodyHtml = inner.slice(afterDate)
      }
    }
  }

  const post: Post = {
    num,
    name: escapeHtml(plainText(nameHtml)) || NONAME,
    body: formatBody(bodyHtml),
  }
  if (parsedTime) {
    post.postedAt = parsedTime.ms
    post.dateText = parsedTime.text
  }
  if (goodRaw && /^\d+$/.test(goodRaw)) {
    post.votes = { up: Number(goodRaw) }
  }
  return post
}

export type ParsedThread = {
  title?: string
  category?: string
  posts: Post[]
}

/** Parses a thread page (/board/<id>/). */
export function parseThreadPage(html: string): ParsedThread {
  const title = parsePageTitle(html)
  const category = extractCategoryFromThread(html)
  const posts: Post[] = []
  const seen = new Set<number>()
  const open = /<li\b[^>]*\bid=["']res(\d+)["'][^>]*>/gi
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const num = Number(m[1])
    const end = elementEnd(html, m.index, 'li')
    const inner = html.slice(m.index + m[0].length, end).replace(/<\/li>\s*$/i, '')
    open.lastIndex = end
    if (!Number.isInteger(num) || num < 1 || seen.has(num)) continue
    const post = parsePost(num, inner)
    if (post) {
      seen.add(num)
      posts.push(post)
    }
  }
  return { title, category, posts }
}

const fail = (ctx: SiteContext, res: FetchResult) =>
  res.status === 404 || res.status === 410 ? ctx.errors.notFound() : new Error(`HTTP ${res.status}`)

// Short-lived cache for thread HTML fetched during resolveUrl so the immediate getThread avoids a duplicate request.
const threadCache = new Map<string, { at: number, res: FetchResult }>()

function cacheThread(key: string, res: FetchResult) {
  threadCache.delete(key)
  threadCache.set(key, { at: Date.now(), res })
  while (threadCache.size > THREAD_CACHE_MAX) {
    const oldest = threadCache.keys().next().value
    if (oldest === undefined) break
    threadCache.delete(oldest)
  }
}

function takeCachedThread(key: string): FetchResult | undefined {
  const entry = threadCache.get(key)
  threadCache.delete(key)
  if (!entry) return
  if (Date.now() - entry.at <= THREAD_CACHE_TTL) return entry.res
}

export function clearThreadCache() {
  threadCache.clear()
}

type StoredBoards = Record<string, string>

async function storedBoard(ctx: SiteContext, key: string): Promise<string | undefined> {
  const board = (await ctx.store.get<StoredBoards>('boards'))?.[key]
  return board && CATEGORY_RE.test(board) ? board : undefined
}

async function saveBoards(ctx: SiteContext, board: string, keys: string[]) {
  if (!CATEGORY_RE.test(board) || !keys.length) return
  const boards = (await ctx.store.get<StoredBoards>('boards')) ?? {}
  if (keys.every(k => boards[k] === board)) return
  for (const k of keys) {
    delete boards[k]
    boards[k] = board
  }
  const all = Object.keys(boards)
  for (const old of all.slice(0, Math.max(0, all.length - BOARDS_KEPT))) delete boards[old]
  await ctx.store.set('boards', boards)
}

async function lookUpBoard(ctx: SiteContext, key: string): Promise<string> {
  try {
    const res = await ctx.fetch(threadUrl(key))
    if (res.status === 200 && res.text) {
      cacheThread(key, res)
      const category = extractCategoryFromThread(res.text)
      if (category) {
        await saveBoards(ctx, category, [key])
        return category
      }
    }
  } catch (e) {
    ctx.log.warn(`board lookup failed for ${key}: ${e instanceof Error ? e.message : e}`)
  }
  return ALL_BOARD
}

export function readPostError(res: FetchResult): string {
  const m = res.text.match(/<p\b[^>]*>\s*Error:([\s\S]*?)<\/p>([\s\S]*)/i)
  if (m) {
    const head = plainText(m[1])
    const tail = plainText(m[2])
    const combined = [head, tail].filter(Boolean).join('\n')
    if (combined) return combined
  }
  const text = plainText(res.text).slice(0, 300)
  return text || `書き込めませんでした（HTTP ${res.status}）`
}

async function submitPost(
  ctx: PostContext,
  fields: Record<string, string>,
  referer: string,
  file?: PostFile,
  createdBoard?: string,
): Promise<PostResult> {
  const headers = {
    referer,
    origin: ORIGIN,
    'X-Requested-With': 'XMLHttpRequest',
  }
  const pre = await ctx.send(`${COMMENT_POST_URL}?preCheck`, { method: 'POST', headers, body: fields })
  if (pre.status !== 200) {
    return { status: 'error', message: readPostError(pre) }
  }
  const res = await ctx.send(COMMENT_POST_URL, { method: 'POST', headers, body: fields })
  let json: any
  try {
    json = JSON.parse(res.text)
  } catch {
    return { status: 'error', message: readPostError(res) }
  }
  if (!json || typeof json !== 'object') {
    return { status: 'error', message: readPostError(res) }
  }
  if (typeof json.error === 'string' && json.error.trim() && json.thread === undefined && json.number === undefined) {
    return { status: 'error', message: json.error.trim() }
  }

  const threadKeyFromJson =
    (json.thread !== undefined && KEY_RE.test(String(json.thread)) ? String(json.thread) : undefined)
    ?? (typeof json.jump === 'string' ? json.jump.match(/\/board\/(\d{1,12})\b/)?.[1] : undefined)
  const numVal = Number(json.number)
  const num = Number.isInteger(numVal) && numVal >= 1 ? numVal : undefined

  if (file && threadKeyFromJson) {
    try {
      const up = await ctx.send(UPLOAD_URL, {
        method: 'POST',
        headers,
        body: [
          { name: 'upname', value: String(json.number ?? '') },
          { name: 'thread', value: threadKeyFromJson },
          { name: 'file1', file },
        ],
      })
      if (up.status >= 400) {
        ctx.log.warn(`image upload returned HTTP ${up.status} for thread ${threadKeyFromJson}`)
      }
    } catch (e) {
      ctx.log.warn(`image upload failed: ${e instanceof Error ? e.message : e}`)
    }
  }

  if (createdBoard && threadKeyFromJson) {
    await saveBoards(ctx, createdBoard, [threadKeyFromJson])
    return {
      status: 'posted',
      ...(num ? { num } : {}),
      thread: { type: 'thread', host: HOST, board: createdBoard, threadkey: threadKeyFromJson },
    }
  }

  return { status: 'posted', ...(num ? { num } : {}) }
}

/** Parses category links from the bbs.animanch.com top page into a BBSMenu category. */
export function parseBoardMenu(html: string): BoardMenuCategory[] {
  const boards: BoardMenuEntry[] = [{ title: 'あにまん掲示板（総合）', url: boardUrl(ALL_BOARD) }]
  const seen = new Set<string>([ALL_BOARD])
  const re = /<a\b[^>]*\bhref=["'](?:https?:\/\/bbs\.animanch\.com)?\/category(\d{1,6})\/?["'][^>]*>([\s\S]*?)<\/a>/gi
  for (const m of html.matchAll(re)) {
    const id = m[1]
    if (!id || seen.has(id)) continue
    const title = plainText(m[2])
    if (!title || title === 'カテゴリ' || title === 'すべて') continue
    seen.add(id)
    boards.push({ title, url: boardUrl(id) })
  }
  return [{ category: 'あにまん掲示板', boards }]
}

const plugin: SitePlugin = {
  async resolveUrl(url: URL, ctx: SiteContext): Promise<SiteRef | null> {
    if (url.hostname !== HOST) return null
    const p = url.pathname

    const threadMatch = p.match(/^\/board\/(\d{1,12})\/?$/)
    if (threadMatch) {
      const key = threadMatch[1]
      const resParam = url.searchParams.get('res') ?? url.hash.match(/^#res(\d+)$/)?.[1]
      const resNum = resParam && /^\d+$/.test(resParam) ? Number(resParam) : undefined
      const board = (await storedBoard(ctx, key)) ?? (await lookUpBoard(ctx, key))
      return {
        type: 'thread',
        host: HOST,
        board,
        threadkey: key,
        ...(resNum && resNum >= 1 ? { res: resNum } : {}),
      }
    }

    const catMatch = p.match(/^\/(?:category|archive|update)(\d{1,6})(?:\/page:\d+)?\/?$/)
    if (catMatch) {
      return { type: 'board', host: HOST, board: catMatch[1] }
    }

    if (/^\/(?:(?:category|archive|update)(?:\/page:\d+)?\/?)?$/.test(p)) {
      return { type: 'board', host: HOST, board: ALL_BOARD }
    }

    return null
  },

  buildUrl(ref: SiteRef): string {
    if (ref.type === 'board') return boardUrl(ref.board)
    return threadUrl(ref.threadkey, ref.res)
  },

  async getBoards(ctx: SiteContext): Promise<BoardMenuCategory[]> {
    const res = await ctx.fetch(`${ORIGIN}/`)
    if (res.status !== 200) throw fail(ctx, res)
    return parseBoardMenu(res.text)
  },

  async getBoardInfo(ref: BoardRef, ctx: SiteContext): Promise<BoardInfo> {
    if (ref.host !== HOST || !BOARD_RE.test(ref.board)) throw ctx.errors.notFound(`no board ${ref.board}`)
    const fallback = ref.board === ALL_BOARD ? 'あにまん掲示板' : `カテゴリ${ref.board}`
    try {
      const res = await ctx.fetch(boardUrl(ref.board))
      if (res.status === 200) {
        const title = parsePageTitle(res.text)
        if (title) return { title, noname: NONAME }
      }
    } catch (e) {
      ctx.log.warn(`getBoardInfo failed for ${ref.board}: ${e instanceof Error ? e.message : e}`)
    }
    return { title: fallback, noname: NONAME }
  },

  async getThreadList(ref: BoardRef, ctx: SiteContext): Promise<ThreadRow[]> {
    if (ref.host !== HOST || !BOARD_RE.test(ref.board)) throw ctx.errors.notFound(`no board ${ref.board}`)
    const res = await ctx.fetch(archiveUrl(ref.board))
    if (res.status !== 200) throw fail(ctx, res)
    const rows = parseThreadList(res.text)
    if (ref.board !== ALL_BOARD && rows.length) {
      await saveBoards(ctx, ref.board, rows.map(r => r.threadkey))
    }
    return rows
  },

  async getThread(ref: ThreadRef, opts: ThreadFetchOptions, ctx: SiteContext): Promise<ThreadPage> {
    if (!threadOk(ref)) throw ctx.errors.notFound()
    const cached = opts.retry ? undefined : takeCachedThread(ref.threadkey)
    const res = cached ?? (await ctx.fetch(threadUrl(ref.threadkey)))
    if (res.status !== 200) throw fail(ctx, res)
    const data = parseThreadPage(res.text)
    if (!data.posts.length) throw ctx.errors.notFound('no posts')
    if (data.category) {
      await saveBoards(ctx, data.category, [ref.threadkey])
    }
    const page: ThreadPage = { posts: data.posts }
    if (data.title) page.title = data.title
    return page
  },

  post: {
    async reply(ref: ThreadRef, draft: PostDraft, ctx: PostContext): Promise<PostResult> {
      if (!threadOk(ref)) return { status: 'error', message: 'スレッドの URL が正しくありません' }
      const fields: Record<string, string> = {
        thread: ref.threadkey,
        name: draft.name,
        text: draft.message,
      }
      return submitPost(ctx, fields, threadUrl(ref.threadkey), draft.files?.[0])
    },

    async createThread(ref: BoardRef, draft: ThreadDraft, ctx: PostContext): Promise<PostResult> {
      if (ref.host !== HOST || !CATEGORY_RE.test(ref.board)) {
        return { status: 'error', message: 'スレッドを作成するにはカテゴリの板を開いてください' }
      }
      const fields: Record<string, string> = {
        category: ref.board,
        title: draft.subject,
        name: draft.name,
        text: draft.message,
      }
      return submitPost(ctx, fields, boardUrl(ref.board), draft.files?.[0], ref.board)
    },

    async vote(ref: ThreadRef, kind: VoteKind, ctx: PostContext): Promise<VoteResult> {
      if (kind !== 'up') throw new Error('いいね以外の評価には対応していません')
      if (!threadOk(ref) || !ref.res) throw new Error('評価するレスが分かりません')
      const res = await ctx.send(COMMENT_POST_URL, {
        method: 'POST',
        headers: {
          referer: threadUrl(ref.threadkey),
          origin: ORIGIN,
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: {
          vote: `responce-${ref.threadkey}-${ref.res}-1`,
        },
      })
      if (res.status !== 200) throw new Error(`評価できませんでした（HTTP ${res.status}）`)
      let json: any
      try {
        json = JSON.parse(res.text)
      } catch {
        throw new Error('評価の応答を読めませんでした')
      }
      const good = Number(json?.good)
      return Number.isFinite(good) && good >= 0 ? { count: Math.floor(good) } : {}
    },
  },
}

export default plugin
