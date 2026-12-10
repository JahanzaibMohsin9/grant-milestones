/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_CARDANO_NETWORK?: string;
  readonly VITE_DEMETER_API_KEY?: string;
  readonly VITE_BLOCKFROST_PROJECT_ID?: string;
  readonly VITE_BLOCKFROST_URL?: string;
}
