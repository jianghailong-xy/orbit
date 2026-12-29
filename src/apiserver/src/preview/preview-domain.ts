// Keep one stored route per port. Only single-label Orbit hosts have a second address.
export function accountPreviewHost(host: string, signupSite: string | null): string {
  return signupSite === 'orbitd.work'
    ? host.replace(/^([a-z0-9-]+)\.orbitd\.app$/, '$1.orbitd.cn')
    : host;
}

// Use only for route lookup. Nonces, grants, WebSocket origins and cookies bind to the actual host.
export function storedPreviewHost(host: string): string {
  return host.replace(/^([a-z0-9-]+)\.orbitd\.cn$/, '$1.orbitd.app');
}
