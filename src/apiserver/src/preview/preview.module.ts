import { Module } from '@nestjs/common';

import { PreviewController } from './preview.controller';
import { PreviewRateLimiter } from './preview-rate-limiter';
import { PreviewService } from './preview.service';

@Module({ controllers: [PreviewController], providers: [PreviewService, PreviewRateLimiter] })
export class PreviewModule {}
