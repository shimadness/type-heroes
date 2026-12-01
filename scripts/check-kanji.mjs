// ワードDB と 漢字表記（src/typing/kanji.ts）の突き合わせ。npm test で走る。
//   - ひらがなを含むワードに漢字表記が無い → 漏れ
//   - kanji.ts にあるのに words.ts に無いキー → 消し忘れ・打ちまちがい
// Node 22.18+ の型ストリップで .ts をそのまま読む。
import { WORD_BANK, DEFENSE_WORDS, REVIVE_WORDS, UNISON_WORDS } from "../src/typing/words.ts";
import { kanjiFor, KANJI_KEYS } from "../src/typing/kanji.ts";

const HIRA = /[ぁ-ゖ]/;
const entries = [];
for (const [genre, byDiff] of Object.entries(WORD_BANK)) {
  for (const list of Object.values(byDiff)) for (const w of list) entries.push({ genre, d: w.d });
}
for (const w of [...DEFENSE_WORDS, ...REVIVE_WORDS, ...UNISON_WORDS]) entries.push({ d: w.d });

const missing = entries.filter((e) => HIRA.test(e.d) && !kanjiFor(e.d, e.genre));
const known = new Set(entries.map((e) => e.d));
const stale = KANJI_KEYS.filter((k) => !known.has(k));

if (missing.length) console.error("漢字表記が無いワード:", missing.map((e) => `${e.genre ?? "special"}:${e.d}`).join(", "));
if (stale.length) console.error("words.ts に無いキー:", stale.join(", "));
if (missing.length || stale.length) process.exit(1);
console.log(`kanji OK: ${entries.length} 語（うち漢字表記あり ${entries.filter((e) => kanjiFor(e.d, e.genre)).length}）`);
