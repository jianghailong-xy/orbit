import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import type { AdminBillingAccountView, AdminBillingEntryPage } from '@orbit/shared';
import type { BillingView } from '../accounts/billing';
import { type BalanceView, BillingService } from '../accounts/billing.service';
import { BillingEnabledGuard } from '../accounts/billing-switch';
import { adminBillingAccounts, adminBillingEntries } from '../accounts/billing-view';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Reads, ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { PrismaService } from '../prisma/prisma.service';
import { AdminRoleGuard } from './admin-role.guard';
import { AdjustBalanceDto, GrantAmountDto, SetAdminSpendCapDto, StartPlanDto } from './dto';

/**
 * An account's plan and balance, as an administrator of this server sets them while billing is on
 * (docs/account-balance-design.md §3, §6.1).
 * A team's seats are changed on the route they always were, `PATCH /admin/teams/:id/seats`. Each plan route
 * answers the account's plan as it is then.
 */
@UseGuards(JwtAuthGuard, AdminRoleGuard, BillingEnabledGuard)
@PatForbidden('ADMIN')
@Controller('admin/accounts')
export class AdminBillingController {
  constructor(
    private readonly billing: BillingService,
    private readonly prisma: PrismaService,
  ) {}

  /** Every open account's plan, currency and available balance for Admin → Billing. */
  @Get('billing')
  @ReadsNeither()
  listBilling(): Promise<AdminBillingAccountView[]> {
    return adminBillingAccounts(this.prisma);
  }

  /** An account's balance entries, newest first, for an administrator to check what they added. */
  @Get(':id/billing/entries')
  @ReadsNeither()
  entries(
    @Param('id', PublicIdPipe) id: string,
    @Query('before', PublicIdPipe) before?: string,
  ): Promise<AdminBillingEntryPage> {
    return adminBillingEntries(this.prisma, id, before);
  }

  /** Starts a plan now, renewed each month until it is ended. 409 PLAN_ALREADY_STARTED while one runs. */
  @Post(':id/plan')
  @Reads('actorId')
  start(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: StartPlanDto): Promise<BillingView> {
    return this.billing.startPlan(id, admin.actorId, dto.plan, dto.seats ?? null, dto.currency);
  }

  /** Ends the plan now. */
  @Delete(':id/plan')
  @Reads('actorId')
  end(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<BillingView> {
    return this.billing.endPlan(id, admin.actorId);
  }

  /** Sets the most extra usage may cost in each period, in the account's currency. */
  @Put(':id/spend-cap')
  @Reads('actorId')
  setSpendCap(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: SetAdminSpendCapDto): Promise<BillingView> {
    return this.billing.setSpendCap(id, admin.actorId, dto.spendCap);
  }

  /** Gives the account a free amount to pay extra usage with. 409 BALANCE_CURRENCY when its balance is in another currency. */
  @Post(':id/grants')
  @Reads('actorId')
  grant(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: GrantAmountDto): Promise<BalanceView> {
    return this.billing.grant(id, admin.actorId, dto.amount, dto.currency, dto.reason);
  }

  /** Corrects the account's balance by an amount, below zero to take it away. */
  @Post(':id/adjustments')
  @Reads('actorId')
  adjust(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: AdjustBalanceDto): Promise<BalanceView> {
    return this.billing.adjust(id, admin.actorId, dto.amount, dto.currency, dto.reason);
  }
}
