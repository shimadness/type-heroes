// ============================================================
// タイプワードのリールUI
//   複数のワードを横に並べず、いま打つ1枚だけを大きく見せる。
//   Tab（or つぎボタン／カードタップ）でスロットのリールが回るように次のワードへ。
//   下の小さなチップ列が「リールに何が乗っているか」（防御・そせい・弱点）を示す。
//   本編（Battle）とチュートリアルで共用。
//   「敵のそば」表示（displayPrefs.wordPos = enemy）のときは、カードだけを Battle が
//   敵の近くに出し（ReelCard）、ここはチップ列と「つぎ」だけを出す（hideCard）。
// ============================================================
import type { CSSProperties, ReactNode } from "react";
import { hiraToKata, type TypingWord } from "../typing/romaji";
import { PixelIcon, Px } from "./PixelIcon";
import { useDisplayPrefs } from "./DisplayToggles";

export interface ReelItem {
  id: string;
  kind: "genre" | "defense" | "revive" | "unison";
  label: string; // カード上部のラベル
  chip: string; // リール一覧に出す短い記号（ジャンルアイコンなど）
  word: TypingWord;
  weak?: boolean; // 弱点一致（金色）
  want?: boolean; // チュートリアルで「これを選んでほしい」ときに光らせる
  kata?: boolean; // ボスのカタカナ化ギミック
}

interface Props {
  items: ReelItem[];
  activeId: string;
  onSelect: (id: string) => void;
  /** カードは別の場所（敵のそば）に出すので、チップ列と「つぎ」だけ */
  hideCard?: boolean;
}

/**
 * ワードの日本語部分。表記の設定（ひらがな／漢字／漢字＋よみ）に従う。
 * ボスのカタカナ化ギミック中は、漢字設定でも かなをカタカナにして出す（読みにくくするギミックなので）。
 */
export function WordText({ word, kata }: { word: TypingWord; kata?: boolean }) {
  const { wordScript } = useDisplayPrefs();
  const kanji = wordScript !== "kana" && !kata ? word.kanji : undefined;
  const useKanji = !!kanji && kanji !== word.display;
  return (
    <>
      {/* よみの行は漢字が無い語でも高さを取っておく（ワードが替わるたびにカードが伸び縮みしないように） */}
      {wordScript === "furi" && (
        <div className="card-furi">{useKanji ? word.display : "\u00a0"}</div>
      )}
      <div className={`card-jp ${useKanji ? "kanji" : ""}`}>
        {kata ? hiraToKata(word.display) : useKanji ? kanji : word.display}
      </div>
    </>
  );
}

/** いま打つワードのカード（リールの窓の中、または敵のそばのふきだしの中に出す） */
export function ReelCard({
  item,
  onClick,
  many,
  badge,
  className = "",
}: {
  item: ReelItem;
  onClick: () => void;
  many: boolean;
  badge?: ReactNode;
  className?: string;
}) {
  const [typed, rest] = item.word.romajiParts();
  return (
    <button
      // key=id でカードを作り直す → 切り替えのたびに reel-in アニメが走る（呼び出し側で key を付ける）
      className={[
        "word-card",
        "reel-card",
        item.kind,
        item.weak ? "weak-match" : "",
        className,
      ].join(" ")}
      onClick={onClick}
      title={many ? "タップ / Tab でつぎのワード" : undefined}
    >
      <div className={`card-label ${item.kind}`}>
        {badge}
        <Px>{item.label}</Px>
      </div>
      <WordText word={item.word} kata={item.kata} />
      <div className="card-romaji">
        <span className="typed">{typed}</span>
        <span className="rest">{rest}</span>
      </div>
      <div className="bar word-progress">
        <div
          className="bar-fill word-progress-fill"
          style={{ width: `${item.word.progress() * 100}%` } as CSSProperties}
        />
      </div>
    </button>
  );
}

/** リール上で次のワードの id（末尾なら先頭へ） */
export function nextReelId(items: { id: string }[], activeId: string, dir = 1): string {
  if (items.length === 0) return "";
  const i = Math.max(0, items.findIndex((it) => it.id === activeId));
  return items[(i + dir + items.length) % items.length].id;
}

export function WordReel({ items, activeId, onSelect, hideCard }: Props) {
  const idx = Math.max(0, items.findIndex((it) => it.id === activeId));
  const active = items[idx];
  if (!active) return null;
  const many = items.length > 1;
  const next = () => {
    if (many) onSelect(nextReelId(items, active.id));
  };
  const wantElsewhere = items.some((it) => it.want && it.id !== active.id);

  const nextBtn = many && (
    <button
      type="button"
      className={`reel-next ${wantElsewhere ? "want" : ""}`}
      onClick={next}
      title="Tab でつぎのワード"
    >
      <span className="reel-next-icon">⇥</span>
      <span className="reel-next-label">つぎ</span>
    </button>
  );
  const strip = many && (
    <div className="reel-strip" aria-label="リールに乗っているワード">
      {items.map((it, i) => (
        <button
          key={it.id}
          type="button"
          className={[
            "reel-chip",
            it.kind,
            i === idx ? "cur" : "",
            it.weak ? "weak" : "",
            it.want && i !== idx ? "want" : "",
          ].join(" ")}
          onClick={() => onSelect(it.id)}
          title={it.label}
        >
          <Px>{it.chip}</Px>
          {it.weak && <PixelIcon name="bolt" />}
        </button>
      ))}
    </div>
  );

  if (hideCard) {
    return (
      <div className="reel compact">
        <div className="reel-row">
          {strip}
          {nextBtn}
        </div>
      </div>
    );
  }

  return (
    <div className="reel">
      <div className="reel-row">
        <div className="reel-window">
          <ReelCard key={active.id} item={active} onClick={next} many={many} />
        </div>
        {nextBtn}
      </div>
      {strip}
    </div>
  );
}
