import { useCallback, useEffect, useState } from "react";
import type { Store } from "./net/store";
import { LocalStore, fireAndForget } from "./net/store";
import { getDisplayPrefs } from "./ui/displayPrefs";
import { Room, allPlayers, sanitizeRoomCode } from "./game/room";
import type { JoinProfile } from "./game/room";
import type { TeamDifficulty } from "./game/data";
import type { GameMode } from "./game/types";
import { rememberRoom, removeRoomIfEmpty, sweepOldRooms } from "./game/roomCleanup";
import { useRoom } from "./hooks/useRoom";
import { Title } from "./screens/Title";
import { Lobby } from "./screens/Lobby";
import { Battle } from "./screens/Battle";
import { StageClear } from "./screens/StageClear";
import { Result } from "./screens/Result";
import { Ranking } from "./screens/Ranking";
import { Tutorial } from "./screens/Tutorial";
import { Legal } from "./screens/Legal";
import { trackGameEnd, trackPlayStart, trackScreen } from "./analytics";
import { IS_LAB, roomKeyFor } from "./lab";

export interface Session {
  store: Store;
  room: Room;
  isLocal: boolean;
}

function friendlyError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/permission.?denied/i.test(msg)) {
    return "サーバー設定がまだ準備中みたい…（RTDBルールにtypingブロックを追加してね。ひとりでしゅぎょうはあそべるよ）";
  }
  return msg;
}

/**
 * マルチプレイ用のストア。ふだんは RTDB。
 * 撮影ツール（tools/xclip）は window.__thNetStore を差し込んで、本番DBに触れずに複数人プレイを録る
 */
async function netStore(): Promise<Store> {
  const injected = (window as unknown as { __thNetStore?: Store }).__thNetStore;
  if (injected) return injected;
  const { FirebaseStore } = await import("./net/store");
  return new FirebaseStore();
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [showRanking, setShowRanking] = useState(false);
  const [showTutorial, setShowTutorial] = useState(false);
  const [showLegal, setShowLegal] = useState(false);
  const [error, setError] = useState("");
  const state = useRoom(session?.room ?? null);

  const startSolo = useCallback(
    async (profile: JoinProfile, teamDiff: TeamDifficulty, mode: GameMode) => {
      const store = new LocalStore();
      if (import.meta.env.DEV) {
        // 開発時の確認用: コンソールから await __thStore.read("typing/...") で中身を見られる
        (window as unknown as { __thStore?: Store }).__thStore = store;
      }
      const room = await Room.create(store, "solo", profile, teamDiff, mode);
      trackPlayStart("solo");
      setSession({ store, room, isLocal: true });
    },
    []
  );

  const createRoom = useCallback(
    async (pw: string, profile: JoinProfile, teamDiff: TeamDifficulty, mode: GameMode) => {
      try {
        const store = await netStore();
        const typed = sanitizeRoomCode(pw);
        if (typed.length < 3) throw new Error("あいことばは3文字以上にしてね");
        const code = roomKeyFor(typed); // ラボと本番の部屋は混ざらない（src/lab.ts）
        // 「使用中」＝いまも遊んでいる人がいる部屋だけ。
        // 全滅・クリア後に全員がタイトルへ戻った部屋は同じあいことばで作り直せる
        if (await Room.hasLivePlayers(store, code)) {
          throw new Error("そのあいことばは使用中！べつのあいことばにするか「あいことばでくわわる」してね");
        }
        const room = await Room.create(store, code, profile, teamDiff, mode);
        trackPlayStart("create");
        rememberRoom(code);
        fireAndForget("古い部屋の掃除", sweepOldRooms(store, code));
        setSession({ store, room, isLocal: false });
        setError("");
      } catch (e) {
        setError(friendlyError(e));
      }
    },
    []
  );

  const joinRoom = useCallback(async (pw: string, profile: JoinProfile) => {
    try {
      const store = await netStore();
      const code = roomKeyFor(sanitizeRoomCode(pw));
      const room = await Room.join(store, code, profile);
      trackPlayStart("join");
      rememberRoom(code);
      fireAndForget("古い部屋の掃除", sweepOldRooms(store, code));
      setSession({ store, room, isLocal: false });
      setError("");
    } catch (e) {
      setError(friendlyError(e));
    }
  }, []);

  const spectateRoom = useCallback(async (pw: string) => {
    try {
      const store = await netStore();
      const code = roomKeyFor(sanitizeRoomCode(pw));
      const room = await Room.spectate(store, code);
      trackPlayStart("spectate");
      setSession({ store, room, isLocal: false });
      setError("");
    } catch (e) {
      setError(friendlyError(e));
    }
  }, []);

  const leaveRoom = useCallback(() => {
    if (session) {
      const { room, store, isLocal } = session;
      room
        .leave()
        .then(() => (isLocal || room.spectator ? undefined : removeRoomIfEmpty(store, room.code)))
        .catch((e) => console.warn("[TYPE HEROES] 空き部屋の削除に失敗", e));
    }
    setSession(null);
  }, [session]);

  // 画面名（URL が変わらないSPAなので、切り替わるたびに自前で計測する）
  const screen = showTutorial
    ? "tutorial"
    : showRanking
      ? "ranking"
      : showLegal
        ? "legal"
        : !session
          ? "title"
          : (state?.meta?.status ?? "loading");
  useEffect(() => {
    if (screen !== "loading") trackScreen(screen);
  }, [screen]);

  // 決着の計測。結果画面に入った瞬間に1回だけ（state は依存に入れない＝入った時点の値を送る）
  useEffect(() => {
    if (screen !== "clear" && screen !== "gameover") return;
    if (!session || session.room.spectator || !state?.meta) return;
    const m = state.meta;
    trackGameEnd({
      result: screen,
      game_mode: m.mode ?? "story",
      team_diff: m.diff,
      players: allPlayers(state).length,
      solo: session.isLocal,
      stage: m.stageIdx + 1,
      wave: m.wave + 1,
      kills: m.kills ?? 0,
      duration_sec: Math.max(0, Math.round(((m.clearedAt || Date.now()) - m.startedAt) / 1000)),
      word_pos: getDisplayPrefs().wordPos,
      word_script: getDisplayPrefs().wordScript,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen]);

  // ラボ版は、どの画面でも隅に小さな印を出す（本番と見分けるため）
  return (
    <>
      {IS_LAB && <div className="lab-badge" aria-label="ラボ版">LAB</div>}
      {renderScreen()}
    </>
  );

  function renderScreen() {
  if (showTutorial) {
    return <Tutorial onExit={() => setShowTutorial(false)} />;
  }

  if (showRanking) {
    return <Ranking onBack={() => setShowRanking(false)} />;
  }

  if (showLegal) {
    return <Legal onBack={() => setShowLegal(false)} />;
  }

  if (!session) {
    return (
      <Title
        error={error}
        onSolo={startSolo}
        onCreate={createRoom}
        onJoin={joinRoom}
        onSpectate={spectateRoom}
        onRanking={() => setShowRanking(true)}
        onTutorial={() => setShowTutorial(true)}
        onLegal={() => setShowLegal(true)}
      />
    );
  }

  if (!state || !state.meta) {
    return <div className="screen center">よみこみ中…</div>;
  }

  const status = state.meta.status;
  const common = { session, state, onLeave: leaveRoom };

  if (status === "lobby") return <Lobby {...common} />;
  if (status === "battle") return <Battle {...common} />;
  if (status === "stageclear") return <StageClear {...common} />;
  return <Result {...common} />;
  }
}
