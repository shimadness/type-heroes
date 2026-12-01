// ============================================================
// 見え方の設定（その端末だけ。RTDB には書かない＝協力プレイの仲間の画面には影響しない）
//   wordPos:    打つワードを どこに出すか（bottom = 画面下のパネル / enemy = 敵のそば）
//   wordScript: ワードの表記（kana = ひらがな / kanji = 漢字 / furi = 漢字＋小さいよみ）
//   打つ文字（ローマ字判定）はどの表記でも同じ。
// ============================================================

export type WordPos = "bottom" | "enemy";
export type WordScript = "kana" | "kanji" | "furi";

export interface DisplayPrefs {
  wordPos: WordPos;
  wordScript: WordScript;
}

const KEY_POS = "th_word_pos";
const KEY_SCRIPT = "th_word_script";
const SCRIPTS: readonly WordScript[] = ["kana", "kanji", "furi"];

function load(): DisplayPrefs {
  let pos: string | null = null;
  let script: string | null = null;
  try {
    pos = localStorage.getItem(KEY_POS);
    script = localStorage.getItem(KEY_SCRIPT);
  } catch {
    // プライベートモード等では読めない。既定値で動く
  }
  return {
    wordPos: pos === "enemy" ? "enemy" : "bottom",
    wordScript: SCRIPTS.includes(script as WordScript) ? (script as WordScript) : "kana",
  };
}

let prefs = load();
const listeners = new Set<() => void>();

function save(next: DisplayPrefs) {
  prefs = next;
  try {
    localStorage.setItem(KEY_POS, next.wordPos);
    localStorage.setItem(KEY_SCRIPT, next.wordScript);
  } catch {
    // 保存できなくてもこのページの間は効く
  }
  listeners.forEach((l) => l());
}

export function getDisplayPrefs(): DisplayPrefs {
  return prefs;
}

export function subscribeDisplayPrefs(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function toggleWordPos(): void {
  save({ ...prefs, wordPos: prefs.wordPos === "bottom" ? "enemy" : "bottom" });
}

/** あ → 漢 → 漢＋よみ → あ … と回す */
export function cycleWordScript(): void {
  const i = SCRIPTS.indexOf(prefs.wordScript);
  save({ ...prefs, wordScript: SCRIPTS[(i + 1) % SCRIPTS.length] });
}
