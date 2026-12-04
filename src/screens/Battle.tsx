import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import type { Session } from "../App";
import type {
  GimmickEvent,
  PlayerState,
  RoomState,
  TelegraphEvent,
} from "../game/types";
import {
  BERSERK,
  DIFF_TUNING,
  ENEMY_KINDS,
  STAGES,
  TUNING,
  equipDef,
  furyMult,
  roleDef,
} from "../game/data";
import { HostBrain } from "../game/host";
import {
  judgeParry,
  lateGrace,
  parryTakenMult,
  parryWindows,
  type ParryCue,
  type ParryResult,
} from "../game/parry";
import { Room, aliveEnemies, allPlayers, isSurvival } from "../game/room";
import { TypingWord } from "../typing/romaji";
import { kanjiFor } from "../typing/kanji";
import {
  GENRES,
  pickRevive,
  pickUnison,
  pickWord,
  type GenreId,
} from "../typing/words";
import { sfx } from "../sfx";
import { bgm } from "../bgm";
import { fireAndForget } from "../net/store";
import { alienFor, enAsset } from "../assets";
import { TouchKeyboard, isTouchDevice } from "../ui/TouchKeyboard";
import { ReelCard, WordReel, WordText, nextReelId, type ReelItem } from "../ui/WordReel";
import { WordLane, type LaneAnchor } from "../ui/WordLane";
import { DisplayToggles, useDisplayPrefs } from "../ui/DisplayToggles";
import { PixelIcon, Px } from "../ui/PixelIcon";
import { centerOf, flashScreen, fx, lunge, punch, rattle } from "../ui/fx";
import {
  guardFeel,
  guardReadyFeel,
  hurtFeel,
  parryFeel,
  strikeFeel,
  unisonFeel,
} from "../ui/feel";
import { SoundToggle } from "../ui/SoundToggle";
import { roomCodeLabel } from "../lab";

const TOUCH = isTouchDevice();

interface Props {
  session: Session;
  state: RoomState;
  onLeave: () => void;
}

// ---- ローカルカード型 ----
interface GenreCard {
  kind: "genre";
  id: string;
  genre: GenreId;
  word: TypingWord;
}
interface ReviveCard {
  kind: "revive";
  id: string; // "revive_" + pid
  pid: string;
  word: TypingWord;
}
type Card = GenreCard | ReviveCard;

/** 自分に向かってくる攻撃1つ（ぼうぎょ＝パリィの判定待ち）。ワードは切り替えない */
interface Incoming {
  id: string; // event id
  enemyIdx: number;
  dmg: number;
  startAt: number; // 自分の時計
  resolveAt: number; // 自分の時計での着弾
  result: ParryResult | null; // guard = 構えて着弾待ち / just = はじき返して決着
}

interface FloatFx {
  id: number;
  text: string;
  cls: string;
  area: "enemy" | "self";
}

// コンボの熱さ（打鍵エフェクトの色・パネルの光り方が段階で変わる）
const COMBO_TIERS = [10, 30, 60];
const COMBO_COLORS = ["#9be7ff", "#ffd866", "#ff9f43", "#ff5fd2"];
const comboTier = (combo: number) => COMBO_TIERS.filter((n) => combo >= n).length;
/** コンボがこの数の倍数に届くたびに祝う */
const COMBO_MILESTONE = 25;

// エフェクトの発射元・着弾先（DOM から位置を拾う。state には持たない）
const enemySpriteEl = (key: string) =>
  document.querySelector(`.enemy-card[data-ekey="${key}"] .enemy-sprite`);
const playerCardEl = (pid: string) => document.querySelector(`.player-card[data-pid="${pid}"]`);
const wordCardEl = () => document.querySelector(".unison-card, .reel-card");
// lunge() は 360ms の真ん中で相手に届く。輪がふちに重なる瞬間（着弾）に届くよう、そのぶん先に飛ばす
const LUNGE_REACH_MS = 180;

let uidSeq = 0;
const uid = () => `c${uidSeq++}`;
const pickRand = <T,>(arr: T[]): T => arr[Math.floor(Math.random() * arr.length)];

export function Battle({ session, state, onLeave }: Props) {
  const { room } = session;
  const me = state.players?.[room.myId];
  const isHost = state.meta.hostId === room.myId;
  const isSpectator = room.spectator || !me;
  const stage = STAGES[state.meta.stageIdx] ?? STAGES[0];

  const stateRef = useRef(state);
  stateRef.current = state;

  const [, setTick] = useState(0);
  const forceUpdate = useCallback(() => setTick((t) => t + 1), []);
  const [modeState, setMode] = useState<"attack" | "heal">("attack");
  // かいふくの無いロール（ばーさーかー）は常にこうげき
  const myRole = roleDef(me?.role ?? "attacker");
  const mode: "attack" | "heal" = myRole.noHeal ? "attack" : modeState;
  const [targetKey, setTargetKey] = useState("0");
  const [activeCardId, setActiveCardId] = useState<string>("");
  const [shake, setShake] = useState(false);
  const [combo, setCombo] = useState(0);
  const [missFlash, setMissFlash] = useState(false);
  // ワードの位置・表記（この端末だけの設定。仲間の画面には影響しない）
  const { wordPos } = useDisplayPrefs();

  const genreCardsRef = useRef<GenreCard[]>([]);
  const incomingRef = useRef<Map<string, Incoming>>(new Map());
  const reviveWordsRef = useRef<Map<string, TypingWord>>(new Map());
  const unisonWordRef = useRef<{ deadline: number; word: TypingWord } | null>(null);
  const floatsRef = useRef<FloatFx[]>([]);
  const processedEvents = useRef<Set<string>>(new Set());
  const pendingDmg = useRef(0);
  const pendingHeal = useRef(0);
  const statsDelta = useRef({
    damage: 0, heal: 0, typed: 0, miss: 0, words: 0,
    defended: 0, revived: 0, kills: 0, maxCombo: 0,
  });
  const localSessionStats = useRef({ typed: 0, miss: 0, startAt: Date.now() });
  const inkUntil = useRef(0);
  const kataUntil = useRef(0);
  // 攻撃予告の「自分の時計での」解決時刻。ホストの時計とズレていても
  // 予告が消えない／早く消えることがないよう、受信時刻＋猶予で持つ
  const teleLocalRef = useRef<Record<string, number>>({});
  const enemyHitAt = useRef<Record<string, number>>({});
  const lungedRef = useRef<Set<string>>(new Set());
  const [bossIntro, setBossIntro] = useState<string | null>(null);
  const enemyAliveRef = useRef<Record<string, boolean>>({});
  const playerAliveRef = useRef<Record<string, boolean>>({});
  const unisonDoneRef = useRef<Record<string, boolean>>({});
  const chainSeenRef = useRef(0);
  const revivedByMeAt = useRef(0);
  const comboRef = useRef(0);
  // ばーさーかーのいかりスタック。計算はこのローカル値、RTDB は仲間に見せるためのミラー
  const furyRef = useRef(0);
  const [fury, setFuryState] = useState(0);
  const setFury = useCallback(
    (n: number) => {
      if (n === furyRef.current) return;
      furyRef.current = n;
      setFuryState(n);
      fireAndForget("いかり同期", room.setFury(n));
    },
    [room]
  );
  // ステージをまたいだら 0 から（コンボと同じ）。前ステージの値が RTDB に残らないよう明示的に書く
  useEffect(() => {
    if (!isSpectator && myRole.fury) fireAndForget("いかり初期化", room.setFury(0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const activeCardRef = useRef<Card | null>(null);
  const cardsRef = useRef<Card[]>([]);

  const brain = useMemo(() => new HostBrain(room), [room]);

  // ---------- カード生成 ----------
  const makeGenreCard = useCallback(
    (excludeGenres: GenreId[]): GenreCard => {
      const diff = stateRef.current.players?.[room.myId]?.diff ?? "normal";
      const candidates = GENRES.filter((g) => !excludeGenres.includes(g.id));
      const g = pickRand(candidates.length > 0 ? candidates : GENRES);
      const w = pickWord(g.id, diff);
      return { kind: "genre", id: uid(), genre: g.id, word: new TypingWord(w.d, w.k, kanjiFor(w.d, g.id)) };
    },
    [room.myId]
  );

  const regenAllCards = useCallback(() => {
    const cards: GenreCard[] = [];
    for (let i = 0; i < 3; i++) {
      cards.push(makeGenreCard(cards.map((c) => c.genre)));
    }
    genreCardsRef.current = cards;
    forceUpdate();
  }, [makeGenreCard, forceUpdate]);

  useEffect(() => {
    if (!isSpectator) regenAllCards();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- エフェクト ----------
  const addFloat = useCallback(
    (text: string, cls: string, area: "enemy" | "self") => {
      const id = uidSeq++;
      floatsRef.current = [...floatsRef.current.slice(-14), { id, text, cls, area }];
      forceUpdate();
      setTimeout(() => {
        floatsRef.current = floatsRef.current.filter((f) => f.id !== id);
        forceUpdate();
      }, 1100);
    },
    [forceUpdate]
  );

  const doShake = useCallback(() => {
    setShake(true);
    setTimeout(() => setShake(false), 400);
  }, []);

  // ---------- ターゲット自動補正 ----------
  useEffect(() => {
    const enemies = state.enemies ?? {};
    const t = enemies[targetKey];
    if (!t || !t.alive) {
      const first = aliveEnemies(state)[0];
      if (first) setTargetKey(first[0]);
    }
  }, [state, targetKey]);

  // ---------- イベント処理（telegraph / gimmick / info）----------
  useEffect(() => {
    const events = state.events ?? {};
    for (const [id, ev] of Object.entries(events)) {
      if (processedEvents.current.has(id)) continue;
      processedEvents.current.add(id);
      if (ev.type === "telegraph") {
        const t = ev as TelegraphEvent;
        const resolveAt = Date.now() + Math.max(0, t.resolveAt - t.at);
        teleLocalRef.current[id] = resolveAt;
        // 全体攻撃は targets:[] で送られるが、RTDB は空配列を削除するので undefined で届く
        const targets = t.targets ?? [];
        const targetsMe =
          !isSpectator && (targets.length === 0 || targets.includes(room.myId));
        // 全体攻撃（ボスのいかり爆発）は画面ごと赤く染めて知らせる
        if (targets.length === 0) {
          sfx.rage();
          flashScreen("rage", 700);
        }
        // ねらわれても、打っているワードはそのまま。ワードの周りに輪が出て、着弾に向けて縮む
        if (targetsMe && me?.alive) {
          incomingRef.current.set(id, {
            id,
            enemyIdx: t.enemyIdx,
            dmg: t.dmg,
            startAt: Date.now(),
            resolveAt,
            result: null,
          });
          syncCues();
          sfx.charge();
          forceUpdate();
        }
      } else if (ev.type === "gimmick") {
        const g = ev as GimmickEvent;
        if (g.gimmick === "ink") inkUntil.current = Date.now() + g.duration;
        if (g.gimmick === "katakana") kataUntil.current = Date.now() + g.duration;
        if (g.gimmick === "shuffle" && !isSpectator) regenAllCards();
        forceUpdate();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.events, isSpectator, me?.alive, room.myId, regenAllCards, forceUpdate]);

  // ---------- ぼうぎょ（パリィ）----------
  // 輪（合図）をいまの攻撃に合わせる。段階2の敵の動きも ParryCue の時刻に合わせられる
  const syncCues = useCallback(() => {
    const w = parryWindows(stateRef.current.meta.diff);
    const cues: ParryCue[] = [...incomingRef.current.values()].map((inc) => ({
      id: inc.id,
      startAt: inc.startAt,
      resolveAt: inc.resolveAt,
      windows: w,
      result: inc.result,
    }));
    fx.setParryCues(cues, () =>
      document.querySelector(".battle-screen .unison-card, .battle-screen .reel-card")
    );
  }, []);
  useEffect(() => () => fx.setParryCues([], () => null), []);

  /** 被弾（またはガードで受けた）を自分のライフに書く。result = null は ぼうぎょ失敗 */
  const takeHit = useCallback(
    (inc: Incoming, result: ParryResult | null) => {
      const myself = stateRef.current.players?.[room.myId];
      if (!myself?.alive) return;
      // 受けたら最低1は減る（今までと同じ）。倍率 0 のときだけ無傷
      const mult = Room.takenMult(myself) * parryTakenMult(result);
      const dmg = mult > 0 ? Math.max(1, Math.round(inc.dmg * mult)) : 0;
      if (dmg > 0) fireAndForget("被ダメージ適用", room.damageSelf(dmg));
      const me = playerCardEl(room.myId);
      if (result === "guard") {
        guardFeel(me);
        addFloat(`🛡️ガード -${dmg}`, "float-guard", "self");
      } else {
        hurtFeel(me);
        doShake();
        addFloat(`-${dmg}`, "float-hurt", "self");
      }
    },
    [room, addFloat, doShake]
  );

  /** ジャストガードの決着: 0ダメージ（parryTakenMult）＋攻撃してきた敵へはんげき */
  const takeParried = useCallback((inc: Incoming) => {
    const s = stateRef.current;
    const myself = s.players?.[room.myId];
    if (!myself) return;
    const key = String(inc.enemyIdx);
    parryFeel(wordCardEl(), enemySpriteEl(key), playerCardEl(room.myId));
    addFloat("⚡ジャスト!", "float-parry", "self");
    const taken = Math.round(inc.dmg * Room.takenMult(myself) * parryTakenMult("just"));
    if (taken > 0) fireAndForget("被ダメージ適用", room.damageSelf(taken));
    const counter = Math.max(1, Math.round(inc.dmg * TUNING.parryCounterMult));
    if ((s.enemies ?? {})[key]?.alive) {
      statsDelta.current.damage += counter;
      enemyHitAt.current[key] = Date.now();
      setTimeout(() => addFloat(`はんげき ${counter}`, "float-crit", "enemy"), 260);
      fireAndForget(
        "はんげき",
        room.damageEnemy(inc.enemyIdx, counter).then((killed) => {
          if (killed) statsDelta.current.kills++;
        })
      );
    }
  }, [room, addFloat]);

  /**
   * どれかのワードを打ち切った瞬間に呼ぶ。着弾の窓の中なら ガード／ジャスト になる。
   * 窓より早ければ何もしない（ふつうの攻撃・回復として効くだけ）
   */
  const tryParry = useCallback(
    (at: number) => {
      const s = stateRef.current;
      const myself = s.players?.[room.myId];
      if (!myself?.alive || incomingRef.current.size === 0) return;
      const w = parryWindows(s.meta.diff);
      let changed = false;
      for (const inc of [...incomingRef.current.values()]) {
        if (inc.result === "just") continue;
        const r = judgeParry(at, inc.resolveAt, w);
        if (r === "early") continue;
        if (r === "guard") {
          if (inc.result) continue;
          inc.result = "guard";
          statsDelta.current.defended++;
          guardReadyFeel(playerCardEl(room.myId));
          changed = true;
          continue;
        }
        // ジャスト: その場で決着。0ダメージ＋攻撃してきた敵へはんげき
        if (!inc.result) statsDelta.current.defended++;
        inc.result = "just";
        incomingRef.current.delete(inc.id);
        lungedRef.current.add(inc.id); // はじき返したので、この画面では飛びかかりを出さない
        changed = true;
        takeParried(inc);
      }
      if (changed) {
        syncCues();
        forceUpdate();
      }
    },
    [room, syncCues, takeParried, forceUpdate]
  );

  // 着弾の処理（被ダメ適用は各自）と、敵の飛びかかり。輪と合わせるため細かい刻みで見る
  useEffect(() => {
    const iv = setInterval(() => {
      const now = Date.now();
      const s = stateRef.current;
      const w = parryWindows(s.meta.diff);
      let changed = false;
      for (const inc of [...incomingRef.current.values()]) {
        const ev = (s.events ?? {})[inc.id] as TelegraphEvent | undefined;
        const attacker = ev ? (s.enemies ?? {})[String(ev.enemyIdx)] : undefined;
        // 予告した敵が倒れた／ウェーブが進んで予告が消えた → 攻撃は来ない
        if (!ev || !attacker?.alive) {
          incomingRef.current.delete(inc.id);
          changed = true;
          continue;
        }
        // ガードは着弾の瞬間に受ける。何もしなければ、遅れたジャストを待ってから当たる
        const hitAt = inc.result === "guard" ? inc.resolveAt : inc.resolveAt + lateGrace(w);
        if (now < hitAt) continue;
        incomingRef.current.delete(inc.id);
        changed = true;
        takeHit(inc, inc.result);
      }
      // 敵の飛びかかり（自分が標的でなくても見える）。着弾の瞬間に相手へ届くように少し先に出す
      for (const [id, ev] of Object.entries(s.events ?? {})) {
        if (ev.type !== "telegraph" || lungedRef.current.has(id)) continue;
        const t = ev as TelegraphEvent;
        const at = teleLocalRef.current[id];
        if (at === undefined || now < at - LUNGE_REACH_MS) continue;
        lungedRef.current.add(id);
        if (!(s.enemies ?? {})[String(t.enemyIdx)]?.alive) continue;
        const targets = (t.targets ?? []).length > 0 ? t.targets! : allPlayers(s).filter(([, p]) => p.alive).map(([pid]) => pid);
        const pts = targets.map((pid) => centerOf(playerCardEl(pid))).filter((p) => p !== null);
        if (pts.length === 0) continue;
        const mid = { x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts[0].y };
        lunge(enemySpriteEl(String(t.enemyIdx)), mid);
        sfx.enemyAttack();
        // なかまの被弾（ガードしたかは相手にしか分からないので、白い衝撃だけ出す）
        setTimeout(() => {
          for (const pid of targets) {
            if (pid === room.myId) continue;
            fx.sparks(centerOf(playerCardEl(pid)), "#fecaca", 10, 0.32);
            rattle(playerCardEl(pid));
          }
        }, LUNGE_REACH_MS);
      }
      if (changed) {
        syncCues();
        forceUpdate();
      }
    }, 40);
    return () => clearInterval(iv);
  }, [room, takeHit, syncCues, forceUpdate]);

  // ---------- 気絶した仲間 → 蘇生カード ----------
  const downedMates = allPlayers(state).filter(
    ([pid, p]) => !p.alive && pid !== room.myId
  );
  for (const [pid] of downedMates) {
    if (!reviveWordsRef.current.has(pid)) {
      const w = pickRevive();
      reviveWordsRef.current.set(pid, new TypingWord(w.d, w.k, kanjiFor(w.d)));
    }
  }
  for (const pid of [...reviveWordsRef.current.keys()]) {
    if (!downedMates.some(([id]) => id === pid)) reviveWordsRef.current.delete(pid);
  }

  // ---------- ユニゾンワード ----------
  const unison = state.unison;
  if (unison?.active && !isSpectator) {
    if (!unisonWordRef.current || unisonWordRef.current.deadline !== unison.deadline) {
      unisonWordRef.current = {
        deadline: unison.deadline,
        // 漢字表記は RTDB に載せず、各自の端末で引く（表記の設定は端末ごと）
        word: new TypingWord(unison.wordD, unison.wordK, kanjiFor(unison.wordD)),
      };
      sfx.unison();
    }
  } else if (!unison?.active) {
    unisonWordRef.current = null;
  }

  // ---------- 表示するカード一覧 ----------
  const cards: Card[] = [];
  const unisonTyping =
    unison?.active && !unison.done?.[room.myId] && unisonWordRef.current && me?.alive;
  if (!unisonTyping) {
    for (const [pid] of downedMates) {
      const w = reviveWordsRef.current.get(pid);
      if (w) cards.push({ kind: "revive", id: `revive_${pid}`, pid, word: w });
    }
    cards.push(...genreCardsRef.current);
  }
  const activeCard =
    cards.find((c) => c.id === activeCardId) ?? cards[0] ?? null;
  activeCardRef.current = activeCard;
  cardsRef.current = cards;
  useEffect(() => {
    if (activeCard && activeCard.id !== activeCardId) setActiveCardId(activeCard.id);
  }, [activeCard, activeCardId]);

  /** ジャンルワード完了の効果（ダメージ／回復／ゲージ／バフ）。カード差し替え後に呼ばれる */
  const applyGenreWord = useCallback(
    async (card: GenreCard, myself: PlayerState, s: RoomState) => {
      const kanaLen = card.word.kana.length;
      const crit = card.word.missCount === 0;
      // 手応え（斬撃・音・のけぞり）は通信を待たずに出す。待つと打ち終わりから一拍おくれて気持ちよくない
      if (mode === "attack") {
        const enemy = (s.enemies ?? {})[targetKey];
        if (enemy?.alive) {
          strikeFeel(enemySpriteEl(targetKey), card.genre === enemy.weakness, crit);
        }
      }
      const chainCount = await room.registerChain();
      statsDelta.current.words++;

      if (mode === "attack") {
        const enemy = (s.enemies ?? {})[targetKey];
        if (enemy?.alive) {
          const kind = ENEMY_KINDS[enemy.kind];
          const weakness = card.genre === enemy.weakness;
          const wMult = weakness
            ? kind?.boss
              ? TUNING.bossWeaknessMult
              : TUNING.weaknessMult
            : 1;
          const mult = Room.damageMult(myself, s, chainCount, wMult, crit, furyRef.current);
          const dmg = Math.round(kanaLen * TUNING.wordBonusPerKana * mult + pendingDmg.current);
          pendingDmg.current = 0;
          statsDelta.current.damage += dmg;
          const killed = await room.damageEnemy(Number(targetKey), dmg);
          if (killed) statsDelta.current.kills++;
          enemyHitAt.current[targetKey] = Date.now();
          addFloat(
            `${weakness ? `弱点×${wMult}!` : ""}${crit ? "会心!" : ""} ${dmg}`,
            crit || weakness ? "float-crit" : "float-dmg",
            "enemy"
          );
          if (killed && kind?.boss) {
            fireAndForget(
              "ボス撃破メッセージ",
              room.pushEvent({ type: "info", text: `🎉 ${kind.win}`, at: Date.now() } as never)
            );
          }
          // ばーさーかー: ノーミスで打ち切るたびにいかりが1段上がる（次のワードから効く）
          if (crit && roleDef(myself.role).fury && furyRef.current < BERSERK.maxStacks) {
            const next = furyRef.current + 1;
            setFury(next);
            addFloat(
              `🔥いかり ×${furyMult(next)}${next >= BERSERK.maxStacks ? " MAX!" : ""}`,
              "float-fury",
              "self"
            );
          }
        }
      } else {
        // 回復: いちばんHPが減っている仲間（自分含む）へ
        const targets = allPlayers(s).filter(([, p]) => p.alive);
        targets.sort((a, b) => a[1].hp / a[1].maxHp - b[1].hp / b[1].maxHp);
        const target = targets[0];
        if (target) {
          const amount = Math.round(
            kanaLen * TUNING.healPerKana * Room.healMult(myself) * (crit ? 1.2 : 1) +
              pendingHeal.current
          );
          pendingHeal.current = 0;
          statsDelta.current.heal += amount;
          await room.healPlayer(target[0], amount);
          addFloat(`+${amount} ${target[1].name}`, "float-heal", "self");
          fx.sparks(centerOf(playerCardEl(target[0])), "#8be08b", 14, 0.28);
          sfx.heal();
        }
      }

      // ゲージ・バフ
      const gaugeGain =
        TUNING.gaugePerWord * (myself.equip === "boots" ? 1.3 : 1);
      fireAndForget("ユニゾンゲージ加算", room.addGauge(gaugeGain));
      if (roleDef(myself.role).buffOnWord) fireAndForget("応援バフ", room.applyBuff());
      forceUpdate();
    },
    [room, mode, targetKey, addFloat, setFury]
  );

  // ---------- ワード完了処理 ----------
  // カードの差し替えは通信を待たずに同期で行う。
  // （通信待ちの間に敵が倒れる／シャッフルが来る／書き込みが失敗すると、
  //   打ち終わったカードが差し替わらずに残り続けていた）
  const completeWord = useCallback(
    (card: Card) => {
      const s = stateRef.current;
      const myself = s.players?.[room.myId];
      if (!myself) return;

      if (card.kind === "revive") {
        // 仲間が alive になるまでは完了済みカードを見せておき、state 更新で自然に消える。
        // 失敗したら打ち直せるよう新しいワードに差し替える
        sfx.revive();
        revivedByMeAt.current = Date.now();
        addFloat("⛑️ふっかつ！", "float-heal", "self");
        forceUpdate();
        room
          .revive(card.pid)
          .then(() => {
            statsDelta.current.revived++;
          })
          .catch((e) => {
            console.warn("[TYPE HEROES] 蘇生の書き込みに失敗", e);
            const w = pickRevive();
            reviveWordsRef.current.set(card.pid, new TypingWord(w.d, w.k, kanjiFor(w.d)));
            forceUpdate();
          });
        return;
      }

      // genre カード: 先に次のワードへ差し替えてから、ダメージ等を非同期で反映
      genreCardsRef.current = genreCardsRef.current.map((c) =>
        c.id === card.id
          ? makeGenreCard(genreCardsRef.current.filter((x) => x.id !== c.id).map((x) => x.genre))
          : c
      );
      forceUpdate();
      fireAndForget("ワード完了の反映", applyGenreWord(card, myself, s));
    },
    [room, addFloat, makeGenreCard, forceUpdate, applyGenreWord]
  );

  // ---------- 1打鍵の処理（物理キーボードとタッチキーボード共通） ----------
  const handleChar = useCallback(
    (key: string) => {
      const s = stateRef.current;
      const myself = s.players?.[room.myId];
      if (!myself?.alive) return;

      // ユニゾン最優先
      const word = unisonTyping
        ? unisonWordRef.current!.word
        : activeCard?.word;
      if (!word || word.finished) return;

      const ok = word.input(key);
      if (ok) {
        comboRef.current++;
        sfx.type(comboRef.current);
        setCombo(comboRef.current);
        if (comboRef.current % COMBO_MILESTONE === 0) {
          sfx.comboUp(comboRef.current / COMBO_MILESTONE - 1);
          addFloat(`🔥${comboRef.current}コンボ!`, "float-fury", "self");
          fx.sparks(centerOf(wordCardEl()), COMBO_COLORS[comboTier(comboRef.current)], 18, 0.4);
        }
        statsDelta.current.typed++;
        statsDelta.current.maxCombo = Math.max(
          statsDelta.current.maxCombo,
          comboRef.current
        );
        localSessionStats.current.typed++;
        if (!unisonTyping && activeCard?.kind === "genre") {
          if (mode === "attack") {
            const m = Room.damageMult(myself, s, 1, 1, false, furyRef.current);
            pendingDmg.current += TUNING.keyDamage * m;
            enemyHitAt.current[targetKey] = Date.now();
            fx.bolt(centerOf(wordCardEl()), centerOf(enemySpriteEl(targetKey)), COMBO_COLORS[comboTier(comboRef.current)]);
          } else {
            pendingHeal.current += TUNING.keyHeal * Room.healMult(myself);
            // 回復が飛ぶ先 = いちばんHPが減っている仲間（定期フラッシュと同じ選び方）
            const weakest = allPlayers(s)
              .filter(([, p]) => p.alive)
              .sort((a, b) => a[1].hp / a[1].maxHp - b[1].hp / b[1].maxHp)[0];
            if (weakest) fx.bolt(centerOf(wordCardEl()), centerOf(playerCardEl(weakest[0])), "#8be08b");
          }
        }
        if (word.finished) {
          // どのワードでも、着弾の直前に打ち切れば ぼうぎょになる
          tryParry(Date.now());
          if (unisonTyping) {
            fireAndForget("ユニゾン入力完了", room.unisonDone());
            sfx.crit();
          } else if (activeCard) {
            completeWord(activeCard);
          }
        }
      } else {
        sfx.miss();
        fx.sparks(centerOf(wordCardEl()), "#f87171", 8, 0.25);
        comboRef.current = 0;
        setCombo(0);
        statsDelta.current.miss++;
        localSessionStats.current.miss++;
        setMissFlash(true);
        setTimeout(() => setMissFlash(false), 180);
        // ばーさーかーはミスでいかりが消える
        if (roleDef(myself.role).fury && furyRef.current > 0) {
          setFury(0);
          addFloat("💨いかりが さめた…", "float-hurt", "self");
        }
        // 上位ティアはミスが自傷になる（ロール・装備は効かないフラット値）
        const selfDmg = DIFF_TUNING[s.meta.diff].missSelfDamage;
        if (selfDmg > 0) {
          fireAndForget("ミス自傷", room.damageSelf(selfDmg));
          addFloat(`💥-${selfDmg}`, "float-hurt", "self");
        }
      }
      forceUpdate();
    },
    [room, activeCard, mode, targetKey, unisonTyping, completeWord, tryParry, forceUpdate, addFloat, setFury]
  );

  // ---------- キー入力（物理キーボード） ----------
  useEffect(() => {
    if (isSpectator) return;
    const onKey = (e: KeyboardEvent) => {
      const myself = stateRef.current.players?.[room.myId];
      if (!myself?.alive) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === "Tab") {
        e.preventDefault();
        if (cards.length > 1 && activeCard) {
          setActiveCardId(nextReelId(cards, activeCard.id, e.shiftKey ? -1 : 1));
        }
        return;
      }
      if (e.key === " ") {
        e.preventDefault();
        if (!roleDef(myself.role).noHeal) setMode((m) => (m === "attack" ? "heal" : "attack"));
        return;
      }
      // 数字キーでターゲット変更（敵カードの番号バッジと対応。ワードに数字は出ない）
      if (/^[1-9]$/.test(e.key)) {
        e.preventDefault();
        const key = String(Number(e.key) - 1);
        if (stateRef.current.enemies?.[key]?.alive) setTargetKey(key);
        return;
      }
      if (!/^[a-z0-9\-,.!?/]$/i.test(e.key)) return;
      e.preventDefault();
      handleChar(e.key);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isSpectator, room, activeCard, cards, handleChar]);

  // ---------- 定期フラッシュ（打鍵ダメージ・回復・スタッツ）----------
  useEffect(() => {
    if (isSpectator) return;
    const iv = setInterval(() => {
      const s = stateRef.current;
      if (pendingDmg.current >= 1) {
        const dmg = Math.round(pendingDmg.current);
        pendingDmg.current = 0;
        statsDelta.current.damage += dmg;
        const enemy = (s.enemies ?? {})[targetKey];
        if (enemy?.alive)
          fireAndForget(
            "打鍵ダメージ",
            room.damageEnemy(Number(targetKey), dmg).then((killed) => {
              if (killed) statsDelta.current.kills++;
            })
          );
      }
      if (pendingHeal.current >= 1) {
        const amount = Math.round(pendingHeal.current);
        pendingHeal.current = 0;
        statsDelta.current.heal += amount;
        const targets = allPlayers(s).filter(([, p]) => p.alive);
        targets.sort((a, b) => a[1].hp / a[1].maxHp - b[1].hp / b[1].maxHp);
        if (targets[0]) fireAndForget("打鍵回復", room.healPlayer(targets[0][0], amount));
      }
    }, 700);
    const statsIv = setInterval(() => {
      const d = statsDelta.current;
      if (d.damage || d.heal || d.typed || d.miss || d.words || d.defended || d.revived || d.kills || d.maxCombo) {
        fireAndForget("スタッツ送信", room.flushStats({ ...d }));
        statsDelta.current = {
          damage: 0, heal: 0, typed: 0, miss: 0, words: 0,
          defended: 0, revived: 0, kills: 0, maxCombo: 0,
        };
      }
    }, 2000);
    return () => {
      clearInterval(iv);
      clearInterval(statsIv);
    };
  }, [isSpectator, room, targetKey]);

  // ---------- ホストループ ----------
  useEffect(() => {
    if (!isHost) return;
    const iv = setInterval(() => {
      fireAndForget("ホスト進行", brain.tick(stateRef.current));
    }, 500);
    return () => clearInterval(iv);
  }, [isHost, brain]);

  // ---------- 表示用の定期再描画（カウントダウン等）----------
  useEffect(() => {
    const iv = setInterval(forceUpdate, 300);
    return () => clearInterval(iv);
  }, [forceUpdate]);

  // ---------- レンダリング ----------
  const now = Date.now();
  const enemies = Object.entries(state.enemies ?? {}).sort(
    (a, b) => Number(a[0]) - Number(b[0])
  );
  const players = allPlayers(state).sort((a, b) => a[1].joinedAt - b[1].joinedAt);
  const boss = enemies.find(([, e]) => ENEMY_KINDS[e.kind]?.boss && e.alive);
  const buffActive = state.buff && state.buff.until > now;
  const chain = state.chain;
  const chainActive = chain && now - chain.at <= TUNING.chainWindow && chain.count >= 2;
  const gauge = state.meta.gauge ?? 0;
  const katakanaMode = now < kataUntil.current;
  const inkMode = now < inkUntil.current;
  const tuning = DIFF_TUNING[state.meta.diff];
  const survival = isSurvival(state);

  // 敵の攻撃予告（画面表示用）。倒れた敵の予告は出さない
  const telegraphs = Object.entries(state.events ?? {}).filter(([id, ev]) => {
    if (ev.type !== "telegraph") return false;
    const t = ev as TelegraphEvent;
    const localAt = teleLocalRef.current[id] ?? t.resolveAt;
    return localAt > now && !!(state.enemies ?? {})[String(t.enemyIdx)]?.alive;
  }) as [string, TelegraphEvent][];

  // ---------- 撃破の演出（だれが倒しても全員の画面で砕け散る）----------
  useEffect(() => {
    const prev = enemyAliveRef.current;
    const next: Record<string, boolean> = {};
    for (const [key, e] of Object.entries(state.enemies ?? {})) {
      next[key] = e.alive;
      if (prev[key] && !e.alive) {
        const isBoss = !!ENEMY_KINDS[e.kind]?.boss;
        fx.explode(centerOf(enemySpriteEl(key)), isBoss);
        punch(document.querySelector(".battle-screen"), "screen");
        if (isBoss) {
          sfx.bossDown();
          flashScreen("white", 900);
          doShake();
        } else {
          sfx.kill();
        }
      }
    }
    enemyAliveRef.current = next;
  }, [state.enemies, doShake]);

  // ---------- なかまの気絶・そせい（だれが起こしても全員の画面で光の柱が立つ）----------
  useEffect(() => {
    const prev = playerAliveRef.current;
    const next: Record<string, boolean> = {};
    for (const [pid, p] of allPlayers(state)) {
      next[pid] = p.alive;
      if (prev[pid] === undefined || prev[pid] === p.alive) continue;
      const card = playerCardEl(pid);
      if (p.alive) {
        fx.pillar(centerOf(card));
        if (Date.now() - revivedByMeAt.current > 1500) sfx.revive(); // 自分が起こしたときは打ち終わりで鳴らし済み
      } else {
        sfx.down();
        rattle(card);
        fx.sparks(centerOf(card), "#9aa0b5", 20, 0.35);
      }
    }
    playerAliveRef.current = next;
  }, [state.players]);

  // ---------- ユニゾン: 1人打ち終わるたびに音が積み上がり、成功で全員の一斉攻撃 ----------
  useEffect(() => {
    const done = state.unison?.active ? state.unison.done ?? {} : {};
    const count = Object.keys(done).length;
    for (const pid of Object.keys(done)) {
      if (unisonDoneRef.current[pid]) continue;
      sfx.unisonTick(count);
      const at = centerOf(playerCardEl(pid));
      fx.ring(at, "#ffd866", 70);
      fx.sparks(at, "#ffd866", 12, 0.3);
    }
    unisonDoneRef.current = { ...done };
  }, [state.unison]);
  const unisonResult = state.unison?.result ?? "";
  useEffect(() => {
    if (unisonResult === "fail") sfx.unisonFail();
    if (unisonResult !== "success") return;
    const s = stateRef.current;
    doShake();
    // 一斉攻撃で倒れた敵はもう alive ではないので、そのときは直前まで居た全員に撃ち込む
    const alive = aliveEnemies(s).map(([key]) => key);
    const keys = alive.length > 0 ? alive : Object.keys(s.enemies ?? {});
    unisonFeel(
      allPlayers(s).filter(([, p]) => p.alive).map(([pid]) => playerCardEl(pid)),
      keys.map((key) => enemySpriteEl(key))
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unisonResult]);

  // ---------- チェイン: つながるたびに音が上がる ----------
  const chainCount = chainActive ? chain!.count : 0;
  useEffect(() => {
    if (chainCount >= 2 && chainCount > chainSeenRef.current) sfx.chain(chainCount);
    chainSeenRef.current = chainCount;
  }, [chainCount]);

  // ---------- ボス登場のカットイン + BGM 切り替え ----------
  const bossKind = boss ? boss[1].kind : "";
  useEffect(() => {
    if (!bossKind) return;
    setBossIntro(bossKind);
    sfx.bossIntro();
    const tm = setTimeout(() => setBossIntro(null), 1900);
    return () => clearTimeout(tm);
  }, [bossKind]);
  useEffect(() => {
    bgm.play(bossKind ? "boss" : "battle");
  }, [bossKind]);
  useEffect(() => () => bgm.stop(), []);

  // 照準線（敵 → 狙われている仲間）。位置は描くたびに DOM から拾うのでレイアウトが動いても追従する
  const aimKey = telegraphs.map(([id]) => id).join(",");
  useEffect(() => {
    fx.setAims(
      telegraphs.map(([id, t]) => {
        const resolveAt = teleLocalRef.current[id] ?? t.resolveAt;
        return {
          from: () => centerOf(enemySpriteEl(String(t.enemyIdx))),
          to: () => {
            const s = stateRef.current;
            const pids = (t.targets ?? []).length > 0 ? t.targets! : allPlayers(s).filter(([, p]) => p.alive).map(([pid]) => pid);
            return pids.map((pid) => centerOf(playerCardEl(pid)));
          },
          at: resolveAt - Math.max(1, t.resolveAt - t.at),
          resolveAt,
        };
      })
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aimKey]);
  useEffect(() => () => fx.setAims([]), []);

  const infoEvents = Object.entries(state.events ?? {})
    .filter(([, ev]) => ev.type === "info" && now - ev.at < 4000)
    .map(([, ev]) => ev as { text: string; at: number })
    .sort((a, b) => b.at - a.at)
    .slice(0, 2);

  const wpmElapsed = Math.max(0.2, (now - localSessionStats.current.startAt) / 60000);
  const kpm = Math.round(localSessionStats.current.typed / wpmElapsed);
  const totalKeys = localSessionStats.current.typed + localSessionStats.current.miss;
  const acc = totalKeys > 0 ? Math.round((localSessionStats.current.typed / totalKeys) * 100) : 100;

  // タッチキーボードが打鍵を渡す先（＝いま入力を受けているワード）
  const touchWord = !me?.alive
    ? null
    : unisonTyping
      ? unisonWordRef.current?.word ?? null
      : unison?.active && unison.done?.[room.myId]
        ? null
        : activeCard?.word ?? null;

  const dispWord = (w: TypingWord, kata: boolean) => {
    const [typed, rest] = w.romajiParts();
    return (
      <>
        <WordText word={w} kata={kata} />
        <div className="card-romaji">
          <span className="typed">{typed}</span>
          <span className="rest">{rest}</span>
        </div>
      </>
    );
  };

  // ---------- リールに乗せるワード（下のパネル・敵のそば 共通） ----------
  const reelItems = cards.map((c): ReelItem => {
    const targetEnemy = (state.enemies ?? {})[targetKey];
    if (c.kind === "revive") {
      return {
        id: c.id,
        kind: "revive",
        chip: "⛑️",
        word: c.word,
        label: `⛑️そせい: ${state.players?.[c.pid]?.name ?? ""}`,
      };
    }
    const genre = GENRES.find((g) => g.id === c.genre);
    const weakHit =
      mode === "attack" && !!targetEnemy?.alive && targetEnemy.weakness === c.genre;
    const weakMult = weakHit
      ? ENEMY_KINDS[targetEnemy!.kind]?.boss
        ? TUNING.bossWeaknessMult
        : TUNING.weaknessMult
      : 1;
    return {
      id: c.id,
      kind: "genre",
      chip: genre?.icon ?? "❔",
      word: c.word,
      weak: weakHit,
      kata: katakanaMode,
      label: `${genre?.icon}${genre?.label}${weakHit ? ` ⚡弱点×${weakMult}` : ""}`,
    };
  });

  // ---------- 「敵のそば」表示 ----------
  // 打ったものが飛んでいく相手をふきだしの矢印で指す（WordLane のコメント参照）
  const laneMode = wordPos === "enemy";
  const weakestMate = allPlayers(state)
    .filter(([, p]) => p.alive)
    .sort((a, b) => a[1].hp / a[1].maxHp - b[1].hp / b[1].maxHp)[0];
  const activeItem = reelItems.find((it) => it.id === activeCard?.id) ?? null;
  let laneAnchor: LaneAnchor | null = null;
  let laneTone = "attack";
  if (activeCard?.kind === "revive") {
    laneAnchor = { selector: `.player-card[data-pid="${activeCard.pid}"]`, side: "down" };
    laneTone = "revive";
  } else if (mode === "heal") {
    if (weakestMate) laneAnchor = { selector: `.player-card[data-pid="${weakestMate[0]}"]`, side: "down" };
    laneTone = "heal";
  } else {
    laneAnchor = { selector: `.enemy-card[data-ekey="${targetKey}"]`, side: "up" };
    laneTone = activeItem?.weak ? "weak" : "attack";
  }
  // こうげき／かいふく は ふきだしの中央（ラベルの頭）にも出す。目線を敵から外さずに今のモードが分かる
  const modeBadge =
    activeCard?.kind === "genre" ? (
      <span className={`card-mode-badge ${mode}`}>
        <PixelIcon name={mode === "attack" ? "swords" : "heart"} />
        {mode === "attack" ? "こうげき" : "かいふく"}
      </span>
    ) : null;

  return (
    <div
      className={`screen battle-screen ${shake ? "shake" : ""}`}
      style={{ background: stage.bg }}
      // 自分に向かっている攻撃の着弾時刻（自分の時計・ms）。撮影ツールや段階2の演出が、輪と同じ時刻を外から読めるように
      data-parry-at={[...incomingRef.current.values()]
        .filter((i) => i.result !== "just")
        .map((i) => `${i.resolveAt}${i.result === "guard" ? "g" : ""}`)
        .join(",")}
      data-parry-window={`${parryWindows(state.meta.diff).guard},${parryWindows(state.meta.diff).just}`}
    >
      {/* ---- トップバー ---- */}
      <div className="battle-top">
        <div className="stage-label">
          {survival ? (
            <>
              <PixelIcon name="skull" /> WAVE {state.meta.wave + 1}{" "}
              <span className="wave-label kills-label">撃破 {state.meta.kills ?? 0}</span>{" "}
              <span className="wave-label"><Px>{stage.icon}</Px> {stage.name}</span>
            </>
          ) : (
            <>
              <Px>{stage.icon}</Px> {stage.name}{" "}
              <span className="wave-label">
                WAVE {state.meta.wave + 1}/{stage.waves.length}
              </span>
            </>
          )}
        </div>
        {boss && (
          <div className="rage-wrap" title="ボスのいかりゲージ。満タンで全体攻撃！">
            <span className="rage-icon"><PixelIcon name="anger" /></span>
            <div className="bar rage-bar">
              <div
                className="bar-fill rage-fill"
                style={{ width: `${state.meta.rage ?? 0}%` }}
              />
            </div>
          </div>
        )}
        <div className="unison-wrap">
          <div className="bar gauge-bar" title="みんなでワードを完了するとたまる">
            <div className="bar-fill gauge-fill" style={{ width: `${gauge}%` }} />
          </div>
          <button
            className={`btn unison-btn ${gauge >= 100 ? "ready" : ""}`}
            disabled={gauge < 100 || !!unison?.active || isSpectator}
            onClick={() => {
              const w = pickUnison();
              fireAndForget("ユニゾン発動", room.triggerUnison(w.d, w.k));
            }}
          >
            <PixelIcon name="sparkle" />ユニゾン
          </button>
        </div>
        {!isSpectator && <DisplayToggles />}
        <SoundToggle />
        {!isSpectator && (
          <button
            className="btn ghost giveup-btn"
            title={isHost ? "パーティー全員のバトルを終わらせる" : "パーティーをぬけてタイトルへ"}
            onClick={() => {
              if (isHost) {
                if (window.confirm("あきらめる？（全員のバトルが終わり、ぜんめつ扱いになります）")) {
                  fireAndForget("あきらめる", brain.giveUp(stateRef.current));
                }
              } else if (window.confirm("パーティーをぬけてタイトルにもどる？")) {
                onLeave();
              }
            }}
          >
            <PixelIcon name="flag" /> あきらめる
          </button>
        )}
      </div>

      {/* ---- バナー ---- */}
      <div className="banner-feed">
        {chainActive && (
          <div key={chain!.count} className={`banner chain-banner chain-tier-${Math.min(3, Math.floor(chain!.count / 5))}`}>
            <PixelIcon name="chain" /> {chain!.count} CHAIN! 火力+
            {Math.round(Math.min(TUNING.chainBonusMax, (chain!.count - 1) * TUNING.chainBonusPer) * 100)}%
          </div>
        )}
        {buffActive && (
          <div className="banner buff-banner"><PixelIcon name="trumpet" /> おうえん中！ チーム火力+{Math.round((TUNING.buffMult - 1) * 100)}%</div>
        )}
        {infoEvents.map((ev, i) => (
          <div key={ev.at + i} className="banner info-banner">
            <Px>{ev.text}</Px>
          </div>
        ))}
      </div>

      {/* ---- 敵エリア ---- */}
      <div className="enemy-area">
        {enemies.map(([key, e]) => {
          const kind = ENEMY_KINDS[e.kind];
          if (!kind) return null;
          const genre = GENRES.find((g) => g.id === e.weakness);
          const tele = telegraphs.find(([, t]) => String(t.enemyIdx) === key);
          const teleAt = tele ? teleLocalRef.current[tele[0]] ?? tele[1].resolveAt : 0;
          const hitRecently = now - (enemyHitAt.current[key] ?? 0) < 200;
          return (
            <button
              key={key}
              className={[
                "enemy-card",
                kind.boss ? "boss" : "",
                e.alive ? "" : "dead",
                key === targetKey ? "targeted" : "",
                hitRecently ? "hit" : "",
                tele ? "charging" : "",
              ].join(" ")}
              data-ekey={key}
              style={
                tele
                  ? ({
                      "--charge": Math.min(1, Math.max(0, 1 - (teleAt - now) / Math.max(1, tele[1].resolveAt - tele[1].at))),
                    } as CSSProperties)
                  : undefined
              }
              onClick={() => e.alive && setTargetKey(key)}
              disabled={!e.alive}
            >
              {key === targetKey && e.alive && <div className="target-marker">▼ターゲット</div>}
              {e.alive && Number(key) < 9 && (
                <span className="enemy-num" title={`${Number(key) + 1} キーでねらう`}>
                  {Number(key) + 1}
                </span>
              )}
              <img
                className={`enemy-sprite ${e.alive ? "" : "ko"}`}
                src={enAsset(kind.sprite)}
                alt={kind.name}
                draggable={false}
                style={kind.tint ? ({ "--tint": kind.tint } as CSSProperties) : undefined}
              />
              <div className="enemy-name">
                {kind.boss && <PixelIcon name="crown" />}
                {kind.name}
              </div>
              <div className="bar enemy-hp-bar">
                <div
                  className={`bar-fill hp-fill ${e.hp / e.maxHp < 0.3 ? "low" : ""}`}
                  style={{ width: `${(e.hp / e.maxHp) * 100}%` }}
                />
              </div>
              {genre && e.alive && (
                <div className="weakness-chip">
                  弱点:<Px>{genre.icon}</Px>
                  {genre.label} ×{kind.boss ? TUNING.bossWeaknessMult : TUNING.weaknessMult}
                </div>
              )}
              {tele && (
                <div className="telegraph-warn">
                  <PixelIcon name="warning" />こうげき! {Math.max(0, Math.ceil((teleAt - now) / 1000))}
                </div>
              )}
            </button>
          );
        })}
        <div className="float-layer enemy-floats">
          {floatsRef.current
            .filter((f) => f.area === "enemy")
            .map((f) => (
              <div key={f.id} className={`float ${f.cls}`}>
                <Px>{f.text}</Px>
              </div>
            ))}
        </div>
      </div>

      {/* ---- 敵のそばのワード（表示設定 = 敵のそば のときだけ） ---- */}
      {laneMode && !isSpectator && me?.alive && (
        unisonTyping && unisonWordRef.current ? (
          <WordLane anchor={null} tone="unison">
            <div className="active-card unison-card">
              {dispWord(unisonWordRef.current.word, false)}
            </div>
          </WordLane>
        ) : !unison?.active && activeItem ? (
          <WordLane anchor={laneAnchor} tone={laneTone}>
            <ReelCard
              key={activeItem.id}
              item={activeItem}
              many={reelItems.length > 1}
              badge={modeBadge}
              className="in-lane"
              onClick={() => {
                if (reelItems.length > 1) setActiveCardId(nextReelId(reelItems, activeItem.id));
              }}
            />
          </WordLane>
        ) : null
      )}

      {/* ---- 床の装飾（EN ガジェット） ---- */}
      <div className="deco-strip">
        {stage.deco.map((d, i) => (
          <img key={i} src={enAsset(d)} alt="" draggable={false} />
        ))}
      </div>

      {/* ---- パーティー ---- */}
      <div className="party-area">
        {players.map(([pid, pl], playerIdx) => {
          const rd = roleDef(pl.role);
          const eq = equipDef(pl.equip);
          const targeted = telegraphs.some(
            ([, t]) => (t.targets ?? []).length === 0 || (t.targets ?? []).includes(pid)
          );
          return (
            <div
              key={pid}
              className={[
                "player-card",
                pid === room.myId ? "me" : "",
                pl.alive ? "" : "downed",
                targeted ? "in-danger" : "",
              ].join(" ")}
              data-pid={pid}
            >
              <div className="player-head">
                <img
                  className="avatar"
                  src={alienFor(playerIdx, pl.alive && pl.hp / pl.maxHp >= 0.6)}
                  alt=""
                  draggable={false}
                />
                <span className="player-role"><Px>{rd.icon}</Px></span>
                <span className="player-name">{pl.name}</span>
                {eq && <span className="player-equip" title={eq.desc}><Px>{eq.icon}</Px></span>}
                {rd.fury && (pid === room.myId ? fury : pl.fury ?? 0) > 0 && (
                  <span className="player-fury" title="いかり（ノーミス連続）">
                    <PixelIcon name="fire" />×{furyMult(pid === room.myId ? fury : pl.fury ?? 0)}
                  </span>
                )}
                {unison?.active && unison.done?.[pid] && <span title="ユニゾン入力完了"><PixelIcon name="check" /></span>}
              </div>
              <div className="bar player-hp-bar">
                <div
                  className={`bar-fill hp-fill ${pl.hp / pl.maxHp < 0.3 ? "low" : ""}`}
                  style={{ width: `${(pl.hp / pl.maxHp) * 100}%` }}
                />
              </div>
              <div className="player-hp-num">
                <Px>{pl.alive ? `${pl.hp}/${pl.maxHp}` : "😵 きぜつ中"}</Px>
              </div>
            </div>
          );
        })}
        <div className="float-layer self-floats">
          {floatsRef.current
            .filter((f) => f.area === "self")
            .map((f) => (
              <div key={f.id} className={`float ${f.cls}`}>
                <Px>{f.text}</Px>
              </div>
            ))}
        </div>
      </div>

      {/* ---- タイピングパネル ---- */}
      {!isSpectator && me && (
        <div className={`typing-panel heat-${comboTier(combo)} ${missFlash ? "miss-flash" : ""}`}>
          {!me.alive ? (
            <div className="downed-overlay">
              <div className="downed-msg"><PixelIcon name="dizzy" /> きぜつしてしまった…</div>
              <div className="downed-sub">なかまの「そせいワード」を待とう！</div>
            </div>
          ) : unisonTyping && unisonWordRef.current ? (
            <div className="unison-panel">
              <div className="unison-title">
                <PixelIcon name="sparkle" /> ユニゾンアタック！ 全員で打ちきれ！（のこり
                {Math.max(0, Math.ceil((unison!.deadline - now) / 1000))}秒）
              </div>
              {!laneMode && (
                <div className="active-card unison-card">
                  {dispWord(unisonWordRef.current.word, false)}
                </div>
              )}
            </div>
          ) : unison?.active && unison.done?.[room.myId] ? (
            <div className="unison-panel">
              <div className="unison-title"><PixelIcon name="check" /> 入力かんりょう！なかまを待て…</div>
            </div>
          ) : (
            <>
              <div className="mode-row">
                <button
                  className={`mode-btn attack ${mode === "attack" ? "sel" : ""}`}
                  onClick={() => setMode("attack")}
                >
                  <PixelIcon name="swords" /> こうげき
                </button>
                {myRole.noHeal ? (
                  <div
                    className={`fury-meter ${fury >= BERSERK.maxStacks ? "max" : ""}`}
                    title={`ノーミスで打ち切るごとに +${Math.round(BERSERK.perStack * 100)}%。ミスで 0 に戻る`}
                  >
                    {Array.from({ length: BERSERK.maxStacks }, (_, i) => (
                      <span key={i} className={`fury-pip ${i < fury ? "on" : ""}`}>
                        <PixelIcon name="fire" />
                      </span>
                    ))}
                    <span className="fury-mult">×{furyMult(fury)}</span>
                  </div>
                ) : (
                  <button
                    className={`mode-btn heal ${mode === "heal" ? "sel" : ""}`}
                    onClick={() => setMode("heal")}
                  >
                    <PixelIcon name="heart" /> かいふく
                  </button>
                )}
                <span className="mode-hint">
                  {myRole.noHeal ? "" : "Space: 切替 ／ "}Tab: つぎのワード ／ 1〜9: ねらう敵
                </span>
              </div>
              <WordReel
                activeId={activeCard?.id ?? ""}
                onSelect={setActiveCardId}
                items={reelItems}
                hideCard={laneMode}
              />
              <div className="stat-row">
                <span className={`combo ${combo >= 10 ? "hot" : ""} tier-${comboTier(combo)}`}>
                  <PixelIcon name="fire" />コンボ {combo}
                </span>
                <span><PixelIcon name="keyboard" /> {kpm} 打/分</span>
                <span><PixelIcon name="target" /> せいかく {acc}%</span>
                <span className="diff-note" style={{ color: tuning.color }}>
                  てき: {tuning.label}
                </span>
                {tuning.missSelfDamage > 0 && (
                  <span className="miss-note" title="ミスタイプすると自分のHPが減る">
                    <PixelIcon name="burst" />ミス -{tuning.missSelfDamage}
                  </span>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* ---- タッチキーボード（スマホ・タブレット） ---- */}
      {TOUCH && !isSpectator && touchWord && (
        <TouchKeyboard
          onKey={handleChar}
          nextKey={touchWord.romajiParts()[1][0]}
        />
      )}

      {isSpectator && (
        <div className="spectate-bar">
          <PixelIcon name="eye" /> 観戦中 — {roomCodeLabel(room.code)}
          <button className="btn ghost" onClick={onLeave}>
            観戦をやめる
          </button>
        </div>
      )}

      {bossIntro && ENEMY_KINDS[bossIntro] && (
        <div className="boss-cutin" aria-hidden="true">
          <div className="cutin-band">
            <span className="cutin-warn">WARNING</span>
            <img
              src={enAsset(ENEMY_KINDS[bossIntro].sprite)}
              alt=""
              draggable={false}
              style={ENEMY_KINDS[bossIntro].tint ? { filter: ENEMY_KINDS[bossIntro].tint } : undefined}
            />
            <span className="cutin-name">
              <PixelIcon name="crown" />
              {ENEMY_KINDS[bossIntro].name}
            </span>
            <span className="cutin-warn">WARNING</span>
          </div>
        </div>
      )}

      {/* ---- インクギミック ---- */}
      {inkMode && (
        <div className="ink-overlay">
          <div className="ink-blob b1"><PixelIcon name="heartBlack" /></div>
          <div className="ink-blob b2"><PixelIcon name="heartBlack" /></div>
          <div className="ink-blob b3"><PixelIcon name="heartBlack" /></div>
        </div>
      )}
    </div>
  );
}
