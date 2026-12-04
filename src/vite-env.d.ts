/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" = ラボ版（typeheroes.net/lab/）としてビルドする。src/lab.ts 参照 */
  readonly VITE_LAB?: string;
}
