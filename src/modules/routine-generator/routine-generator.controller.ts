import { Controller, Get, Param, ParseUUIDPipe, Post, Body, Req } from '@nestjs/common';
import { CleanRoutineDto } from '../../dtos/clean-routine.dto';
import { ActivityLogsService } from '../activity-logs/activity-logs.service';
import { RoutineGeneratorService } from './routine-generator.service';

@Controller('routine-generator')
export class RoutineGeneratorController {
  constructor(
    private readonly generatorService: RoutineGeneratorService,
    private readonly activityLogs: ActivityLogsService,
  ) {}

  @Get('status')
  getStatus() {
    return this.generatorService.getProgress();
  }

  /** Full log of the semester's latest generation; `run` is null before the first. */
  @Get('last-run/:semesterId')
  async lastRun(@Param('semesterId', ParseUUIDPipe) semesterId: string) {
    return { run: await this.activityLogs.lastRun(semesterId) };
  }

  @Post('start')
  async start(
    @Req() req: any,
    @Body('semester_id') semesterId: string,
    @Body('resolve_conflicts') resolveConflicts?: boolean,
  ) {
    await this.generatorService.start(semesterId, resolveConflicts !== false, this.activityLogs.actorOf(req));
    return { success: true, message: 'Generation started' };
  }

  /** Remove every class of the active semester's routine. */
  @Post('clean')
  clean(@Req() req: any, @Body() dto: CleanRoutineDto) {
    return this.generatorService.clean(dto, this.activityLogs.actorOf(req));
  }

  @Post('pause')
  pause() {
    this.generatorService.pause();
    return { success: true, message: 'Generation paused' };
  }

  @Post('resume')
  resume() {
    this.generatorService.resume();
    return { success: true, message: 'Generation resumed' };
  }

  @Post('stop')
  stop() {
    this.generatorService.stop();
    return { success: true, message: 'Generation stopped' };
  }
}
