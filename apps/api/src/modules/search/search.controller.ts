import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';
import { searchQuerySchema } from '@docs/shared/schemas/delivery';
import { ApiErrors } from '../../common/api-errors';
import { ClientIp, CurrentUser } from '../../common/decorators';
import { unwrap } from '../../common/errors';
import type { AuthUser } from '../../common/request';
import { TOKENS } from '../../common/tokens';
import { zod } from '../../common/zod.pipe';
import { SearchHitDto } from '../files/dto/delivery.dto';
import type { SearchService } from './domain/search-service';

@ApiBearerAuth()
@ApiTags('search')
@Controller('search')
export class SearchController {
  constructor(@Inject(TOKENS.SEARCH) private readonly search: SearchService) {}

  /** Full-text search over pages the caller can read (titles and text). */
  @Get()
  @ApiQuery({ name: 'q', required: true })
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'offset', required: false })
  @ApiOkResponse({ type: SearchHitDto, isArray: true })
  @ApiErrors(401)
  async run(@CurrentUser() u: AuthUser, @Query(zod(searchQuerySchema)) q: { q: string; limit: number; offset: number }, @ClientIp() ip: string) {
    return unwrap(await this.search.search(u, q, ip));
  }
}
