# TYPE HEROES 開発ガイド

チームで協力してステージをクリアするタイピングRPG。
本番: https://typeheroes.net/ （main への push で自動デプロイ）

## ★チュートリアル同期ルール（最重要）

**ゲーム挙動を変える改修をしたら、必ずチュートリアル（`src/screens/Tutorial.tsx`）への影響を確認し、
影響があれば「チュートリアルの改修提案」をユーザーに提示すること。**
黙って本編だけ直すと、チュートリアルが嘘を教える状態になる。

影響を確認すべき改修の例:

| 改修 | チュートリアルへの影響 |
| --- | --- |
| 倍率・ダメージ・回復量の調整（`TUNING`） | 表示中の数値。**定数から算出していれば自動追従**（下記ルール） |
| 操作方法の変更（キー割り当て・モード切替） | ヒント文とステップの手順 |
| 新メカニクスの追加 | ステップ追加の要否（`STEPS` 配列） |
| メカニクスの削除・統合 | 該当ステップの削除 |
| 画面構成・設定場所の変更 | 完了画面の案内（例: 難易度をロビーに一本化 → 案内追加） |
| ロール性能の変更 | 完了画面の「ヒーラーが1人いると安定」等の推奨 |

提案するときは「本編のこの変更 → チュートリアルのこの箇所がこう食い違う → こう直す」の形で出す。

### 数値のベタ書き禁止

チュートリアルに出す数値は **必ず `TUNING` / `ENEMY_KINDS` など本編と同じ定数から算出する**。
そうしておけばバランス調整だけの改修ではチュートリアルが自動で追従し、同期漏れが起きない。

```tsx
// OK — バランス調整に自動追従
`弱点ジャンルは ×${TUNING.weaknessMult}（ボスは ×${TUNING.bossWeaknessMult}）`
// NG — TUNING を変えた瞬間に嘘になる
"弱点ジャンルは ×2.5（ボスは ×3.5）"
```

配布用ガイド `docs/あそびかた.md` にも同じ数値が載っている。こちらは手書きなので、
バランス調整をしたら**必ず目視で確認**すること（自動追従しない）。

## UX方針

説明文を読まずに「見て・触ってわかる」UIにする（他プロジェクトから引き継いだ方針）。
テキストを足す前に視覚的手段で伝えられないか先に考える。テキストを消すなら代わりの視覚ヒントをセットにする。
チュートリアルも読み物ではなく「実際に打って覚える」対話式にしてある。

## 構成

```
src/typing/romaji.ts   ローマ字判定エンジン（si/shi・っ・ん の複数入力パターンを並列ステートで受理）
src/typing/words.ts    ワードDB（ジャンル×難易度）＋蘇生/ユニゾン用の特殊ワード
src/typing/kanji.ts    ワードの漢字表記（表示だけ。words.ts にワードを足したらここも。npm test が漏れを検査）
src/game/data.ts       ★バランス定数（TUNING / DIFF_TUNING）・敵・ステージ・ロール・装備
src/game/parry.ts      ぼうぎょ（パリィ）の判定。着弾の直前にワードを打ち切る＝ガード／ぴったり＝ジャスト
src/game/room.ts       ルーム操作（プレイヤー共通アクション）
src/game/host.ts       部屋主だけが動かす進行役（敵AI・ウェーブ進行・ユニゾン判定・ランキング登録）
src/net/store.ts       通信抽象（FirebaseStore / LocalStore）＋ fireAndForget
src/screens/           Title / Lobby / Battle / StageClear / Result / Ranking / Tutorial
src/ui/WordReel.tsx    タイプワードのリールUI（1枚だけ見せて Tab で回す。本編とチュートリアルで共用）
src/ui/WordLane.tsx    「敵のそば」表示のワード置き場（矢印で打つ相手を指す）
src/ui/displayPrefs.ts ワードの位置・表記の設定（端末ごと localStorage。RTDB には載せない）
src/ui/TouchKeyboard.tsx スマホ用ゲーム内キーボード
public/en/             ドット絵（Engineer Navigator から流用）
database.rules.json    ★RTDB の DB全体ルール（TWINKLE と共用）
```

## ラボ（typeheroes.net/lab/）

本番に出す前の試作をメンバーに遊んでもらう入口。本番（`/`）は main、ラボ（`/lab/`）は `lab` ブランチを
`VITE_LAB=1` でビルドして、同じ Pages に置く（`.github/workflows/deploy.yml`）。

- ラボに出すものを替える: `git push -f origin <試作のブランチ>:lab`（`lab-redeploy.yml` が本番ごと出し直す。本番の中身は main のまま）
- 試作のブランチには main を取り込んでおくこと（`src/lab.ts` が無いと、ラボの部屋分けや LAB の印が効かない）
- ラボと本番は同じ RTDB・同じドメイン。混ざらないための決まりは `src/lab.ts` に集めてある
  （部屋のキーの頭に `L`／本番は `L` で始まる部屋に入れない・ランキングと GA に送らない・自己ベストは別キー）
- 手元: `npm run dev:lab`（ラボ版で起動）／`npm run build:lab`

## 決まりごと

- **結果を待たない RTDB 書き込みは `fireAndForget(ラベル, promise)` で包む**。
  素で投げると通信断が `Uncaught (in promise)` の不明なエラーになり原因が追えない。
- **RTDBルールは `database.rules.json` が唯一の正**。TWINKLE DROP RUSH の
  `drop`/`slot`/`events`/`appmeta` も同じDB（triple-slot-ranking）に同居しているので、
  他アプリのブロックを消さないこと。適用は
  `npx firebase-tools deploy --only database --project triple-slot-ranking`。
  なおルールの**読み取り**はCLIでできないため、差分確認はRESTの読み取りプローブ（各パスのHTTPコード）で行う。
- 難易度の設定場所はロビー1箇所（タイトルでは選ばせない。二重になるため）。
- **push・デプロイはユーザーの明示指示があるまで行わない**（他プロジェクトから引き継いだ運用ルール）。

## 開発コマンド

```bash
npm run dev     # 開発サーバー（npm run dev:lab でラボ版）
npm run build   # 型チェック + ビルド。コード変更後は必ず通すこと
npm test        # ワードDB と漢字表記の突き合わせ
```
