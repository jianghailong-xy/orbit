import { Module } from '@nestjs/common';

import { FreeModelTrialController } from './free-model-trial.controller';

/** The OpenCode free-model trial's eligibility read (free-model-trial.ts). */
@Module({ controllers: [FreeModelTrialController] })
export class FreeModelTrialModule {}
