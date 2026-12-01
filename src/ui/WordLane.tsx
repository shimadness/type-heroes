// ============================================================
// 「敵のそば」表示のワード置き場
//   敵の列のすぐ下に帯（レーン）を取り、いま打つワードのふきだしを置く。
//   ふきだしは「打ったものが飛んでいく相手」の真下（上）に寄り、矢印でその相手を指す:
//     こうげき → ねらっている敵 / ぼうぎょ → 攻撃してくる敵（上向き）
//     かいふく → いちばん減っている仲間 / そせい → 気絶した仲間（下向き）
//   敵の上に重ねず流れの中に置くので、敵が何体いても・ボスでも敵の絵とは重ならない。
// ============================================================
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

export interface LaneAnchor {
  /** 指す相手の要素（.enemy-card[data-ekey=..] / .player-card[data-pid=..]） */
  selector: string;
  side: "up" | "down";
}

interface Props {
  anchor: LaneAnchor | null;
  tone: string; // 矢印の色（attack / weak / heal / defense / revive / unison）
  children: ReactNode;
}

const EDGE = 18; // 矢印をふきだしの角に寄せすぎない

export function WordLane({ anchor, tone, children }: Props) {
  const laneRef = useRef<HTMLDivElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; arrow: number } | null>(null);

  // 毎描画で測る（バトル画面は 300ms ごとに描き直すので、画面幅の変化やウェーブ替わりにも追従する）
  useLayoutEffect(() => {
    const lane = laneRef.current;
    const bubble = bubbleRef.current;
    if (!lane || !bubble) return;
    const lr = lane.getBoundingClientRect();
    const bw = bubble.offsetWidth;
    const el = anchor ? document.querySelector(anchor.selector) : null;
    let next: { left: number; arrow: number };
    if (el) {
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2 - lr.left;
      const left = Math.round(Math.min(Math.max(0, cx - bw / 2), Math.max(0, lr.width - bw)));
      next = { left, arrow: Math.round(Math.min(Math.max(EDGE, cx - left), bw - EDGE)) };
    } else {
      next = { left: Math.round(Math.max(0, (lr.width - bw) / 2)), arrow: -1 };
    }
    if (!pos || pos.left !== next.left || pos.arrow !== next.arrow) setPos(next);
  });

  const side = anchor ? anchor.side : null;
  return (
    <div ref={laneRef} className={`word-lane ${side ? `arrow-${side}` : ""}`}>
      <div
        ref={bubbleRef}
        className={`lane-bubble tone-${tone}`}
        style={pos ? { marginLeft: pos.left } : { margin: "0 auto" }}
      >
        {side && pos && pos.arrow >= 0 && (
          <span className={`lane-arrow ${side}`} style={{ left: pos.arrow }} aria-hidden="true" />
        )}
        {children}
      </div>
    </div>
  );
}
