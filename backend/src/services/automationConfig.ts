// Single source of truth for automation.ts and displayPool.ts alike — kept in its own
// module (not automation.ts) purely to avoid automation.ts <-> displayPool.ts circularity.
export const MAX_CONCURRENT_BROWSERS = Number(process.env.MAX_CONCURRENT_BROWSERS ?? 5);
export const AUTOMATION_USE_XVFB = process.env.AUTOMATION_USE_XVFB === 'true';
export const DISPLAY_BASE = Number(process.env.AUTOMATION_DISPLAY_BASE ?? 100); // -> :100..:104
export const VNC_PORT_BASE = Number(process.env.AUTOMATION_VNC_PORT_BASE ?? 5901); // -> 5901..5905
export const DISPLAY_RESOLUTION = process.env.AUTOMATION_DISPLAY_RESOLUTION ?? '1440x900x24';
export const VNC_HOST = process.env.VNC_HOST ?? 'localhost'; // set to 'worker' in docker-compose

// Residential/mobile proxy for the automation browser — routes LinkedIn traffic through a
// real ISP-assigned IP instead of this VPS's datacenter IP. Datacenter IP reputation is a
// major factor in LinkedIn force-logging-out automated sessions (confirmed live: sessions
// were dying mid-campaign, before any click, on a browser already carrying the full stealth
// patch set below — i.e. not a fingerprinting gap, an IP-reputation one). No-op when unset,
// which is the default — nothing changes in behavior until PROXY_SERVER is actually
// configured with real credentials from a proxy provider.
export const PROXY_SERVER = process.env.PROXY_SERVER || '';
export const PROXY_USERNAME = process.env.PROXY_USERNAME || '';
export const PROXY_PASSWORD = process.env.PROXY_PASSWORD || '';
