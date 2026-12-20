import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ListActivityLogsDto, PurgeActivityLogsDto } from '../../dtos/activity-log.dto';
import { ActivityLogsService } from './activity-logs.service';

@Controller('activity-logs')
export class ActivityLogsController {
  constructor(private readonly service: ActivityLogsService) {}

  @Get()
  list(@Query() dto: ListActivityLogsDto) {
    return this.service.list(dto);
  }

  @Get('facets/:semesterId')
  facets(@Param('semesterId', ParseUUIDPipe) semesterId: string) {
    return this.service.facets(semesterId);
  }

  /** Delete a date range or a version range; `dry_run` only counts. */
  @Post('purge')
  purge(@Body() dto: PurgeActivityLogsDto) {
    return this.service.purge(dto);
  }
}
