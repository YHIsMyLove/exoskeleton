/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 后端基地址；空串＝同源（生产由 nginx 反代）。构建/启动时由 vite.config.ts 注入。 */
  readonly EXO_BACKEND_BASE: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
