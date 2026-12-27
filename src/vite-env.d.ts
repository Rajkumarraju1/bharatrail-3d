/// <reference types="vite/client" />

declare const __RAIL_LIVE_CONFIGURED__: boolean | undefined;

interface ImportMetaEnv {
  readonly VITE_RAILWAY_API_BASE_URL?: string;
  readonly VITE_RAILWAY_API_HOST?: string;
  readonly VITE_RAILWAY_API_KEY?: string;
  readonly VITE_RAILWAY_API_1_BASE_URL?: string;
  readonly VITE_RAILWAY_API_1_KEY?: string;
  readonly VITE_RAILWAY_API_1_HOST?: string;
  readonly VITE_RAILWAY_API_2_BASE_URL?: string;
  readonly VITE_RAILWAY_API_2_KEY?: string;
  readonly VITE_RAILWAY_API_2_HOST?: string;
  readonly VITE_RAILWAY_API_3_BASE_URL?: string;
  readonly VITE_RAILWAY_API_3_KEY?: string;
  readonly VITE_RAILWAY_API_3_HOST?: string;
  readonly VITE_RAILWAY_API_4_BASE_URL?: string;
  readonly VITE_RAILWAY_API_4_KEY?: string;
  readonly VITE_RAILWAY_API_4_HOST?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
