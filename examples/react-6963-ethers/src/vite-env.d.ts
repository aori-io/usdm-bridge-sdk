/// <reference types="vite/client" />

// No VITE_-prefixed env vars: the Aori API key and RPC URLs are server-only
// (read by the Vite dev/preview proxy in vite.config.ts) and never reach the
// client bundle. The browser only talks to /api/aori and /api/rpc/{chainId}.
