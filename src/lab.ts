// ============================================================
// ラボ（typeheroes.net/lab/）: 本番に出す前の試作を、メンバーに遊んでもらう入口
//   ビルドのときに VITE_LAB=1 を付けるとラボ版になる（.github/workflows/deploy.yml が lab ブランチをこれで作る）。
//   本番（/）とラボ（/lab/）は同じ RTDB・同じドメイン（localStorage も共有）なので、混ざらないようにここで分ける:
//     - 部屋: ラボの部屋は合言葉の頭に LAB_ROOM_MARK を付けて置く。本番はその印で始まる部屋に入れない
//     - 記録: ラボはランキングに書かない・GA に送らない・自己ベストは別のキーにする
// ============================================================

export const IS_LAB = import.meta.env.VITE_LAB === "1";

/** ラボの部屋の印（RTDB のキーの頭）。部屋のキーは database.rules.json で 3〜12 文字 */
export const LAB_ROOM_MARK = "L";

/**
 * 画面で打った合言葉（sanitizeRoomCode 済み）→ RTDB の部屋のキー。
 *   ラボ: 頭に印を付ける（12文字に収まるよう、合言葉は11文字まで）
 *   本番: 印で始まる合言葉は、印を小文字にずらす（ラボの部屋には絶対に入らない）
 */
export function roomKeyFor(code: string): string {
  if (IS_LAB) return LAB_ROOM_MARK + code.slice(0, 11);
  return code.startsWith(LAB_ROOM_MARK) ? LAB_ROOM_MARK.toLowerCase() + code.slice(LAB_ROOM_MARK.length) : code;
}

/** 部屋のキー → 画面に出す合言葉（ラボの印は見せない。打つのは印なしの合言葉なので） */
export function roomCodeLabel(key: string): string {
  return IS_LAB && key.startsWith(LAB_ROOM_MARK) ? key.slice(LAB_ROOM_MARK.length) : key;
}

/** localStorage のキー。記録（自己ベストなど）はラボで別にする。表示の設定・名前は共有のまま */
export const recordKey = (key: string): string => (IS_LAB ? `lab_${key}` : key);
