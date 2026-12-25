import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import { isHumanHttpRoute, localizeErrorPayload, resolveRequestLocale } from './human-error';

/**
 * Human-edge HTTP error localization filter (docs/design/language-switching.md §3).
 *
 * Services always throw `HttpException`s with canonical English `message` (and optional structured
 * `{ errorKey, errorParams }`). This filter translates `message` ONLY on human-facing HTTP routes
 * when the caller's `X-Orbit-Locale` / `Accept-Language` resolves to a non-English UI locale.
 *
 * Explicitly excluded (always strictly English):
 *   - `/api/runner/*` (and `/runner/*`)
 *   - `@MachineProtocol()` routes
 *   - `RUNNER_LINK_INTERNAL_PORT` (`isRunnerLinkCall`)
 *   - `METRICS_INTERNAL_PORT` and `/api/metrics` / `/metrics`
 *
 * Chained ahead of `PublicIdExceptionFilter` in `main.ts` so every localized refusal still passes
 * through refusal recovery and public-id twin mapping without mutating the thrown exception object.
 */
@Catch()
export class HumanErrorLocaleFilter implements ExceptionFilter {
  constructor(private readonly next: ExceptionFilter) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    if (!(exception instanceof HttpException)) return this.next.catch(exception, host);
    const request = host.getType?.() === 'http'
      ? host.switchToHttp().getRequest<{
          headers?: Record<string, unknown>;
          originalUrl?: string;
          url?: string;
          route?: { path?: string };
          socket?: { localPort?: number };
        }>()
      : undefined;

    if (!isHumanHttpRoute(request, host)) return this.next.catch(exception, host);

    const locale = resolveRequestLocale(request);
    if (locale === 'en') return this.next.catch(exception, host);

    const body = exception.getResponse();
    const localized = localizeErrorPayload(body, locale);
    if (!localized || body === null || typeof body !== 'object') {
      return this.next.catch(exception, host);
    }

    const localizedBody = { ...(body as Record<string, unknown>), message: localized };
    this.next.catch(new HttpException(localizedBody, exception.getStatus()), host);
  }
}
