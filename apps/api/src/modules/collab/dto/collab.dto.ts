import { createZodDto } from 'nestjs-zod';
import {
  authorRunSchema, changeSchema, commentSchema, createThreadSchema, createVersionSchema, decisionResultSchema, decisionSchema, protectSchema, protectionSchema, replySchema,
  restoreResultSchema, sectionCreatedSchema, setEditorsSchema, suggestionSchema, threadSchema, versionContentSchema, versionSchema,
} from '@docs/shared/schemas/collab';

export class ProtectDto extends createZodDto(protectSchema) {}
export class SetEditorsDto extends createZodDto(setEditorsSchema) {}
export class ProtectionDto extends createZodDto(protectionSchema) {}
export class SectionCreatedDto extends createZodDto(sectionCreatedSchema) {}
export class DecisionDto extends createZodDto(decisionSchema) {}
export class DecisionResultDto extends createZodDto(decisionResultSchema) {}
export class SuggestionDto extends createZodDto(suggestionSchema) {}
export class CreateThreadDto extends createZodDto(createThreadSchema) {}
export class ReplyDto extends createZodDto(replySchema) {}
export class CommentDto extends createZodDto(commentSchema) {}
export class ThreadDto extends createZodDto(threadSchema) {}
export class CreateVersionDto extends createZodDto(createVersionSchema) {}
export class VersionDto extends createZodDto(versionSchema) {}
export class ChangeDto extends createZodDto(changeSchema) {}
export class AuthorRunDto extends createZodDto(authorRunSchema) {}
export class RestoreResultDto extends createZodDto(restoreResultSchema) {}
export class VersionContentDto extends createZodDto(versionContentSchema) {}
