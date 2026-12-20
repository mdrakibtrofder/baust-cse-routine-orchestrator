import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AuthModule } from '../auth/auth.module';
import { ActivityLogInterceptor } from './activity-log.interceptor';
import { ActivityLogsController } from './activity-logs.controller';
import { ActivityLogsService } from './activity-logs.service';

@Module({
  imports: [AuthModule],
  controllers: [ActivityLogsController],
  providers: [ActivityLogsService, { provide: APP_INTERCEPTOR, useClass: ActivityLogInterceptor }],
  exports: [ActivityLogsService],
})
export class ActivityLogsModule {}
