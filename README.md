# あにまん掲示板 サイトプラグイン（Siki）

Siki で [あにまん掲示板](https://bbs.animanch.com/) のスレッドを閲覧し、レスの書き込み、スレッドの作成（画像の添付も）、いいね（評価）をするためのサイトプラグインです。

> **注意**: サイトプラグインは Siki 本体と同じ権限で動作します。このプラグインが通信する先は `bbs.animanch.com` だけです。ファイル操作や子プロセスの起動はしません（添付する画像は Siki が読み、中身だけをプラグインに渡します）。

## 導入

Siki の「設定 › プラグイン › サイトプラグイン」の「登録一覧」から「あにまん掲示板」を導入します。

以前の Siki に内蔵されていたあにまん掲示板の対応は、このプラグインに置き換わりました。内蔵の対応で保存したログは、そのまま開けます。

閲覧にも書き込みにもログインは要りません。

## 書き込むもの

書き込みは、利用者が Siki で書き込みの操作をしたときだけ行います。

| 操作 | 送る先 | 送る項目 |
| --- | --- | --- |
| レス | `POST https://bbs.animanch.com/inc/comment.php?preCheck`、続けて `POST https://bbs.animanch.com/inc/comment.php`（application/x-www-form-urlencoded） | `thread`（スレッド番号）、`name`（名前）、`text`（本文） |
| スレッドの作成 | 同じ宛先（application/x-www-form-urlencoded） | `category`（カテゴリ番号）、`title`（題名）、`name`（名前）、`text`（本文） |
| 画像の添付 | `POST https://bbs.animanch.com/upload/`（multipart/form-data）。本文の書き込みが成功したあとに送ります | `upname`（サイトが返したレス番号）、`thread`（スレッド番号）、`file1`（画像） |
| いいね（評価） | `POST https://bbs.animanch.com/inc/comment.php`（application/x-www-form-urlencoded） | `vote`（`responce-<スレッド番号>-<レス番号>-1`） |

- 画像は JPEG、PNG、GIF、WebP で 5,000,000 バイト（5MB）まで添付できます。
- 全カテゴリ一覧（`all`）からはカテゴリが定まらないため、スレッドの作成は各カテゴリの板から行います。
- サイトが返したエラーは、その文を Siki のエラーとして表示します。

## 対応する URL

| URL | 開くもの |
| --- | --- |
| `https://bbs.animanch.com/`、`/category/`、`/archive/`、`/update/` | 全カテゴリのスレッド一覧（板 `all`） |
| `https://bbs.animanch.com/category<番号>/`、`/archive<番号>/`、`/update<番号>/` | カテゴリのスレッド一覧（板 `<番号>`） |
| `https://bbs.animanch.com/board/<スレッド番号>/` | スレッド |
| `https://bbs.animanch.com/board/<スレッド番号>/?res=<レス番号>`（`#res<レス番号>` も） | 指定したレス |

板とスレッドのキーは、以前の内蔵の対応と同じです。スレッドの板は、そのスレッドを載せたカテゴリの一覧の板です。一覧から開いていないスレッドは、スレッドのページのパンくずからカテゴリ番号を一度だけ調べ、覚えておきます（3000 件まで）。以前の内蔵の対応が `t2b.json` に残したスレッドは、Siki がその板を使うため、ログはそのまま開けます。

## 動作

- スレッド一覧は `/archive/`（カテゴリは `/archive<番号>/`）を読み、サムネイル・レス数・作成時刻を表示します。
- レス番号はサイトと同じです。本文の Twitter / OGP 引用、ニコニコ動画、YouTube 埋め込み、添付画像のリンクを Siki で表示できる URL に整形します。
- レスのいいね数を表示します。
- 時刻は日本時間として読みます。

## 開発

Node.js 20 以降が必要です。

| コマンド | 内容 |
| --- | --- |
| `npm test` | `test/` の試験を実行します。サイトと同じ形のページを試験の中で作り、ネットワークには接続しません。 |
| `npm run typecheck` | TypeScript の型を検査します。 |
| `npm run build` | `dist/index.js` を作ります。 |
| `npm run validate` | ビルドしたうえで、package.json と `dist/index.js` を Siki と同じ規則で検査します。 |
| `npm run pack` | 配布用の `release/animanch-<version>.siki-site.zip` を作り、SHA-256 を表示します。 |

`v1.0.0` のようなタグを push すると、GitHub Actions（`release.yml`）が zip を作って Release に添付します。新しい版は、登録一覧（[sikiapp/siki-site-plugins](https://github.com/sikiapp/siki-site-plugins)）の `index.json` の `versions` に追加します。書き込みの宣言（`siki.post`）を変えたときは、登録一覧の `post` も合わせます。

SDK は npm の [`@romtenma/siki-site-plugin-sdk`](https://www.npmjs.com/package/@romtenma/siki-site-plugin-sdk) を使います。プラグインが SDK から使うのは型だけで、`dist/index.js` には `src/index.ts` のコードだけが入ります。

## ライセンス

MIT
