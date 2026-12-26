import 'reflect-metadata';
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { test } from 'node:test';
import { ArgumentsHost, ConflictException, ExecutionContext, HttpException } from '@nestjs/common';
import { of } from 'rxjs';
import { SETTING_ROWS, uuidToBase62 } from '@orbit/shared';
import { metricsScrapeListener } from '../metrics/metrics-listener';
import { settingsView } from '../owner-requests/settings-change';
import { humanErrorBody, isHumanHttpRoute, localizeErrorPayload, resolveRequestLocale, withErrorKey } from './human-error';
import { HumanErrorLocaleFilter } from './human-error.filter';
import { MachineProtocol } from './machine-protocol';
import { PublicIdExceptionFilter } from './public-id.filter';
import { PublicIdInterceptor } from './public-id.interceptor';
import { markRunnerLinkCall } from './runner-link-call';
import { RunnerLinkErrorFilter } from './runner-link-error.filter';

const UUID = '01a02427-6cb5-7ae0-ae3c-ffe57116c33e';
const B62 = uuidToBase62(UUID);
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff]/;

function adapter() {
  const sent: { body: unknown; status: number }[] = [];
  return {
    sent,
    ref: {
      isHeadersSent: () => false,
      setHeader: () => undefined,
      reply: (_res: unknown, body: unknown, status: number) => sent.push({ body, status }),
      end: () => undefined,
    } as never,
  };
}

function hostWith(request: Record<string | symbol, unknown>): ArgumentsHost {
  const response = { getHeader: () => undefined };
  return {
    getType: () => 'http',
    getClass: () => null,
    getArgByIndex: (i: number) => (i === 0 ? request : response),
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
  } as unknown as ArgumentsHost;
}

class HumanController {}
@MachineProtocol()
class MachineController {}

function requestFor(controller: object, overrides: Record<string, unknown> = {}): Record<string | symbol, unknown> {
  const request: Record<string | symbol, unknown> = { ...overrides };
  const context = {
    getType: () => 'http',
    getClass: () => controller,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  new PublicIdInterceptor().intercept(context, { handle: () => of(null) }).subscribe();
  return request;
}

function throughChain(exception: unknown, request: Record<string | symbol, unknown>) {
  const { sent, ref } = adapter();
  const filter = new RunnerLinkErrorFilter(
    new HumanErrorLocaleFilter(new PublicIdExceptionFilter(ref)),
    ref,
  );
  filter.catch(exception, hostWith(request));
  assert.equal(sent.length, 1);
  return sent[0];
}

test('human routes localize HttpException message via { errorKey, errorParams } without mutating the thrown exception', () => {
  const exception = new ConflictException(
    withErrorKey(
      { code: 'FEISHU_APP_TAKEN', message: 'This Feishu app is already connected to another Orbit account.', runId: UUID },
      'server.errFeishuAppTaken',
    ),
  );
  const req = requestFor(HumanController, {
    originalUrl: '/api/integrations/feishu',
    headers: { 'x-orbit-locale': 'zh-Hans' },
  });

  const { status, body } = throughChain(exception, req);
  const served = body as Record<string, unknown>;
  assert.equal(status, 409);
  assert.equal(served.message, '此飞书应用已连接到另一个 Orbit 账号。');
  assert.equal(served.code, 'FEISHU_APP_TAKEN');
  assert.equal(served.runId, B62, 'PublicIdExceptionFilter still maps IDs after localization');
  assert.equal(served.runPublicId, B62);

  // The thrown HttpException itself retains canonical English so logs/catchers never see localized prose.
  const original = exception.getResponse() as Record<string, unknown>;
  assert.equal(original.message, 'This Feishu app is already connected to another Orbit account.');
});

test('request locale resolution honors X-Orbit-Locale over Accept-Language and falls back Traditional Chinese to en', () => {
  assert.equal(resolveRequestLocale({ headers: { 'x-orbit-locale': 'zh-Hans', 'accept-language': 'en-US' } }), 'zh-Hans');
  assert.equal(resolveRequestLocale({ headers: { 'x-orbit-locale': 'en', 'accept-language': 'zh-CN,zh;q=0.9' } }), 'en');
  assert.equal(resolveRequestLocale({ headers: { 'x-orbit-locale': 'zh-TW' } }), 'en');
  assert.equal(resolveRequestLocale({ headers: { 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' } }), 'zh-Hans');
  assert.equal(resolveRequestLocale({ headers: { 'accept-language': 'zh-HK,en;q=0.8' } }), 'en');
  assert.equal(resolveRequestLocale({ headers: {} }), 'en');
});

test('/api/runner/* routes stay strictly English even with X-Orbit-Locale: zh-Hans and Accept-Language: zh-CN', () => {
  for (const url of ['/api/runner/tasks', '/api/runner/sessions/claim', '/runner/settings', '/api/runner?x=1']) {
    const exception = new HttpException(
      humanErrorBody('This Feishu app is already connected to another Orbit account.', 'server.errFeishuAppTaken'),
      409,
    );
    const req = requestFor(HumanController, {
      originalUrl: url,
      url,
      headers: { 'x-orbit-locale': 'zh-Hans', 'accept-language': 'zh-CN' },
    });
    const { body } = throughChain(exception, req);
    const served = body as Record<string, unknown>;
    assert.equal(served.message, 'This Feishu app is already connected to another Orbit account.', url);
    assert.doesNotMatch(String(served.message), HAN, url);
  }
});

test('RUNNER_LINK_INTERNAL_PORT (markRunnerLinkCall and port check) stays strictly English even with X-Orbit-Locale: zh-Hans', () => {
  const exception = new HttpException(
    humanErrorBody('This workspace is disabled.', 'server.errWorkspaceDisabled'),
    400,
  );
  const linkReq = requestFor(HumanController, {
    originalUrl: '/api/sessions',
    headers: { 'x-orbit-locale': 'zh-Hans' },
  });
  markRunnerLinkCall(linkReq);
  const { body } = throughChain(exception, linkReq);
  assert.equal((body as Record<string, unknown>).message, 'This workspace is disabled.');

  const portReq = {
    originalUrl: '/api/sessions',
    headers: { 'x-orbit-locale': 'zh-Hans' },
    socket: { localPort: 19001 },
  };
  assert.equal(isHumanHttpRoute(portReq, hostWith(portReq), { RUNNER_LINK_INTERNAL_PORT: '19001' }), false);
  assert.equal(isHumanHttpRoute(portReq, hostWith(portReq), { METRICS_INTERNAL_PORT: '19001' }), false);
});

test('@MachineProtocol() routes stay strictly English even with X-Orbit-Locale: zh-Hans', () => {
  const exception = new HttpException(
    humanErrorBody('This workspace is disabled.', 'server.errWorkspaceDisabled'),
    400,
  );
  const req = requestFor(MachineController, {
    originalUrl: '/api/some-machine-door',
    headers: { 'x-orbit-locale': 'zh-Hans' },
  });
  const { body } = throughChain(exception, req);
  assert.equal((body as Record<string, unknown>).message, 'This workspace is disabled.');
});

test('METRICS_INTERNAL_PORT listener and /api/metrics stay strictly English even with X-Orbit-Locale: zh-Hans', async () => {
  const listener = metricsScrapeListener(async () => 'orbit_up 1\n');
  const sent: { status?: number; body?: string } = {};
  const res = {
    setHeader: () => undefined,
    writeHead: (status: number) => { sent.status = status; },
    end: (chunk?: string) => { sent.body = chunk; },
  } as unknown as ServerResponse;
  listener(
    { url: '/unknown', method: 'GET', headers: { 'x-orbit-locale': 'zh-Hans', 'accept-language': 'zh-CN' } } as unknown as IncomingMessage,
    res,
  );
  assert.equal(sent.status, 404);
  const parsed = JSON.parse(sent.body!) as { code: string; message: string };
  assert.equal(parsed.code, 'METRICS_ROUTE_UNKNOWN');
  assert.equal(parsed.message, 'This listener serves GET /metrics only.');
  assert.doesNotMatch(parsed.message, HAN);

  const metricsReq = requestFor(HumanController, {
    originalUrl: '/api/metrics',
    headers: { 'x-orbit-locale': 'zh-Hans' },
  });
  const { body } = throughChain(
    new HttpException(humanErrorBody('Not found', 'server.notFound'), 404),
    metricsReq,
  );
  assert.equal((body as Record<string, unknown>).message, 'Not found');
});

test('invalid errorKey or missing errorParams safely fall back to canonical English', () => {
  assert.equal(localizeErrorPayload({ errorKey: 'server.doesNotExist' }, 'zh-Hans'), null);
  assert.equal(localizeErrorPayload({ errorKey: 'server.errHelpAskContentTooLong' }, 'zh-Hans'), null);
  assert.equal(
    localizeErrorPayload({ errorKey: 'server.errHelpAskContentTooLong', errorParams: { max: 4000 } }, 'zh-Hans'),
    '问题内容不能超过 4000 个字符。',
  );
});

test('SETTING_ROWS and settingsView() stay strictly English even when user prefers zh-Hans', () => {
  for (const [key, row] of Object.entries(SETTING_ROWS)) {
    assert.doesNotMatch(row.title, HAN, `SETTING_ROWS.${key}.title`);
    if (row.path) assert.doesNotMatch(row.path, HAN, `SETTING_ROWS.${key}.path`);
  }
  const view = settingsView({ uiLanguage: 'zh-Hans' });
  assert.ok(view.length > 0);
  for (const item of view) {
    assert.doesNotMatch(item.title, HAN, `settingsView ${item.key}.title`);
    if (item.path) assert.doesNotMatch(item.path, HAN, `settingsView ${item.key}.path`);
  }
});
