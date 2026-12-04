// ============================================================
// 対話式チュートリアル
//
// 【方針】説明文を読ませない。1ステップ＝1つの操作を実際にやって覚える。
//   ヒントは短い1行＋視覚（光るカード・矢印）で伝える。
//
// 【重要・改修時の注意】
//   画面に出す数値（弱点倍率・会心倍率・防御軽減率など）は必ず
//   TUNING / ENEMY_KINDS など「本編と同じ定数」から算出すること。
//   ベタ書きするとバランス調整のたびにチュートリアルだけ嘘になる。
//   ステップの流れ自体を変える改修をしたら STEPS の並びも見直す。
// ============================================================
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  BERSERK,
  DIFF_TUNING,
  ENEMY_KINDS,
  FURY_MAX_MULT,
  GRADE,
  SURVIVAL,
  TEAM_DIFFS,
  TUNING,
  roleDef,
} from "../game/data";
import { TypingWord } from "../typing/romaji";
import { GENRES, type GenreId } from "../typing/words";
import { alienFor, enAsset } from "../assets";
import { sfx } from "../sfx";
import { TouchKeyboard, isTouchDevice } from "../ui/TouchKeyboard";
import { WordReel, nextReelId, type ReelItem } from "../ui/WordReel";
import { PixelIcon, Px } from "../ui/PixelIcon";
import { trackTutorialStep } from "../analytics";
import { bgm } from "../bgm";
import { centerOf, fx, lunge } from "../ui/fx";
import {
  guardFeel,
  guardReadyFeel,
  hurtFeel,
  parryFeel,
  strikeFeel,
  unisonFeel,
} from "../ui/feel";
import { judgeParry, lateGrace, parryTakenMult, parryWindows, type ParryResult } from "../game/parry";
import { SoundToggle } from "../ui/SoundToggle";

// 演出の発射元・着弾先（本編と同じく DOM から位置を拾う）
const enemySpriteEl = () => document.querySelector(".tutorial-screen .enemy-sprite");
const cardOf = (who: "me" | "ally") => document.querySelector(`.tutorial-screen .player-card[data-pid="${who}"]`);
const wordCardEl = () => document.querySelector(".tutorial-screen .reel-card");

const TOUCH = isTouchDevice();

interface Props {
  onExit: () => void;
}

type StepId =
  | "attack"
  | "weakness"
  | "defense"
  | "heal"
  | "revive"
  | "unison"
  | "done";

const STEPS: { id: StepId; label: string }[] = [
  { id: "attack", label: "こうげき" },
  { id: "weakness", label: "弱点" },
  { id: "defense", label: "ぼうぎょ" },
  { id: "heal", label: "かいふく" },
  { id: "revive", label: "そせい" },
  { id: "unison", label: "ユニゾン" },
];

const MAX_HP = 100;

// ぼうぎょのステップ: 本編の「ふつう」と同じ窓・同じ予告の長さで練習する
const TUT_DIFF = "normal" as const;
const TUT_WIN = parryWindows(TUT_DIFF);
const TUT_LEAD = DIFF_TUNING[TUT_DIFF].defenseTime;
const TUT_TRIES = 3; // この回数ためしたら、できなくても先へ進む
// 最後の1文字を「ためて」待てるよう、短いワードで練習する
const GUARD_WORDS: [GenreId, string][] = [
  ["animal", "いぬ"], ["nature", "うみ"], ["food", "もち"], ["animal", "とり"], ["nature", "そら"], ["food", "のり"],
];

interface Card {
  id: string;
  genre?: GenreId;
  kind: "genre" | "revive" | "unison";
  word: TypingWord;
}

let seq = 0;
const cid = () => `t${seq++}`;

const genreOf = (id: GenreId) => GENRES.find((g) => g.id === id)!;

export function Tutorial({ onExit }: Props) {
  const [step, setStep] = useState<StepId>("attack");
  const [, setTick] = useState(0);
  const rerender = useCallback(() => setTick((t) => t + 1), []);

  // --- 演出・進行用のミニ状態（本編と同じ見た目のまま、進行だけ台本化する）---
  const cardsRef = useRef<Card[]>([]);
  const activeIdRef = useRef("");
  const enemyHpRef = useRef(100);
  const enemyMaxRef = useRef(100);
  const myHpRef = useRef(MAX_HP);
  const allyHpRef = useRef(MAX_HP);
  const allyAliveRef = useRef(true);
  const modeRef = useRef<"attack" | "heal">("attack");
  const gaugeRef = useRef(0);
  // 敵の攻撃予告。until = 着弾。result = 打ち切ったときの判定（guard は構えて着弾待ち）
  const telegraphRef = useRef<{ at: number; until: number; dmg: number; result: ParryResult | null; lunged: boolean } | null>(null);
  const triesRef = useRef(0);
  const guardWordRef = useRef(0);
  const nextAttackRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashRef = useRef<{ text: string; cls: string } | null>(null);
  const okRef = useRef(false); // ステップ達成後の小休止フラグ
  const hitRef = useRef(0);
  const comboRef = useRef(0);

  // 本編と同じ BGM を流す（しゅうりょう画面とやめたときは止める）
  useEffect(() => {
    if (step === "done") bgm.stop();
    else bgm.play("battle");
  }, [step]);
  useEffect(() => () => {
    bgm.stop();
    fx.setAims([]);
    fx.setParryCues([], () => null);
    if (nextAttackRef.current) clearTimeout(nextAttackRef.current);
  }, []);

  const enemyKind =
    step === "unison" ? ENEMY_KINDS.debtgolem : ENEMY_KINDS.minibug;
  const weakGenre: GenreId = "it";

  const float = useCallback(
    (text: string, cls: string) => {
      flashRef.current = { text, cls };
      rerender();
      setTimeout(() => {
        flashRef.current = null;
        rerender();
      }, 1200);
    },
    [rerender]
  );

  // ---------- ぼうぎょ: 攻撃予告を出す（本編と同じ照準線と、ワードの周りの輪）----------
  const syncTutCues = useCallback(() => {
    const t = telegraphRef.current;
    fx.setParryCues(
      t ? [{ id: "tut", startAt: t.at, resolveAt: t.until, windows: TUT_WIN, result: t.result }] : [],
      () => document.querySelector(".tutorial-screen .reel-card")
    );
  }, []);
  const startAttack = useCallback(() => {
    nextAttackRef.current = null;
    const at = Date.now();
    telegraphRef.current = { at, until: at + TUT_LEAD, dmg: 24, result: null, lunged: false };
    sfx.charge();
    // 本編と同じ照準線（敵 → きみ）
    fx.setAims([{ from: () => centerOf(enemySpriteEl()), to: () => [centerOf(cardOf("me"))], at, resolveAt: at + TUT_LEAD }]);
    syncTutCues();
    rerender();
  }, [rerender, syncTutCues]);
  const guardWord = (): Card => {
    const [genre, kana] = GUARD_WORDS[guardWordRef.current++ % GUARD_WORDS.length];
    return { id: cid(), kind: "genre", genre, word: new TypingWord(kana, kana) };
  };

  // ---------- 各ステップのお膳立て ----------
  const setup = useCallback(
    (s: StepId) => {
      okRef.current = false;
      fx.setAims([]);
      fx.setParryCues([], () => null);
      telegraphRef.current = null;
      if (nextAttackRef.current) clearTimeout(nextAttackRef.current);
      nextAttackRef.current = null;
      modeRef.current = "attack";
      cardsRef.current = [];

      if (s === "attack") {
        enemyMaxRef.current = 28; // 2語くらいで倒せる量（最初の1歩を軽くする）
        enemyHpRef.current = 28;
        myHpRef.current = MAX_HP;
        allyHpRef.current = MAX_HP;
        allyAliveRef.current = true;
        cardsRef.current = [
          { id: cid(), kind: "genre", genre: "food", word: new TypingWord("りんご", "りんご") },
        ];
      } else if (s === "weakness") {
        enemyMaxRef.current = 120;
        enemyHpRef.current = 120;
        cardsRef.current = [
          { id: cid(), kind: "genre", genre: "animal", word: new TypingWord("ねこ", "ねこ") },
          { id: cid(), kind: "genre", genre: "it", word: new TypingWord("バグ", "ばぐ") },
        ];
      } else if (s === "defense") {
        // ワードはふつうのこうげきのワード。予告が来ても切り替わらない
        enemyMaxRef.current = 120;
        enemyHpRef.current = 120;
        triesRef.current = 0;
        cardsRef.current = [guardWord()];
        nextAttackRef.current = setTimeout(startAttack, 1200); // ヒントを読む間をおいてから
      } else if (s === "heal") {
        myHpRef.current = 38;
        cardsRef.current = [
          { id: cid(), kind: "genre", genre: "nature", word: new TypingWord("ひかり", "ひかり") },
        ];
      } else if (s === "revive") {
        myHpRef.current = 70;
        allyAliveRef.current = false;
        allyHpRef.current = 0;
        cardsRef.current = [
          { id: cid(), kind: "revive", word: new TypingWord("なかまよたちあがれ", "なかまよたちあがれ") },
        ];
      } else if (s === "unison") {
        enemyMaxRef.current = 240;
        enemyHpRef.current = 240;
        allyAliveRef.current = true;
        allyHpRef.current = 64;
        gaugeRef.current = 100;
        cardsRef.current = [];
      }
      activeIdRef.current = cardsRef.current[0]?.id ?? "";
      rerender();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rerender, startAttack]
  );

  useEffect(() => {
    setup(step);
  }, [step, setup]);

  // どのステップで離脱したかの計測（done は STEPS に無いので末尾の番号を振る）
  useEffect(() => {
    const i = STEPS.findIndex((s) => s.id === step);
    trackTutorialStep(step, (i >= 0 ? i : STEPS.length) + 1);
  }, [step]);

  const advance = useCallback(
    (delay = 1100) => {
      if (okRef.current) return;
      okRef.current = true;
      rerender();
      setTimeout(() => {
        const i = STEPS.findIndex((s) => s.id === step);
        setStep(i >= 0 && i + 1 < STEPS.length ? STEPS[i + 1].id : "done");
      }, delay);
    },
    [step, rerender]
  );

  // ---------- ぼうぎょ: 着弾 ----------
  /** 1回の攻撃の決着。できたら次のステップへ、できなければもう一度（TUT_TRIES 回まで） */
  const finishAttack = useCallback(
    (ok: boolean) => {
      telegraphRef.current = null;
      fx.setAims([]);
      syncTutCues();
      triesRef.current++;
      if (ok || triesRef.current >= TUT_TRIES) advance(1600);
      else nextAttackRef.current = setTimeout(startAttack, 1800);
    },
    [advance, startAttack, syncTutCues]
  );
  useEffect(() => {
    if (step !== "defense") return;
    const iv = setInterval(() => {
      const t = telegraphRef.current;
      if (!t) return;
      const now = Date.now();
      // 本編と同じく、輪がふちに重なる瞬間に飛びかかりが届くよう少し先に出す
      if (!t.lunged && now >= t.until - 180) {
        t.lunged = true;
        lunge(enemySpriteEl(), centerOf(cardOf("me")));
        sfx.enemyAttack();
      }
      const hitAt = t.result === "guard" ? t.until : t.until + lateGrace(TUT_WIN);
      if (now < hitAt) return;
      const dmg = Math.round(t.dmg * parryTakenMult(t.result));
      myHpRef.current = Math.max(1, myHpRef.current - dmg);
      if (t.result === "guard") {
        guardFeel(cardOf("me"));
        float(`🛡️ガード -${dmg}`, "float-guard");
      } else {
        hurtFeel(cardOf("me"));
        float(`-${dmg}`, "float-hurt");
      }
      // 失敗しても何度かやり直せる。それでもだめなら先へ進む（流れを止めない）
      finishAttack(t.result === "guard");
      rerender();
    }, 40);
    return () => clearInterval(iv);
  }, [step, float, rerender, finishAttack]);

  /** ワードを打ち切った瞬間の ぼうぎょ判定（本編の tryParry と同じルール） */
  const tutParry = useCallback(
    (at: number) => {
      const t = telegraphRef.current;
      if (!t || t.result === "just") return;
      const r = judgeParry(at, t.until, TUT_WIN);
      if (r === "early") {
        // 輪が縮みはじめてからの早打ちだけ「まだ早い」と知らせる（ずっと前に打ち終わるのはふつうの攻撃）
        if (t.until - at <= TUNING.parryRingLead) float("まだ はやい！", "float-dmg");
        return;
      }
      if (r === "guard") {
        if (t.result) return;
        t.result = "guard";
        guardReadyFeel(cardOf("me"));
        syncTutCues();
        return;
      }
      t.result = "just";
      const counter = Math.round(t.dmg * TUNING.parryCounterMult);
      enemyHpRef.current = Math.max(1, enemyHpRef.current - counter);
      hitRef.current = Date.now();
      parryFeel(wordCardEl(), enemySpriteEl(), cardOf("me"));
      float(`⚡ジャスト! はんげき ${counter}`, "float-parry");
      finishAttack(true);
    },
    [float, finishAttack, syncTutCues]
  );

  // ---------- ワード完了時の処理 ----------
  const onWordDone = useCallback(
    (card: Card) => {
      const kana = card.word.kana.length;
      const crit = card.word.missCount === 0;

      if (card.kind === "revive") {
        allyAliveRef.current = true;
        allyHpRef.current = Math.round(MAX_HP * TUNING.reviveHpRatio);
        sfx.revive();
        fx.pillar(centerOf(cardOf("ally")));
        float("⛑️ふっかつ！", "float-heal");
        advance(1300);
        return;
      }
      if (card.kind === "unison") {
        const dmg = TUNING.unisonDmgPerPlayer * 2;
        enemyHpRef.current = Math.max(0, enemyHpRef.current - dmg);
        hitRef.current = Date.now();
        gaugeRef.current = 0;
        // 本編と同じく、成功したら生存者全員が回復する
        const heal = Math.round(MAX_HP * TUNING.unisonHealRatio);
        myHpRef.current = Math.min(MAX_HP, myHpRef.current + heal);
        allyHpRef.current = Math.min(MAX_HP, allyHpRef.current + heal);
        unisonFeel([cardOf("me"), cardOf("ally")], [enemySpriteEl()]);
        float(`✨ユニゾン ${dmg}! みんな+${heal}`, "float-crit");
        advance(1600);
        return;
      }

      // 通常ワード
      if (modeRef.current === "heal") {
        const amount = Math.round(kana * TUNING.healPerKana * (crit ? 1.2 : 1));
        myHpRef.current = Math.min(MAX_HP, myHpRef.current + amount);
        sfx.heal();
        fx.sparks(centerOf(cardOf("me")), "#8be08b", 14, 0.28);
        float(`+${amount}`, "float-heal");
        advance();
        return;
      }
      if (step === "heal") {
        // 攻撃モードのまま打ち切った → 回復にならないことを見せて、もう1語出す
        float("こうげきになっちゃった！", "float-dmg");
        cardsRef.current = [
          { id: cid(), kind: "genre", genre: "nature", word: new TypingWord("にじ", "にじ") },
        ];
        activeIdRef.current = cardsRef.current[0].id;
        rerender();
        return;
      }

      const weak = card.genre === weakGenre && step === "weakness";
      const mult = (weak ? TUNING.weaknessMult : 1) * (crit ? TUNING.critMult : 1);
      const dmg = Math.round(kana * TUNING.wordBonusPerKana * mult * 1.25);
      enemyHpRef.current = Math.max(0, enemyHpRef.current - dmg);
      hitRef.current = Date.now();
      strikeFeel(enemySpriteEl(), weak, crit);
      // ぼうぎょの練習中は、ダメージの数字より「まだ早い／ジャスト」の合図を見せる
      if (step !== "defense") {
        float(
          `${weak ? `弱点×${TUNING.weaknessMult}! ` : ""}${crit ? "会心! " : ""}${dmg}`,
          weak || crit ? "float-crit" : "float-dmg"
        );
      }

      if (step === "attack") {
        if (enemyHpRef.current <= 0) {
          sfx.kill();
          fx.explode(centerOf(enemySpriteEl()));
          advance(1300);
        } else {
          // 倒しきれなければ同じ敵にもう1語
          cardsRef.current = [
            { id: cid(), kind: "genre", genre: "food", word: new TypingWord("たまご", "たまご") },
          ];
          activeIdRef.current = cardsRef.current[0].id;
        }
      } else if (step === "defense") {
        // ぼうぎょの練習中は、打ち切るたびに次の短いワードが来る（敵はたおれない）
        enemyHpRef.current = Math.max(1, enemyHpRef.current);
        cardsRef.current = [guardWord()];
        activeIdRef.current = cardsRef.current[0].id;
      } else if (step === "weakness") {
        if (weak) {
          advance(1400);
        } else {
          // 弱点でない方を打った → 威力の差を体感させて、弱点カードだけ残す
          float("弱点じゃないと ひかえめ…", "float-dmg");
          cardsRef.current = [
            { id: cid(), kind: "genre", genre: "it", word: new TypingWord("サーバー", "さーばー") },
          ];
          activeIdRef.current = cardsRef.current[0].id;
        }
      }
      rerender();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [step, advance, float, rerender]
  );

  // ---------- 1打鍵の処理（物理キーボードとタッチキーボード共通） ----------
  const handleChar = useCallback(
    (ch: string) => {
      if (step === "done") return;
      const card = cardsRef.current.find((c) => c.id === activeIdRef.current);
      if (!card || card.word.finished) return;
      // 回復ステップでは攻撃モードのままだと進まない（切り替えに気づいてもらう）
      if (card.word.input(ch)) {
        comboRef.current++;
        sfx.type(comboRef.current);
        // 本編と同じく、打鍵のたびに弾が飛ぶ（こうげきは敵へ、かいふくは自分へ）
        if (card.kind === "genre") {
          if (modeRef.current === "heal") fx.bolt(centerOf(wordCardEl()), centerOf(cardOf("me")), "#8be08b");
          else fx.bolt(centerOf(wordCardEl()), centerOf(enemySpriteEl()), "#9be7ff");
        }
        if (card.word.finished) {
          // どのワードでも、着弾の直前に打ち切れば ぼうぎょになる（本編と同じ）
          if (step === "defense") tutParry(Date.now());
          onWordDone(card);
        }
      } else {
        comboRef.current = 0;
        sfx.miss();
        fx.sparks(centerOf(wordCardEl()), "#f87171", 8, 0.25);
      }
      rerender();
    },
    [step, onWordDone, tutParry, rerender]
  );

  // ---------- キー入力（物理キーボード） ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (step === "done") return;

      if (e.key === "Tab") {
        e.preventDefault();
        const cards = cardsRef.current;
        if (cards.length > 1) {
          activeIdRef.current = nextReelId(cards, activeIdRef.current, e.shiftKey ? -1 : 1);
          rerender();
        }
        return;
      }
      if (e.key === " ") {
        e.preventDefault();
        modeRef.current = modeRef.current === "attack" ? "heal" : "attack";
        rerender();
        return;
      }
      if (!/^[a-z0-9\-,.!?/]$/i.test(e.key)) return;
      e.preventDefault();
      handleChar(e.key);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step, handleChar, rerender]);

  // ---------- ユニゾン発動 ----------
  const fireUnison = () => {
    cardsRef.current = [
      {
        id: cid(),
        kind: "unison",
        word: new TypingWord("みんなのこころをひとつに", "みんなのこころをひとつに"),
      },
    ];
    activeIdRef.current = cardsRef.current[0].id;
    sfx.unison();
    rerender();
  };

  // ---------- 表示 ----------
  const now = Date.now();
  const activeCard = cardsRef.current.find((c) => c.id === activeIdRef.current);
  const stepIdx = STEPS.findIndex((s) => s.id === step);
  const healMode = modeRef.current === "heal";
  const tele = telegraphRef.current;
  const unisonReady = step === "unison" && cardsRef.current.length === 0;

  // ヒントは1行だけ。数値は本編の定数から出す（ベタ書き禁止）
  const HINTS: Record<StepId, { main: string; sub?: string }> = {
    attack: {
      main: "ローマ字で打つと ダメージ！",
      sub: "1打鍵ごとに敵がのけぞる。ミスなく打ち切ると会心（×" + TUNING.critMult + "）",
    },
    weakness: {
      main: TOUCH
        ? "「つぎ」で リールを回して ⚡弱点 のワードにしてから打とう"
        : "Tab で リールを回して ⚡弱点 のワードにしてから打とう",
      sub: `弱点ジャンルは ×${TUNING.weaknessMult}（ボスは ×${TUNING.bossWeaknessMult}）。下のチップが乗っているワード`,
    },
    defense: {
      main: "輪が ワードに かさなる瞬間に 打ち切れ！",
      sub: `少し早めなら ガード（ダメージ×${TUNING.guardTakenMult}）。ぴったりなら ジャスト（${
        TUNING.parryTakenMult === 0 ? "ダメージ0" : `ダメージ×${TUNING.parryTakenMult}`
      }＋はんげき）`,
    },
    heal: {
      main: TOUCH
        ? "ライフがピンチ！ 💚かいふく をタップしてから打とう"
        : "ライフがピンチ！ Space で 💚かいふく に切りかえて打とう",
      sub: "同じタイピングでも 攻撃か回復かが変わる",
    },
    revive: {
      main: "なかまが きぜつした！ そせいワードで助けよう",
      sub: "全員たおれなければ 負けにならない",
    },
    unison: {
      main: "ゲージ満タン！ ✨ユニゾン を押して全員で打ち切れ",
      sub: `チームの必殺技。全員そろえば大ダメージ＋みんなのHPが${Math.round(
        TUNING.unisonHealRatio * 100
      )}%回復`,
    },
    done: { main: "", sub: "" },
  };

  if (step === "done") {
    // ミス自傷のある最初のティア（へる/いんせいむを足しても自動追従）
    const missTier = TEAM_DIFFS.map((d) => DIFF_TUNING[d]).find((t) => t.missSelfDamage > 0);
    return (
      <div className="screen center tutorial-done-screen">
        <h1 className="clear-title"><PixelIcon name="book" /> チュートリアル しゅうりょう！</h1>
        <div className="tutorial-summary">
          <div className="tut-sum-row">
            <span><PixelIcon name="bolt" /></span>
            <span>
              弱点カードは ×{TUNING.weaknessMult}、ボスなら ×{TUNING.bossWeaknessMult}。
              速く打つより <b>選んで打つ</b> ほうが強い
            </span>
          </div>
          <div className="tut-sum-row">
            <span><PixelIcon name="chain" /></span>
            <span>
              仲間の完了から{Math.round(TUNING.chainWindow / 1000)}秒以内に完了すると
              チェイン（最大+{Math.round(TUNING.chainBonusMax * 100)}%）
            </span>
          </div>
          <div className="tut-sum-row">
            <span><PixelIcon name="numbers" /></span>
            <span>
              敵が複数いるときは <b>1〜9 キー</b>（またはタップ）でねらう敵を変えられる
            </span>
          </div>
          <div className="tut-sum-row">
            <span><PixelIcon name="chest" /></span>
            <span>
              ステージクリアで <b>そうびを1つえらぶ</b>。実績から見た「得意な行動」に合う
              おすすめが最初から選ばれているので、迷ったらそのままでOK
            </span>
          </div>
          <div className="tut-sum-row">
            <span><Px>{roleDef("healer").icon}</Px></span>
            <span>ヒーラーが1人いると安定。ロールとなまえは部屋（じゅんびのやかた）で決める</span>
          </div>
          <div className="tut-sum-row">
            <span><Px>{roleDef("berserker").icon}</Px></span>
            <span>
              {roleDef("berserker").label}は <b>ノーミスで打ち切るごとに火力+
              {Math.round(BERSERK.perStack * 100)}%</b>（最大×{FURY_MAX_MULT}）。
              ミスすると元にもどり、かいふくはできない。自信のある人向け
            </span>
          </div>
          <div className="tut-sum-row">
            <span><PixelIcon name="tent" /></span>
            <span>
              難易度は部屋（じゅんびのやかた）で決める。
              <b>自分の出題だけ「かんたん」</b>にもできるので、
              打つのが苦手な人も同じ部屋で遊べる
            </span>
          </div>
          {missTier && (
            <div className="tut-sum-row">
              <span><PixelIcon name="burst" /></span>
              <span>
                てきの強さ「{missTier.label}」以上は、<b>ミスすると自分のHPが -{missTier.missSelfDamage}</b>。
                せいかくに打つほど強い
              </span>
            </div>
          )}
          <div className="tut-sum-row">
            <span><PixelIcon name="trophy" /></span>
            <span>
              バトルのあとは <PixelIcon name="keyboard" />はやさ・<PixelIcon name="target" />せいかくさ・
              <PixelIcon name="fire" />コンボ で ランクがつく
              <span className="tut-grades">
                {[...GRADE.ranks].reverse().map((r) => (
                  <span key={r.id} className="tut-grade" style={{ "--grade-color": r.color } as CSSProperties}>
                    <b>{r.id}</b>
                    {r.min}てん〜
                  </span>
                ))}
              </span>
            </span>
          </div>
          <div className="tut-sum-row">
            <span><PixelIcon name="sound" /></span>
            <span>
              おとの大きさは 画面右上の <PixelIcon name="sound" /> ボタンで <b>大 → 小 → なし</b> と切りかえられる
            </span>
          </div>
          <div className="tut-sum-row">
            <span><PixelIcon name="skull" /></span>
            <span>
              トップの「うぉーろーど」は終わりなき戦い。{SURVIVAL.bossEvery}ウェーブごとにボス、
              全滅するまでに<b>たおした数</b>をきそう。難易度は同じく部屋で決める
            </span>
          </div>
        </div>
        <div className="result-actions">
          <button className="btn primary big" onClick={onExit}>
            タイトルへ もどる
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="screen battle-screen tutorial-screen"
      style={{ background: "linear-gradient(180deg,#0d1b2a 0%,#16324a 55%,#0a1522 100%)" }}
      // 本編と同じく、着弾時刻を外から読めるようにしておく（撮影ツール・確認用）
      data-parry-at={tele && tele.result !== "just" ? `${tele.until}${tele.result === "guard" ? "g" : ""}` : ""}
      data-parry-window={`${TUT_WIN.guard},${TUT_WIN.just}`}
    >
      {/* 進行度 */}
      <div className="tutorial-top">
        <div className="tutorial-steps">
          {STEPS.map((s, i) => (
            <span
              key={s.id}
              className={`tut-step ${i === stepIdx ? "cur" : ""} ${i < stepIdx ? "done" : ""}`}
            >
              {s.label}
            </span>
          ))}
        </div>
        <SoundToggle />
        <button className="btn ghost tut-skip" onClick={onExit}>
          やめる
        </button>
      </div>

      {/* ヒント（1行＋補足1行だけ） */}
      <div className="tutorial-hint">
        <div className="tut-hint-main"><Px>{HINTS[step].main}</Px></div>
        {HINTS[step].sub && <div className="tut-hint-sub"><Px>{HINTS[step].sub}</Px></div>}
      </div>

      {/* 敵 */}
      <div className="enemy-area">
        {step !== "heal" && step !== "revive" && (
          <div
            className={`enemy-card ${enemyKind.boss ? "boss" : ""} targeted ${
              now - hitRef.current < 200 ? "hit" : ""
            } ${enemyHpRef.current <= 0 ? "dead" : ""} ${tele ? "charging" : ""}`}
            style={
              tele
                ? ({ "--charge": Math.min(1, (now - tele.at) / (tele.until - tele.at)) } as CSSProperties)
                : undefined
            }
          >
            <img
              className={`enemy-sprite ${enemyHpRef.current <= 0 ? "ko" : ""}`}
              src={enAsset(enemyKind.sprite)}
              alt=""
              draggable={false}
            />
            <div className="enemy-name">
              {enemyKind.boss && <PixelIcon name="crown" />}
              {enemyKind.name}
            </div>
            <div className="bar enemy-hp-bar">
              <div
                className="bar-fill hp-fill"
                style={{ width: `${(enemyHpRef.current / enemyMaxRef.current) * 100}%` }}
              />
            </div>
            {step === "weakness" && (
              <div className="weakness-chip">
                弱点:<Px>{genreOf(weakGenre).icon}</Px>
                {genreOf(weakGenre).label} ×{TUNING.weaknessMult}
              </div>
            )}
            {tele && (
              <div className="telegraph-warn">
                <PixelIcon name="warning" />こうげき! {Math.max(0, Math.ceil((tele.until - now) / 1000))}
              </div>
            )}
          </div>
        )}
        <div className="float-layer enemy-floats">
          {flashRef.current && (
            <div className={`float ${flashRef.current.cls}`}><Px>{flashRef.current.text}</Px></div>
          )}
        </div>
      </div>

      {/* 味方 */}
      <div className="party-area">
        <div className="player-card me" data-pid="me">
          <div className="player-head">
            <img className="avatar" src={alienFor(0, myHpRef.current >= 60)} alt="" />
            <span className="player-role"><Px>{roleDef("attacker").icon}</Px></span>
            <span className="player-name">きみ</span>
          </div>
          <div className="bar player-hp-bar">
            <div
              className={`bar-fill hp-fill ${myHpRef.current / MAX_HP < 0.3 ? "low" : ""}`}
              style={{ width: `${(myHpRef.current / MAX_HP) * 100}%` }}
            />
          </div>
          <div className="player-hp-num">
            {myHpRef.current}/{MAX_HP}
          </div>
        </div>
        <div className={`player-card ${allyAliveRef.current ? "" : "downed"}`} data-pid="ally">
          <div className="player-head">
            <img className="avatar" src={alienFor(1, allyAliveRef.current)} alt="" />
            <span className="player-role"><Px>{roleDef("healer").icon}</Px></span>
            <span className="player-name">なかま</span>
          </div>
          <div className="bar player-hp-bar">
            <div
              className="bar-fill hp-fill"
              style={{ width: `${(allyHpRef.current / MAX_HP) * 100}%` }}
            />
          </div>
          <div className="player-hp-num">
            <Px>{allyAliveRef.current ? `${allyHpRef.current}/${MAX_HP}` : "😵 きぜつ中"}</Px>
          </div>
        </div>
      </div>

      {/* 入力パネル */}
      <div className="typing-panel">
        <div className="mode-row">
          <button
            className={`mode-btn attack ${!healMode ? "sel" : ""}`}
            onClick={() => {
              modeRef.current = "attack";
              rerender();
            }}
          >
            <PixelIcon name="swords" /> こうげき
          </button>
          <button
            className={`mode-btn heal ${healMode ? "sel" : ""} ${
              step === "heal" && !healMode ? "want" : ""
            }`}
            onClick={() => {
              modeRef.current = "heal";
              rerender();
            }}
          >
            <PixelIcon name="heart" /> かいふく
          </button>
          {step === "unison" && (
            <button
              className={`btn unison-btn ${unisonReady ? "ready" : ""}`}
              disabled={!unisonReady}
              onClick={fireUnison}
            >
              <PixelIcon name="sparkle" />ユニゾン
            </button>
          )}
        </div>

        {/* 本編と同じリールUI（1枚だけ見せて Tab／つぎ で回す） */}
        <WordReel
          activeId={activeIdRef.current}
          onSelect={(id) => {
            activeIdRef.current = id;
            rerender();
          }}
          items={cardsRef.current.map((c): ReelItem => {
            const weakHit = c.kind === "genre" && c.genre === weakGenre && step === "weakness";
            const g = c.genre ? genreOf(c.genre) : null;
            const label =
              c.kind === "revive"
                  ? "⛑️そせい: なかま"
                  : c.kind === "unison"
                    ? "✨ユニゾンアタック"
                    : `${g?.icon}${g?.label}${weakHit ? ` ⚡弱点×${TUNING.weaknessMult}` : ""}`;
            const chip =
              c.kind === "revive"
                  ? "⛑️"
                  : c.kind === "unison"
                    ? "✨"
                    : g?.icon ?? "❔";
            return {
              id: c.id,
              kind: c.kind,
              label,
              chip,
              word: c.word,
              weak: weakHit,
              want: step === "weakness" && weakHit,
            };
          })}
        />
        {unisonReady && (
          <div className="tut-waiting">↑ <PixelIcon name="sparkle" />ユニゾン を押してみよう</div>
        )}

        {okRef.current && <div className="tut-ok">✓ できた！</div>}
        {step === "defense" && triesRef.current > 0 && !okRef.current && (
          <div className="tut-nudge">
            <Px>さいごの1文字は 輪が かさなるまで ためておこう</Px>
          </div>
        )}
        {activeCard && step === "heal" && !healMode && (
          <div className="tut-nudge">
            <Px>{TOUCH
              ? "💚かいふく をタップしてから打とう"
              : "Space をおして 💚かいふく にしてから打とう"}</Px>
          </div>
        )}
      </div>

      {/* タッチキーボード（スマホ・タブレット） */}
      {TOUCH && activeCard && !activeCard.word.finished && (
        <TouchKeyboard
          onKey={handleChar}
          nextKey={activeCard.word.romajiParts()[1][0]}
        />
      )}
    </div>
  );
}
