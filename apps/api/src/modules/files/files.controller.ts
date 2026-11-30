import { Controller, Get, Header, Headers, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { idSchema } from '@docs/shared/schemas/common';
import { ApiErrors } from '../../common/api-errors';
import { ClientIp, CurrentUser, Public } from '../../common/decorators';
import { fail, unwrap } from '../../common/errors';
import type { AuthUser } from '../../common/request';
import { TOKENS } from '../../common/tokens';
import { zod } from '../../common/zod.pipe';
import type { Download, FilesService } from './domain/files-service';
import { FileDto, SignedLinkDto } from './dto/delivery.dto';

const id = zod(idSchema);

/** Always an attachment (or a known-safe raster image) and never sniffed, so uploaded bytes can never run as a page. */
export const sendDownload = (res: Response, file: Download): void => {
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Disposition', `${file.inline ? 'inline' : 'attachment'}; filename="${file.filename.replace(/["\\\r\n]/g, '_')}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.status(200).send(Buffer.from(file.bytes));
};

@ApiBearerAuth()
@ApiTags('files')
@Controller()
export class FilesController {
  constructor(@Inject(TOKENS.FILES) private readonly files: FilesService) {}

  /** The body is the raw image; its type is decided from the bytes, not from the header. */
  @Post('pages/:id/files')
  @ApiConsumes('image/png', 'image/jpeg', 'image/gif', 'image/webp')
  @ApiBody({ schema: { type: 'string', format: 'binary' } })
  @ApiCreatedResponse({ type: FileDto })
  @ApiErrors(401, 403, 404)
  async upload(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string, @Headers('content-type') type: string | undefined, @Req() req: Request, @ClientIp() ip: string) {
    const body: unknown = req.body;
    if (!Buffer.isBuffer(body)) unwrap(fail('UNSUPPORTED_MEDIA_TYPE', 'Send the image as the request body with an image content type'));
    return unwrap(await this.files.upload(u, pageId, type?.split(';')[0]?.trim().toLowerCase(), body as Buffer, ip));
  }

  @Post('pages/:id/files/:fileId/link')
  @HttpCode(200)
  @ApiOkResponse({ type: SignedLinkDto })
  @ApiErrors(401, 404)
  async link(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string, @Param('fileId', id) fileId: string) {
    return unwrap(await this.files.link(u, pageId, fileId));
  }

  /** The signed link is the credential, so no bearer token is needed (images load from <img>); access is re-checked here. */
  @Public()
  @Get('files/signed/:token')
  @ApiOkResponse({ description: 'The image bytes' })
  @ApiErrors(404)
  @Header('Referrer-Policy', 'no-referrer')
  async serve(@Param('token') token: string, @Res() res: Response): Promise<void> {
    sendDownload(res, unwrap(await this.files.serve(token)));
  }
}
