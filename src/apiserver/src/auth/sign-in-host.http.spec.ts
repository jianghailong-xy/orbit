import assert from 'node:assert/strict';
import { request } from 'node:http';
import { test } from 'node:test';
import { Controller, Get, Module, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';

import { hashPassword } from '../common/crypto.util';
import { PrismaService } from '../prisma/prisma.service';
import { AppleAuthController } from './apple-auth.controller';
import { AppleLoginService } from './apple-login.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { GoogleAuthController } from './google-auth.controller';
import { GoogleLoginService } from './google-login.service';
import { PatService } from './pat.service';
import { SignInHostModule } from './sign-in-host';
import { SignInProvidersService } from './sign-in-providers.service';

// Exercise the shared WeChat gate without a QR exchange or a real provider.
@Controller('auth/wechat')
class WechatProbe {
  @Post('start')
  start() {}

  @Get('authorize')
  authorize() {}

  @Get('callback')
  callback() {}

  @Post('exchange')
  exchange() {}

  @Post('link')
  link() {}

  @Post('link/confirm')
  confirm() {}
}

const credentials = { email: 'member@example.test', password: 'login-spec' };
const user = { id: 'member', name: 'Member', email: credentials.email, passwordHash: hashPassword(credentials.password) };
const start = () => ({ authorizationUrl: 'https://provider.example.test/', binding: 'test' });

@Module({
  imports: [SignInHostModule, JwtModule.register({ secret: 'sign-in-host-spec' })],
  controllers: [AuthController, GoogleAuthController, AppleAuthController, WechatProbe],
  providers: [
    AuthService, SignInProvidersService,
    { provide: GoogleLoginService, useValue: { start } },
    { provide: AppleLoginService, useValue: { startWeb: start } },
    { provide: PatService, useValue: {} },
    { provide: PrismaService, useValue: {
      signInProvider: { findUnique: async () => ({ enabled: true, clientId: 'test', clientSecretEnc: 'stored', signupPolicy: 'OPEN' }) },
      user: { findUnique: async () => user },
      refreshToken: { create: async () => ({}) },
    } },
  ],
})
class HostModule {}

test('provider discovery and direct requests use the gateway Host', async (t) => {
  Object.assign(process.env, {
    PUBLIC_ORIGIN: ' https://ORBITD.io:443/ ',
    WECHAT_APP_ID: 'test', WECHAT_APP_SECRET: 'test', WECHAT_SIGNUP: 'open',
    APPLE_SIGN_IN_CLIENT_IDS: 'native', APPLE_SIGN_IN_WEB_CLIENT_ID: 'web', APPLE_SIGN_IN_SIGNUP: 'open',
  });
  const app = await NestFactory.create(HostModule, { logger: false, abortOnError: false });
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  t.after(() => app.close());
  const base = await app.getUrl();

  // node:http permits an explicit Host on a loopback connection. Spoof all other host hints.
  function call(host: string, method: string, path: string) {
    const spoof = host === 'orbitd.io' ? 'orbitd.work' : 'orbitd.io';
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = request(base + '/api/auth/' + path, {
        method, headers: {
          host, 'x-forwarded-host': spoof, 'x-orbit-request-host': spoof, forwarded: 'host=' + spoof,
          'content-type': 'application/json',
        },
      }, (res) => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => {
          if (path === 'methods' && res.headers['cache-control'] !== 'no-store') return reject(new Error('cacheable discovery'));
          resolve({ status: res.statusCode!, body });
        });
      });
      req.on('error', reject);
      req.end(path === 'login' ? JSON.stringify(credentials) : undefined);
    });
  }

  const legacy = { password: true, google: true, googleSignup: true, apple: true, appleWeb: true, appleSignup: true };
  for (const host of ['orbitd.io', 'orbitd.work', 'orbitd.work.evil.test', 'orbitd.io:8443', 'ORBITD.WORK:443']) {
    await t.test(host + ' discovery, password, Google, Apple and WeChat', async () => {
      const io = host === 'orbitd.io';
      const work = host === 'orbitd.work' || host === 'ORBITD.WORK:443';
      const methods = await call(host, 'GET', 'methods');
      assert.equal(methods.status, 200);
      assert.deepEqual(JSON.parse(methods.body), {
        password: true, google: io, googleSignup: io, apple: io, appleWeb: io, appleSignup: io,
        wechat: work, wechatSignup: work, wechatLink: io || work,
      });
      const login = await call(host, 'POST', 'login');
      assert.equal(login.status, 201);
      assert.equal(JSON.parse(login.body).user.id, user.id);
      for (const provider of ['google', 'apple']) {
        assert.equal((await call(host, 'GET', provider + '/start?client=web')).status, io ? 302 : 403);
        if (!io) {
          assert.equal((await call(host, provider === 'apple' ? 'POST' : 'GET', provider + '/callback')).status, 403);
          assert.equal((await call(host, 'POST', provider + '/exchange')).status, 403);
        }
      }
      if (!io) {
        assert.equal((await call(host, 'POST', 'apple')).status, 403);
        assert.equal((await call(host, 'POST', 'google/link')).status, 403);
      }
      assert.equal((await call(host, 'POST', 'wechat/start')).status, work ? 201 : 403);
      assert.equal((await call(host, 'GET', 'wechat/authorize')).status, work ? 200 : 403);
      assert.equal((await call(host, 'GET', 'wechat/callback')).status, work ? 200 : 403);
      assert.equal((await call(host, 'POST', 'wechat/exchange')).status, work ? 201 : 403);
      assert.equal((await call(host, 'POST', 'wechat/link')).status, io || work ? 201 : 403);
      assert.equal((await call(host, 'POST', 'wechat/link/confirm')).status, io || work ? 201 : 403);
    });
  }

  await t.test('closed signup and missing credentials', async () => {
    delete process.env.WECHAT_SIGNUP;
    const methods = JSON.parse((await call('orbitd.work', 'GET', 'methods')).body);
    assert.equal(methods.wechat, true);
    assert.equal(methods.wechatSignup, false);
    process.env.WECHAT_APP_SECRET = '  ';
    assert.equal(JSON.parse((await call('orbitd.work', 'GET', 'methods')).body).wechat, false);
    assert.equal(JSON.parse((await call('orbitd.io', 'GET', 'methods')).body).wechatLink, false);
    assert.equal((await call('orbitd.work', 'POST', 'wechat/start')).status, 403);
  });

  await t.test('self-hosted aliases keep the existing providers and response shape', async () => {
    process.env.PUBLIC_ORIGIN = 'https://orbit.example.test';
    process.env.WECHAT_APP_SECRET = 'test';
    assert.deepEqual(JSON.parse((await call('alias.example.test', 'GET', 'methods')).body), legacy);
    assert.equal((await call('alias.example.test', 'GET', 'google/start?client=web')).status, 302);
    assert.equal((await call('alias.example.test', 'GET', 'apple/start?client=web')).status, 302);
    assert.equal((await call('orbitd.work', 'POST', 'wechat/start')).status, 403);
  });
});
