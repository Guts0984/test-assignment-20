import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { ApiBearerAuth, ApiBody, ApiNoContentResponse, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';
import { idSchema, paginationSchema } from '@docs/shared/schemas/common';
import { adminListQuery, moveDocSchema } from '@docs/shared/schemas/delivery';
import { ApiErrors } from '../../common/api-errors';
import { AdminOnly } from '../../common/decorators';
import { unwrap } from '../../common/errors';
import { TOKENS } from '../../common/tokens';
import { zod } from '../../common/zod.pipe';
import { FailedJobDto, InstanceRowDto, LeaseEventDto, LeaseRowDto, MoveDocDto, RejectedRowDto } from '../files/dto/delivery.dto';
import type { AdminService } from './domain/admin-service';

/** Outbox ids are int4: anything else is a validation error, not a database error. */
const jobIdSchema = z.coerce.number().int().min(1).max(2_147_483_647);

type Paging = { limit: number; offset: number };
type Filtered = Paging & { docId?: string | undefined };

/** Operator views. Every route needs a service-admin account. */
@AdminOnly()
@ApiBearerAuth()
@ApiTags('admin')
@Controller('admin')
export class AdminController {
  constructor(@Inject(TOKENS.ADMIN) private readonly admin: AdminService) {}

  @Get('leases')
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'offset', required: false })
  @ApiOkResponse({ type: LeaseRowDto, isArray: true })
  @ApiErrors(401, 403)
  async leases(@Query(zod(paginationSchema)) q: Paging) {
    return unwrap(await this.admin.leases(q));
  }

  @Get('lease-events')
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'offset', required: false })
  @ApiQuery({ name: 'docId', required: false })
  @ApiOkResponse({ type: LeaseEventDto, isArray: true })
  @ApiErrors(401, 403)
  async leaseEvents(@Query(zod(adminListQuery)) q: Filtered) {
    return unwrap(await this.admin.leaseEvents(q));
  }

  @Get('instances')
  @ApiOkResponse({ type: InstanceRowDto, isArray: true })
  @ApiErrors(401, 403)
  async instances() {
    return unwrap(await this.admin.instances());
  }

  @Get('rejected-updates')
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'offset', required: false })
  @ApiQuery({ name: 'docId', required: false })
  @ApiOkResponse({ type: RejectedRowDto, isArray: true })
  @ApiErrors(401, 403)
  async rejected(@Query(zod(adminListQuery)) q: Filtered) {
    return unwrap(await this.admin.rejected(q));
  }

  @Get('failed-jobs')
  @ApiOkResponse({ type: FailedJobDto, isArray: true })
  @ApiErrors(401, 403)
  async failedJobs() {
    return unwrap(await this.admin.failedJobs());
  }

  @Post('failed-jobs/:id/retry')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiErrors(401, 403, 404)
  async retry(@Param('id', zod(jobIdSchema)) id: number): Promise<void> {
    unwrap(await this.admin.retryJob(id));
  }

  /** Moves a document to another live api copy without losing or duplicating an update (the lease fence decides who writes). */
  @Post('docs/:id/move')
  @HttpCode(204)
  @ApiBody({ type: MoveDocDto })
  @ApiNoContentResponse()
  @ApiErrors(401, 403, 409)
  async move(@Param('id', zod(idSchema)) id: string, @Body(zod(moveDocSchema)) body: { target: string }): Promise<void> {
    unwrap(await this.admin.moveDoc(id, body.target));
  }
}
