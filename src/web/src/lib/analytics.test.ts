// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ROUTE_WORDS,
  endpointPattern,
  initAnalytics,
  resetAnalyticsForTest,
  routePattern,
  track,
  trackApiCall,
  trackPageView,
} from './analytics';

/** The gtag calls queued so far, as plain arrays: [command, name, params]. */
const queued = () => (window.dataLayer ?? []).map((args) => Array.from(args as ArrayLike<unknown>));
const events = () => queued().filter((call) => call[0] === 'event');

afterEach(() => {
  resetAnalyticsForTest();
  document.head.querySelectorAll('script[src*="googletagmanager"]').forEach((s) => s.remove());
});

describe('analytics is off without a measurement ID', () => {
  it('loads nothing and sends nothing', () => {
    initAnalytics('');
    track('message_send');
    trackPageView('/sessions/AbC');
    trackApiCall('POST', '/tasks', 201);
    expect(queued()).toEqual([]);
    expect(document.querySelector('script[src*="googletagmanager"]')).toBeNull();
  });
});

describe('analytics with a measurement ID', () => {
  it('loads gtag.js once, with page views left to the router', () => {
    initAnalytics('G-TEST123');
    initAnalytics('G-TEST123');
    expect(document.querySelectorAll('script[src*="googletagmanager"]')).toHaveLength(1);
    const config = queued().find((call) => call[0] === 'config');
    expect(config?.[1]).toBe('G-TEST123');
    expect(config?.[2]).toMatchObject({ send_page_view: false });
  });

  it('reports a page as its route pattern, once per route', () => {
    initAnalytics('G-TEST123');
    trackPageView('/s/secretShareToken/c/AbC123');
    trackPageView('/s/secretShareToken/c/AbC123');
    trackPageView('/settings/general');
    const views = events().filter((e) => e[1] === 'page_view');
    expect(views).toHaveLength(2);
    expect(views[0]?.[2]).toMatchObject({ page_title: '/s/:id/c/:id', page_location: `${location.origin}/s/:id/c/:id` });
    expect(JSON.stringify(queued())).not.toContain('secretShareToken');
  });

  it('names core writes, counts the rest by endpoint, and reports failures without reads', () => {
    initAnalytics('G-TEST123');
    trackApiCall('POST', '/sessions/AbC123XyZ/turns/current-work-routing', 200);
    trackApiCall('POST', '/tasks/AbC123XyZ/execute', 200);
    trackApiCall('POST', '/auth/login', 200);
    trackApiCall('PATCH', '/sessions/AbC123XyZ', 200);
    trackApiCall('GET', '/sessions', 200);
    trackApiCall('POST', '/sessions', 500);
    expect(events().map((e) => [e[1], e[2]])).toEqual([
      ['message_send', {}],
      ['task_start', {}],
      ['login', { method: 'password' }],
      ['api_write', { method: 'PATCH', endpoint: '/sessions/:id' }],
      ['api_error', { method: 'POST', endpoint: '/sessions', status: 500 }],
    ]);
  });
});

describe('scrubbing', () => {
  it('keeps route words and replaces everything else', () => {
    expect(routePattern('/')).toBe('/');
    expect(routePattern('/wiki/acme-merger/t/board-minutes')).toBe('/wiki/:id/t/:id');
    expect(routePattern('/projects/AbC/tasks/XyZ')).toBe('/projects/:id/tasks/:id');
  });

  it('takes ids and queries out of an endpoint', () => {
    expect(endpointPattern('/sessions/5f0c9a2e-1b2c-4d3e-8f90-123456789abc/pin')).toBe('/sessions/:id/pin');
    expect(endpointPattern('/projects/AbC12/criteria/Q9/checks?x=1')).toBe('/projects/:id/criteria/:id/checks');
    expect(endpointPattern('/projects/my%20project')).toBe('/projects/:id');
    expect(endpointPattern('/wiki/spaces/AbC/articles/acme-merger')).toBe('/wiki/spaces/:id/articles/:id');
    expect(endpointPattern('/help/articles/getting-started')).toBe('/help/articles/:id');
  });

  it('knows every static word App.tsx routes on', () => {
    const app = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    const words = [...app.matchAll(/path="([^"]+)"/g)]
      .flatMap((m) => (m[1] ?? '').split('/'))
      .filter((s) => s && !s.startsWith(':') && s !== '*');
    expect(words.filter((w) => !ROUTE_WORDS.has(w))).toEqual([]);
  });
});
