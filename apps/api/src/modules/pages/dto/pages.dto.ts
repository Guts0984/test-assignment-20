import { createZodDto } from 'nestjs-zod';
import {
  createPageSchema,
  movePageSchema,
  pageContentSchema,
  pageSchema,
  publicLinkSchema,
  publicPageSchema,
  setShareSchema,
  shareSchema,
  updatePageSchema,
} from '@docs/shared/schemas/page';

export class CreatePageDto extends createZodDto(createPageSchema) {}
export class UpdatePageDto extends createZodDto(updatePageSchema) {}
export class MovePageDto extends createZodDto(movePageSchema) {}
export class SetShareDto extends createZodDto(setShareSchema) {}
export class PageDto extends createZodDto(pageSchema) {}
export class ShareDto extends createZodDto(shareSchema) {}
export class PublicLinkDto extends createZodDto(publicLinkSchema) {}
export class PublicPageDto extends createZodDto(publicPageSchema) {}
export class PageContentDto extends createZodDto(pageContentSchema) {}
