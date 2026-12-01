import { useSyncExternalStore, type MouseEvent } from "react";
import {
  cycleWordScript,
  getDisplayPrefs,
  subscribeDisplayPrefs,
  toggleWordPos,
  type DisplayPrefs,
} from "./displayPrefs";

export function useDisplayPrefs(): DisplayPrefs {
  return useSyncExternalStore(subscribeDisplayPrefs, getDisplayPrefs);
}

// フォーカスが残ると Space（こうげき⇄かいふく切替）でボタンが押されてしまうので外す
const blurAfter = (fn: () => void) => (e: MouseEvent<HTMLButtonElement>) => {
  fn();
  e.currentTarget.blur();
};

const SCRIPT_LABEL = { kana: "ひらがな", kanji: "漢字", furi: "漢字＋よみ" } as const;

/**
 * ワードの見え方の切りかえ（その端末だけ）。
 *  - 位置: 小さな画面の絵（上に敵・ワードの帯がどこにあるか）で今の状態を見せる
 *  - 表記: あ / 漢 / 漢（上に小さく よみ）
 */
export function DisplayToggles() {
  const { wordPos, wordScript } = useDisplayPrefs();
  return (
    <div className="display-toggles">
      <button
        type="button"
        className={`btn ghost disp-toggle pos-toggle ${wordPos}`}
        title={`ワードの位置: ${wordPos === "enemy" ? "敵のそば" : "下"}（おすと切りかえ）`}
        aria-label={`ワードの位置: ${wordPos === "enemy" ? "敵のそば" : "下"}`}
        onClick={blurAfter(toggleWordPos)}
      >
        <span className="pos-pict" aria-hidden="true">
          <span className="pp-enemy" />
          <span className="pp-word" />
        </span>
      </button>
      <button
        type="button"
        className={`btn ghost disp-toggle script-toggle ${wordScript}`}
        title={`ワードの表記: ${SCRIPT_LABEL[wordScript]}（おすと切りかえ）`}
        aria-label={`ワードの表記: ${SCRIPT_LABEL[wordScript]}`}
        onClick={blurAfter(cycleWordScript)}
      >
        {wordScript === "kana" ? (
          <span className="sc-main">あ</span>
        ) : (
          <span className="sc-stack">
            {wordScript === "furi" && <span className="sc-furi">かん</span>}
            <span className="sc-main">漢</span>
          </span>
        )}
      </button>
    </div>
  );
}
