import { STATUS_CODES, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';

/**
 * The apiserver's WebSocket routes share the HTTP server's one `upgrade` event: the managed runner browser's viewer
 * (managed-runners/browser-viewer.ts) and the sandbox exec (managed-runners/sandbox-exec.ts), each present only while
 * its switch is on. Each registers the paths it serves; one listener per server hands an upgrade to the route whose
 * path it is, and answers any other path 404, as the app answers a path it does not have. Without this, two listeners
 * would both see every upgrade, and each would answer the other's paths 404.
 */

export type UpgradeHandler = (req: IncomingMessage, socket: Duplex, head: Buffer) => void;

interface UpgradeRoute {
  matches: (pathname: string) => boolean;
  handle: UpgradeHandler;
}

const routesOf = new WeakMap<Server, UpgradeRoute[]>();

/** Serves the upgrades whose path `matches` accepts with `handle`; the function returned takes the route away. */
export function routeUpgrades(server: Server, matches: (pathname: string) => boolean, handle: UpgradeHandler): () => void {
  let routes = routesOf.get(server);
  if (!routes) {
    const table: UpgradeRoute[] = [];
    routes = table;
    routesOf.set(server, table);
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      socket.on('error', () => socket.destroy());
      const pathname = new URL(req.url ?? '/', 'http://apiserver').pathname;
      const route = table.find((r) => r.matches(pathname));
      if (route) route.handle(req, socket, head);
      else answerUpgrade(socket, 404, `Cannot upgrade ${pathname}`);
    });
  }
  const route = { matches, handle };
  routes.push(route);
  return () => {
    const at = routes.indexOf(route);
    if (at >= 0) routes.splice(at, 1);
  };
}

/** Answers an upgrade request with an HTTP error and closes its socket. `body` is a message, or a JSON object to send. */
export function answerUpgrade(socket: Duplex, status: number, body: string | Record<string, unknown>): void {
  if (!socket.writable) {
    socket.destroy();
    return;
  }
  const json = JSON.stringify(typeof body === 'string' ? { statusCode: status, message: body } : { statusCode: status, ...body });
  socket.end(
    `HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ''}\r\n` +
      'Content-Type: application/json; charset=utf-8\r\n' +
      `Content-Length: ${Buffer.byteLength(json)}\r\n` +
      'X-Content-Type-Options: nosniff\r\n' +
      'Cache-Control: no-store\r\n' +
      'Connection: close\r\n\r\n' +
      json,
  );
}
