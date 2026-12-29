// Keep one stored route per port. Only single-label Orbit hosts have a second address.
export function accountPreviewHost(host: string, signupSite: string | null): string {
  return signupSite === 'orbitd.work' && process.env.ORBIT_CN_PREVIEW_ENABLED === 'true'
    ? host.replace(/^([a-z0-9-]+)\.orbitd\.app$/, '$1.orbitd.cn')
    : host;
}

// Use only for route lookup. Nonces, grants, WebSocket origins and cookies bind to the actual host.
export function storedPreviewHost(host: string): string {
  return process.env.ORBIT_CN_PREVIEW_ENABLED === 'true'
    ? host.replace(/^([a-z0-9-]+)\.orbitd\.cn$/, '$1.orbitd.app')
    : host;
}
