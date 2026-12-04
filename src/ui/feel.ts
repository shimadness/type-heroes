// 「手応え」のまとまり。本編（Battle）とチュートリアルで同じ見た目・同じ音にするために共用する
// （片方だけ直すと、チュートリアルで覚えた感触と本編がずれる）
import { sfx } from "../sfx";
import { centerOf, flashScreen, fx, punch, rattle, recoil } from "./fx";

const screenEl = () => document.querySelector(".battle-screen");

/** ワードを打ち切って敵に当てた瞬間（斬撃・火花・のけぞり・音）。weak = 弱点, crit = 会心 */
export function strikeFeel(sprite: Element | null, weak: boolean, crit: boolean) {
  const at = centerOf(sprite);
  const big = weak || crit;
  const color = weak ? "#ffd866" : crit ? "#ff9f43" : "#9be7ff";
  fx.slash(at, big ? 130 : 90, color, crit);
  fx.sparks(at, color, big ? 22 : 10, big ? 0.5 : 0.32);
  if (weak) fx.ring(at, "#ffd866", 90);
  punch(sprite, big ? "big" : "hit");
  if (big) punch(screenEl(), "screen");
  if (weak) sfx.weak();
  else if (crit) sfx.crit();
  else sfx.wordDone();
}

// ---- ぼうぎょ（パリィ）の手応え ----
//   いちばん派手 = ジャスト。ガードは「硬く受けた」、失敗は「重く食らった」がはっきり分かるように差をつける。
//   段階3（こちらの攻撃の役割別エフェクト）で差し替えやすいよう、3つとも関数1つにまとめてある

/** 着弾の窓の中でワードを打ち切った（盾を構えた）。着弾はまだ先 */
export function guardReadyFeel(card: Element | null) {
  sfx.guardReady();
  fx.ring(centerOf(card), "#93c5fd", 60);
}

/**
 * ジャストガード: 一瞬止まる → 金色の閃光 → 攻撃してきた敵へ強い一閃、敵がのけぞる。
 * word = 打ち切ったワードのカード（輪が弾ける場所）、enemy = はじき返す敵、me = 自分のカード
 */
export function parryFeel(word: Element | null, enemy: Element | null, me: Element | null) {
  const w = centerOf(word);
  const e = centerOf(enemy);
  sfx.parry();
  fx.hitstop(130);
  flashScreen("parry", 420);
  fx.ring(w, "#ffd866", 120);
  fx.ring(centerOf(me), "#fff", 70);
  fx.sparks(w, "#ffd866", 26, 0.55);
  setTimeout(() => {
    fx.bolt(w, e, "#fff6c2", () => {
      fx.slash(e, 260, "#ffd866", true);
      fx.sparks(e, "#ffd866", 34, 0.7);
      fx.ring(e, "#fff", 140);
      recoil(enemy);
      punch(screenEl(), "screen");
    });
  }, 130);
}

/** ガード: 青い火花で受け止める。小さく止まって画面が跳ねる */
export function guardFeel(me: Element | null) {
  const at = centerOf(me);
  sfx.guard();
  fx.hitstop(60);
  flashScreen("guard", 240);
  fx.ring(at, "#93c5fd", 80);
  fx.sparks(at, "#93c5fd", 18, 0.45);
  punch(screenEl(), "screen");
}

/** ぼうぎょ失敗の被弾: 赤いふち・ガタつき・重い音。止まりも少し長い */
export function hurtFeel(me: Element | null) {
  sfx.hurtHeavy();
  fx.hitstop(90);
  rattle(me);
  fx.sparks(centerOf(me), "#f87171", 24, 0.48);
  flashScreen("hurt", 380);
}

/** ユニゾン成功: 全員（from）から敵（to）へ一斉射撃 */
export function unisonFeel(from: (Element | null)[], to: (Element | null)[]) {
  sfx.unisonHit();
  flashScreen("gold", 520);
  for (const f of from) {
    for (const t of to) {
      const target = centerOf(t);
      fx.bolt(centerOf(f), target, "#ffd866", () => fx.sparks(target, "#ffd866", 14, 0.5));
    }
  }
}
