import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'

import {
  createTestContext, readManifest, runCreateThread, runReply, runResolveUrl, runThread, runThreadList, runVote,
} from '@romtenma/siki-site-plugin-sdk/testing'
import plugin, {
  ALL_BOARD, archiveUrl, boardUrl, clearThreadCache, extractCategoryFromThread, formatBody, HOST,
  parseThreadList, parseThreadPage, readPostError, siteTime, threadUrl,
} from '../src/index'

const { manifest } = readManifest(join(__dirname, '..'))
const domains = manifest?.domains ?? []
const O = `https://${HOST}`
const KEY = '4123456'
const THREAD_REF = { type: 'thread', host: HOST, board: '4', threadkey: KEY } as const
const BOARD_REF = { type: 'board', host: HOST, board: '4' } as const

const makeThreadHtml = (opts: { title?: string, category?: string, posts?: string[] } = {}) => `<!DOCTYPE html>
<html lang="ja">
<head><title>${opts.title ?? 'テストスレ &amp; 雑談'}｜あにまん掲示板</title></head>
<body>
<nav>
  <a href='https://bbs.animanch.com/category${opts.category ?? '4'}/' itemprop='url'><span itemprop='title'>カテゴリ『漫画』</span></a>
</nav>
<ul id="resList">
${(opts.posts ?? []).join('\n')}
</ul>
</body>
</html>`

const makeResLi = (num: number, opts: { name?: string, date?: string, good?: string, body?: string, variant?: 'resbody' | 'header' | 'inline' } = {}) => {
  const name = opts.name ?? '二次元好きの匿名さん'
  const date = opts.date ?? '26/12/14(月) 12:34:56'
  const good = opts.good !== undefined ? opts.good : '12'
  const body = opts.body ?? `<p>テスト本文 ${num}</p>`
  if (opts.variant === 'resbody') {
    return `<li id="res${num}"><div class="resheader"><span class="resname">${name}</span><span class="resposted">${date}</span><div class="vote"><span class="vcount">${good}</span><button>いいね</button></div></div><div class="resbody">${body}</div><div class="reply"><button>返信</button></div></li>`
  }
  if (opts.variant === 'header') {
    return `<li id="res${num}"><div class="resheader"><span class="resname">${name}</span><span class="resposted">${date}</span><button>いいね</button></div>${body}</li>`
  }
  // Built-in regex shape (single-quoted inline).
  return `<li id='res${num}'><div class='reshead'><span class='resname'>${name}</span><span class='resposted'>${date}</span><div class='vwrap'><span class='vcount'>${good}</span><button>good</button></div>${body}<div class='reply'><a href='#'>返信</a></div></li>`
}

const makeArchiveHtml = (items: string[]) => `<!DOCTYPE html>
<html lang="ja">
<head><title>カテゴリ『漫画』｜あにまん掲示板</title></head>
<body>
<ul class="list-group">
${items.join('\n')}
</ul>
</body>
</html>`

test('manifest declares animanch with reply, createThread, files and up vote', () => {
  assert.ok(manifest, 'manifest is valid')
  assert.equal(manifest.id, 'animanch')
  assert.deepEqual(manifest.domains, ['bbs.animanch.com'])
  assert.deepEqual(manifest.post, {
    reply: true,
    createThread: true,
    files: { types: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'], maxBytes: 5000000 },
    votes: ['up'],
  })
  assert.equal(manifest.thread, undefined)
  assert.equal(manifest.login, undefined)
})

test('resolveUrl and buildUrl match built-in board and thread keys', async () => {
  clearThreadCache()
  const threadHtml = makeThreadHtml({ category: '15', posts: [makeResLi(1)] })
  const ctx = createTestContext({
    store: { boards: { '999999': '4' } },
    routes: {
      [`${O}/board/${KEY}/`]: threadHtml,
      [`${O}/board/777777/`]: { status: 403, text: 'Just a moment...' },
    },
  })
  const resolve = (url: string) => runResolveUrl(plugin, url, ctx, domains)

  assert.deepEqual((await resolve(`${O}/`)).ref, { type: 'board', host: HOST, board: ALL_BOARD })
  assert.deepEqual((await resolve(`${O}/category/`)).ref, { type: 'board', host: HOST, board: ALL_BOARD })
  assert.deepEqual((await resolve(`${O}/archive/`)).ref, { type: 'board', host: HOST, board: ALL_BOARD })
  assert.deepEqual((await resolve(`${O}/update/page:2`)).ref, { type: 'board', host: HOST, board: ALL_BOARD })
  assert.deepEqual((await resolve(`${O}/category4/`)).ref, { type: 'board', host: HOST, board: '4' })
  assert.deepEqual((await resolve(`${O}/archive4/page:2`)).ref, { type: 'board', host: HOST, board: '4' })
  assert.deepEqual((await resolve(`${O}/update12/`)).ref, { type: 'board', host: HOST, board: '12' })

  // Stored board does not fetch.
  assert.deepEqual((await resolve(`${O}/board/999999/`)).ref, { type: 'thread', host: HOST, board: '4', threadkey: '999999' })
  assert.deepEqual((await resolve(`${O}/board/999999/?res=5`)).ref, { type: 'thread', host: HOST, board: '4', threadkey: '999999', res: 5 })
  assert.deepEqual((await resolve(`${O}/board/999999/#res8`)).ref, { type: 'thread', host: HOST, board: '4', threadkey: '999999', res: 8 })
  assert.equal(ctx.requests.length, 0)

  // Unknown thread looks up its category once and stores it.
  assert.deepEqual((await resolve(`${O}/board/${KEY}/?res=2`)).ref, { type: 'thread', host: HOST, board: '15', threadkey: KEY, res: 2 })
  assert.equal(ctx.requests.length, 1)
  assert.deepEqual((await resolve(`${O}/board/${KEY}/`)).ref, { type: 'thread', host: HOST, board: '15', threadkey: KEY })
  assert.equal(ctx.requests.length, 1)

  // When blocked (e.g. Cloudflare 403), falls back to 'all' without persisting 'all' to store.
  assert.deepEqual((await resolve(`${O}/board/777777/`)).ref, { type: 'thread', host: HOST, board: ALL_BOARD, threadkey: '777777' })
  const stored = await ctx.store.get<Record<string, string>>('boards')
  assert.equal(stored?.['777777'], undefined)

  // Unrelated paths / hosts are ignored.
  assert.equal((await resolve(`${O}/search/?q=test`)).ref, null)
  assert.equal(await plugin.resolveUrl(new URL('https://animanch.com/archives/12345.html'), ctx), null)

  // buildUrl reproduces built-in forms.
  assert.equal(plugin.buildUrl({ type: 'board', host: HOST, board: ALL_BOARD }), `${O}/`)
  assert.equal(plugin.buildUrl({ type: 'board', host: HOST, board: '4' }), `${O}/category4/`)
  assert.equal(plugin.buildUrl(THREAD_REF), `${O}/board/${KEY}/`)
  assert.equal(plugin.buildUrl({ ...THREAD_REF, res: 7 }), `${O}/board/${KEY}/?res=7`)
})

test('getBoardInfo reads title and noname, and falls back on HTTP failure', async () => {
  const ctx = createTestContext({
    routes: {
      [`${O}/category4/`]: '<html><head><title>カテゴリ『漫画』｜あにまん掲示板</title></head></html>',
      [`${O}/`]: { status: 403, text: 'blocked' },
    },
  })
  assert.deepEqual(await plugin.getBoardInfo!(BOARD_REF, ctx), {
    title: 'カテゴリ『漫画』',
    noname: '二次元好きの匿名さん',
  })
  assert.deepEqual(await plugin.getBoardInfo!({ type: 'board', host: HOST, board: ALL_BOARD }, ctx), {
    title: 'あにまん掲示板',
    noname: '二次元好きの匿名さん',
  })
})

test('getThreadList parses both wrapped-anchor and sibling layouts and remembers thread boards', async () => {
  const html = makeArchiveHtml([
    `<li><a href='https://bbs.animanch.com/board/1001/'><div style='background-image:url(/thumb_m/1001/1)'></div><p class='threadCount'>128</p><span class='t'>ワンピース &amp; 感想スレ</span><span class='d'>2026/12/14(月) 09:30:00</span></a></li>`,
    `<li><a href="/board/1002/"><img data-src="https://bbs.animanch.com/storage/thumb_m/1002/1"></a><p class="threadCount">45</p><span class="title">ネタバレ注意</span><span class="date">2026/12/14(月) 10:00:00</span></li>`,
    `<li><a href="https://bbs.animanch.com/board/1003/"><p class="threadCount">3</p><span>サムネなしスレ</span><span>2026/12/14(月) 11:00:00</span></a></li>`,
  ])
  const ctx = createTestContext({
    routes: {
      [archiveUrl('4')]: html,
      [archiveUrl(ALL_BOARD)]: html,
    },
  })
  const { rows, warnings } = await runThreadList(plugin, BOARD_REF, ctx)
  assert.deepEqual(warnings, [])
  assert.equal(rows.length, 3)
  assert.deepEqual(rows[0], {
    threadkey: '1001',
    title: 'ワンピース & 感想スレ',
    resCount: 128,
    createdAt: Date.UTC(2026, 11, 14, 0, 30, 0),
    thumbnail: `${O}/thumb_m/1001/1`,
  })
  assert.deepEqual(rows[1], {
    threadkey: '1002',
    title: 'ネタバレ注意',
    resCount: 45,
    createdAt: Date.UTC(2026, 11, 14, 1, 0, 0),
    thumbnail: `${O}/storage/thumb_m/1002/1`,
  })
  assert.equal(rows[2].thumbnail, undefined)

  const stored = await ctx.store.get<Record<string, string>>('boards')
  assert.equal(stored?.['1001'], '4')
  assert.equal(stored?.['1002'], '4')

  // 'all' board does not overwrite stored categories.
  const ctxAll = createTestContext({ routes: { [archiveUrl(ALL_BOARD)]: html } })
  await runThreadList(plugin, { type: 'board', host: HOST, board: ALL_BOARD }, ctxAll)
  assert.equal(await ctxAll.store.get('boards'), undefined)
})

test('getThread reuses resolveUrl cache, parses posts and formats embedded media', async () => {
  clearThreadCache()
  const richBody = [
    `<p>テスト&#039;1行目</p>`,
    `<p><a href="/img/4123456/1"><img src="/thumb_m/4123456/1"></a><p class='imginfo'>120KB</p></p>`,
    `<blockquote class="twitter-tweet"><a href="//twitter.com/user/status/12345?s=20">tweet</a></blockquote>`,
    `<blockquote class="ogp"><a href="https://example.com/article">OGP</a></blockquote>`,
    `<div id="sm9">nico</div>`,
    `<a class="youtube mvthumb" data="dQw4w9WgXcQ">yt</a>`,
  ].join('')
  const html = makeThreadHtml({
    title: '埋め込み確認 &amp; テスト',
    category: '4',
    posts: [
      makeResLi(1, { date: '26/12/14(月) 12:34:56', good: '25', body: richBody, variant: 'inline' }),
      makeResLi(2, { name: '名無しの読者', date: '2026/12/14(月) 12:35:00', good: '', body: '<p>&gt;&gt;1<br>いいね</p>', variant: 'resbody' }),
      makeResLi(3, { date: '26/12/14(月) 12:36:00', body: '<p>ヘッダー分離型</p>', variant: 'header' }),
    ],
  })
  const ctx = createTestContext({ routes: { [threadUrl(KEY)]: html } })

  // resolveUrl fetches the page and caches it; immediate getThread uses cache without a 2nd fetch.
  const resolved = await runResolveUrl(plugin, threadUrl(KEY), ctx, domains)
  assert.deepEqual(resolved.ref, THREAD_REF)
  assert.equal(ctx.requests.length, 1)

  const { page, warnings } = await runThread(plugin, THREAD_REF, ctx, { knownCount: 0, retry: false })
  assert.deepEqual(warnings, [])
  assert.equal(ctx.requests.length, 1, 'cached page avoids duplicate fetch')
  assert.equal(page.title, '埋め込み確認 & テスト')
  assert.equal(page.posts.length, 3)

  const p1 = page.posts[0]
  assert.equal(p1.num, 1)
  assert.equal(p1.name, '二次元好きの匿名さん')
  assert.equal(p1.postedAt, Date.UTC(2026, 11, 14, 3, 34, 56))
  assert.equal(p1.dateText, '2026/12/14(月) 12:34:56')
  assert.deepEqual(p1.votes, { up: 25 })
  assert.ok(p1.body.includes("テスト'1行目"))
  assert.ok(p1.body.includes('https://bbs.animanch.com/img/4123456/1'))
  assert.ok(!p1.body.includes('imginfo'))
  assert.ok(!p1.body.includes('返信'))
  assert.ok(p1.body.includes('https://twitter.com/user/status/12345'))
  assert.ok(p1.body.includes('https://example.com/article'))
  assert.ok(p1.body.includes('https://www.nicovideo.jp/watch/sm9'))
  assert.ok(p1.body.includes('https://www.youtube.com/watch?v=dQw4w9WgXcQ'))

  const p2 = page.posts[1]
  assert.equal(p2.num, 2)
  assert.equal(p2.name, '名無しの読者')
  assert.equal(p2.votes, undefined)
  assert.equal(p2.body, '&gt;&gt;1<br>いいね')

  const p3 = page.posts[2]
  assert.equal(p3.num, 3)
  assert.equal(p3.body, 'ヘッダー分離型')

  // retry bypasses cache and fetches fresh.
  await runThread(plugin, THREAD_REF, ctx, { knownCount: 3, retry: true })
  assert.equal(ctx.requests.length, 2)
})

test('getThread throws notFound on 404 or empty page', async () => {
  clearThreadCache()
  const ctx = createTestContext({
    routes: {
      [`${O}/board/404/`]: { status: 404, text: 'not found' },
      [`${O}/board/405/`]: '<html><head><title>空｜あにまん掲示板</title></head><body></body></html>',
    },
  })
  await assert.rejects(
    () => runThread(plugin, { type: 'thread', host: HOST, board: '4', threadkey: '404' }, ctx, { knownCount: 0, retry: false }),
    { name: 'SitePluginError' },
  )
  await assert.rejects(
    () => runThread(plugin, { type: 'thread', host: HOST, board: '4', threadkey: '405' }, ctx, { knownCount: 0, retry: false }),
    { name: 'SitePluginError' },
  )
})

test('post.reply runs preCheck, posts form, and uploads attached image', async () => {
  const png = { name: 'pic.png', type: 'image/png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) }
  const ctx = createTestContext({
    domains,
    routes: {
      [`POST ${O}/inc/comment.php?preCheck`]: { status: 200, text: 'ok' },
      [`POST ${O}/inc/comment.php`]: { status: 200, text: JSON.stringify({ thread: KEY, number: 42 }) },
      [`POST ${O}/upload/`]: { status: 200, text: 'ok' },
    },
  })
  const { result, warnings } = await runReply(
    plugin,
    THREAD_REF,
    ctx,
    { name: '', mail: '', message: 'テスト投稿', confirmed: false, files: [png] },
    domains,
  )
  assert.deepEqual(warnings, [])
  assert.deepEqual(result, { status: 'posted', num: 42 })
  assert.equal(ctx.sends.length, 3)

  assert.equal(ctx.sends[0].url, `${O}/inc/comment.php?preCheck`)
  assert.deepEqual(ctx.sends[0].init.body, { thread: KEY, name: '', text: 'テスト投稿' })
  assert.equal(ctx.sends[0].init.headers?.['X-Requested-With'], 'XMLHttpRequest')
  assert.equal(ctx.sends[0].init.headers?.referer, threadUrl(KEY))

  assert.equal(ctx.sends[1].url, `${O}/inc/comment.php`)
  assert.deepEqual(ctx.sends[1].init.body, { thread: KEY, name: '', text: 'テスト投稿' })

  assert.equal(ctx.sends[2].url, `${O}/upload/`)
  assert.deepEqual(ctx.sends[2].init.body, [
    { name: 'upname', value: '42' },
    { name: 'thread', value: KEY },
    { name: 'file1', file: png },
  ])
})

test('post.reply reports preCheck and comment.php HTML errors', async () => {
  const ctxPre = createTestContext({
    domains,
    routes: {
      [`POST ${O}/inc/comment.php?preCheck`]: { status: 400, text: `<p class='err'>Error:連投規制</p>少し待ってください` },
    },
  })
  const r1 = await runReply(plugin, THREAD_REF, ctxPre, { name: '', mail: '', message: 'test', confirmed: false }, domains)
  assert.deepEqual(r1.result, { status: 'error', message: '連投規制\n少し待ってください' })
  assert.equal(ctxPre.sends.length, 1, 'does not proceed after preCheck failure')

  const ctxErr = createTestContext({
    domains,
    routes: {
      [`POST ${O}/inc/comment.php?preCheck`]: { status: 200, text: 'ok' },
      [`POST ${O}/inc/comment.php`]: { status: 200, text: `<p class='err'>Error:本文が空です</p>` },
    },
  })
  const r2 = await runReply(plugin, THREAD_REF, ctxErr, { name: '', mail: '', message: '', confirmed: false }, domains)
  assert.deepEqual(r2.result, { status: 'error', message: '本文が空です' })
})

test('post.createThread creates a thread, returns ThreadRef, and rejects board "all"', async () => {
  const ctx = createTestContext({
    domains,
    routes: {
      [`POST ${O}/inc/comment.php?preCheck`]: { status: 200, text: 'ok' },
      [`POST ${O}/inc/comment.php`]: {
        status: 200,
        text: JSON.stringify({ thread: '5000001', number: 1, jump: `${O}/board/5000001/` }),
      },
    },
  })
  const { result, warnings } = await runCreateThread(
    plugin,
    BOARD_REF,
    ctx,
    { subject: '新スレタイトル', name: '', mail: '', message: '1レス目', confirmed: false },
    domains,
  )
  assert.deepEqual(warnings, [])
  assert.deepEqual(result, {
    status: 'posted',
    num: 1,
    thread: { type: 'thread', host: HOST, board: '4', threadkey: '5000001' },
  })
  assert.deepEqual(ctx.sends[1].init.body, {
    category: '4',
    title: '新スレタイトル',
    name: '',
    text: '1レス目',
  })
  assert.equal(ctx.sends[1].init.headers?.referer, boardUrl('4'))
  const stored = await ctx.store.get<Record<string, string>>('boards')
  assert.equal(stored?.['5000001'], '4')

  const rAll = await runCreateThread(
    plugin,
    { type: 'board', host: HOST, board: ALL_BOARD },
    ctx,
    { subject: 'タイトル', name: '', mail: '', message: '本文', confirmed: false },
    domains,
  )
  assert.equal(rAll.result.status, 'error')
  assert.equal(ctx.sends.length, 2, 'board all does not send')
})

test('post.vote posts responce-<thread>-<res>-1 and returns good count', async () => {
  const ctx = createTestContext({
    domains,
    routes: {
      [`POST ${O}/inc/comment.php`]: { status: 200, text: JSON.stringify({ good: 33, bad: 0 }) },
    },
  })
  const { count, warnings } = await runVote(plugin, { ...THREAD_REF, res: 5 }, 'up', ctx, 32)
  assert.deepEqual(warnings, [])
  assert.equal(count, 33)
  assert.equal(ctx.sends.length, 1)
  assert.deepEqual(ctx.sends[0].init.body, { vote: `responce-${KEY}-5-1` })
  assert.equal(ctx.sends[0].init.headers?.['X-Requested-With'], 'XMLHttpRequest')

  const ctxFail = createTestContext({
    domains,
    routes: { [`POST ${O}/inc/comment.php`]: { status: 500, text: 'error' } },
  })
  await assert.rejects(() => runVote(plugin, { ...THREAD_REF, res: 5 }, 'up', ctxFail, 32))
})

test('helper parsers handle edge cases', () => {
  assert.equal(extractCategoryFromThread(`<a itemprop="url" href="/category22/">漫画</a>`), '22')
  assert.equal(siteTime('26/01/05(月) 00:10:20')?.ms, Date.UTC(2026, 0, 4, 15, 10, 20))
  assert.equal(
    formatBody(`<p><a href="https://bbs.animanch.com/storage/thumb_m/123/1"><img src="/storage/thumb_m/123/1"></a></p>`),
    'https://bbs.animanch.com/storage/img/123/1',
  )
  assert.equal(parseThreadList('<html></html>').length, 0)
  assert.equal(parseThreadPage('<html></html>').posts.length, 0)
  assert.equal(readPostError({ status: 403, url: O, headers: {}, text: '' }), '書き込めませんでした（HTTP 403）')
})

test('getBoards parses category links from the top page and prepends all', async () => {
  const html = [
    '<html><body>',
    '<a href="/category4/">ジャンプ漫画(集英社系)</a>',
    '<a href="/category4/">重複</a>',
    '<a href="/category12/">ゲーム</a>',
    '<a href="/category99/">カテゴリ</a>',
    '</body></html>',
  ].join('\n')
  const ctx = createTestContext({ routes: { [`${O}/`]: html } })
  assert.deepEqual(await plugin.getBoards!(ctx), [
    {
      category: 'あにまん掲示板',
      boards: [
        { title: 'あにまん掲示板（総合）', url: boardUrl(ALL_BOARD) },
        { title: 'ジャンプ漫画(集英社系)', url: boardUrl('4') },
        { title: 'ゲーム', url: boardUrl('12') },
      ],
    },
  ])
})
