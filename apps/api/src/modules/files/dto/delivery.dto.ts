import { createZodDto } from 'nestjs-zod';
import {
  createExportSchema, exportSchema, failedJobSchema, fileSchema, instanceRowSchema, leaseEventSchema, leaseRowSchema, moveDocSchema, notificationSchema, rejectedRowSchema, searchHitSchema, signedLinkSchema,
  unreadCountSchema,
} from '@docs/shared/schemas/delivery';

export class FileDto extends createZodDto(fileSchema) {}
export class SignedLinkDto extends createZodDto(signedLinkSchema) {}
export class CreateExportDto extends createZodDto(createExportSchema) {}
export class ExportDto extends createZodDto(exportSchema) {}
export class SearchHitDto extends createZodDto(searchHitSchema) {}
export class NotificationDto extends createZodDto(notificationSchema) {}
export class UnreadCountDto extends createZodDto(unreadCountSchema) {}
export class LeaseRowDto extends createZodDto(leaseRowSchema) {}
export class LeaseEventDto extends createZodDto(leaseEventSchema) {}
export class InstanceRowDto extends createZodDto(instanceRowSchema) {}
export class RejectedRowDto extends createZodDto(rejectedRowSchema) {}
export class FailedJobDto extends createZodDto(failedJobSchema) {}
export class MoveDocDto extends createZodDto(moveDocSchema) {}
