// ============================================================
// ぼうぎょ（パリィ）の判定
//   ルールは1つ：敵の攻撃が当たる直前に、どれかのワードを打ち切る。
//     着弾 ±parryWindow        → just（ジャストガード：0ダメージ＋はんげき）
//     着弾の guardWindow 前〜   → guard（ガード：ダメージ×guardTakenMult）
//     それより早い               → early（ふつうの攻撃・回復として効くだけ）
//   ワードは切り替えない。判定は「打ち切った時刻」と「着弾時刻」だけで決まる。
//
//   本編（Battle）・チュートリアル・撮影ツールが同じ判定を使えるよう、時刻だけの純粋な関数にしてある。
//   段階2（敵の振りかぶり→踏み込み）は、ParryCue の startAt / resolveAt に合わせて動かせばよい。
// ============================================================
import { DIFF_TUNING, TUNING, type TeamDifficulty } from "./data";

export type ParryResult = "just" | "guard" | "early";

export interface ParryWindows {
  guard: number; // 着弾のこのms前から guard
  just: number; // 着弾 ±このms で just
}

export const parryWindows = (diff: TeamDifficulty): ParryWindows => {
  const t = DIFF_TUNING[diff] ?? DIFF_TUNING.normal;
  return { guard: t.guardWindow, just: t.parryWindow };
};

/** ワードを打ち切った時刻 at が、着弾 resolveAt に対してどう効くか */
export function judgeParry(at: number, resolveAt: number, w: ParryWindows): ParryResult {
  const dt = at - resolveAt; // 負 = 着弾より前
  if (Math.abs(dt) <= w.just) return "just";
  if (dt < 0 && -dt <= w.guard) return "guard";
  return "early";
}

/** 結果 → 被ダメ倍率（ロール・装備の倍率は別にかける） */
export const parryTakenMult = (r: ParryResult | null): number =>
  r === "just" ? TUNING.parryTakenMult : r === "guard" ? TUNING.guardTakenMult : 1;

/** 着弾のあと、遅れたジャストを待つ時間。これを過ぎたら当たる */
export const lateGrace = (w: ParryWindows) => w.just;

/**
 * 「いま自分に向かっている攻撃」1つぶんの合図。
 * ワードの周りの輪（fx.setParryCues）がこれを読んで描く。段階2の敵の動きもこれに合わせる
 */
export interface ParryCue {
  id: string;
  startAt: number; // 予告が出た時刻（自分の時計）
  resolveAt: number; // 着弾（自分の時計）
  windows: ParryWindows;
  result?: ParryResult | null; // ガード済みなら輪を青で止めて見せる
}
