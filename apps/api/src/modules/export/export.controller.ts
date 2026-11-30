import { Body, Controller, Get, HttpCode, Inject, Param, Post, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { idSchema } from '@docs/shared/schemas/common';
import { createExportSchema } from '@docs/shared/schemas/delivery';
import { ApiErrors } from '../../common/api-errors';
import { ClientIp, CurrentUser, Public } from '../../common/decorators';
import { unwrap } from '../../common/errors';
import type { AuthUser } from '../../common/request';
import { TOKENS } from '../../common/tokens';
import { zod } from '../../common/zod.pipe';
import { CreateExportDto, ExportDto } from '../files/dto/delivery.dto';
import { sendDownload } from '../files/files.controller';
import type { ExportService } from './domain/export-service';

const id = zod(idSchema);

@ApiBearerAuth()
@ApiTags('export')
@Controller()
export class ExportController {
  constructor(@Inject(TOKENS.EXPORTS) private readonly exports: ExportService) {}

  /** Starts a background export (Markdown or PDF). Poll the export until it is ready, then use its signed link. */
  @Post('pages/:id/exports')
  @HttpCode(202)
  @ApiBody({ type: CreateExportDto })
  @ApiOkResponse({ type: ExportDto })
  @ApiErrors(401, 404)
  async create(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string, @Body(zod(createExportSchema)) body: { format: 'md' | 'pdf' }, @ClientIp() ip: string) {
    return unwrap(await this.exports.create(u, pageId, body.format, ip));
  }

  @Get('pages/:id/exports/:exportId')
  @ApiOkResponse({ type: ExportDto })
  @ApiErrors(401, 404)
  async get(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string, @Param('exportId', id) exportId: string) {
    return unwrap(await this.exports.get(u, pageId, exportId));
  }

  @Public()
  @Get('exports/signed/:token')
  @ApiOkResponse({ description: 'The exported file, as an attachment' })
  @ApiErrors(404)
  async serve(@Param('token') token: string, @Res() res: Response): Promise<void> {
    sendDownload(res, unwrap(await this.exports.serve(token)));
  }
}
