import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { from, Observable } from 'rxjs';
import { mergeMap } from 'rxjs/operators';
import { ActivityLogsService } from './activity-logs.service';
import { ruleFor } from './activity-rules';

/** Logs every data-changing request: reads the affected rows before and after
 *  the handler and records the difference. Requests that fail log nothing. */
@Injectable()
export class ActivityLogInterceptor implements NestInterceptor {
  constructor(private readonly logs: ActivityLogsService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<any> {
    const req = ctx.switchToHttp().getRequest();
    const rule = ruleFor(req?.method, req?.route?.path);
    if (!rule) return next.handle();

    const audited = { params: req.params ?? {}, query: req.query ?? {}, body: req.body ?? {} };
    return from(this.logs.snapshot(rule, audited)).pipe(
      mergeMap((before) =>
        next.handle().pipe(
          mergeMap(async (res) => {
            if (before) await this.logs.record(rule, audited, before, res, this.logs.actorOf(req));
            return res;
          }),
        ),
      ),
    );
  }
}
