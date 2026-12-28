import { Injectable, Optional } from '@nestjs/common';

import { SharedRateLimiter } from '../shared/public-surface.guard';

export const PREVIEW_HOST_RATE_LIMIT = { max: 120, windowMs: 60_000 };
export const PREVIEW_IP_RATE_LIMIT = { max: 240, windowMs: 60_000 };
export const PERMANENT_PREVIEW_HOST_RATE_LIMIT = { max: 3_000, windowMs: 60_000 };
export const PERMANENT_PREVIEW_IP_RATE_LIMIT = { max: 600, windowMs: 60_000 };
export const PREVIEW_REPORT_RATE_LIMIT = { max: 10, windowMs: 10 * 60_000 };

@Injectable()
export class PreviewRateLimiter {
  private readonly hosts: SharedRateLimiter;
  private readonly ips: SharedRateLimiter;
  private readonly permanentHosts: SharedRateLimiter;
  private readonly permanentIps: SharedRateLimiter;
  private readonly reports: SharedRateLimiter;

  constructor(
    @Optional() hostLimit = PREVIEW_HOST_RATE_LIMIT,
    @Optional() ipLimit = PREVIEW_IP_RATE_LIMIT,
    @Optional() reportLimit = PREVIEW_REPORT_RATE_LIMIT,
    @Optional() permanentHostLimit = PERMANENT_PREVIEW_HOST_RATE_LIMIT,
    @Optional() permanentIpLimit = PERMANENT_PREVIEW_IP_RATE_LIMIT,
  ) {
    this.hosts = new SharedRateLimiter(hostLimit, 'too many requests for this public preview, slow down');
    this.ips = new SharedRateLimiter(ipLimit, 'too many public preview requests from this address, slow down');
    this.permanentHosts = new SharedRateLimiter(permanentHostLimit, 'too many requests for this public App, slow down');
    this.permanentIps = new SharedRateLimiter(permanentIpLimit, 'too many public App requests from this address, slow down');
    this.reports = new SharedRateLimiter(reportLimit, 'too many preview reports from this address, slow down');
  }

  take(host: string, ip: string, permanent = false, now?: number): void {
    (permanent ? this.permanentHosts : this.hosts).take(`host:${host}`, now);
    (permanent ? this.permanentIps : this.ips).take(`ip:${ip}`, now);
  }

  report(ip: string, now?: number): void {
    this.reports.take(`ip:${ip}`, now);
  }
}
