/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_MODE?: 'mock' | 'server';
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_PUBLIC_WEB_BUILD_ID?: string;
  /** Optional explicit product-selection provider override for local development. */
  readonly VITE_PRODUCT_SELECTION_SOURCE?: 'mock' | 'juliang_baiying' | 'doubao_search';
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
