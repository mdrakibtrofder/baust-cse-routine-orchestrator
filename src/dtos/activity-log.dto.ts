import { Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsInt, IsOptional, IsString, IsUUID, Max, Min } from 'class-validator';

export class ListActivityLogsDto {
  @IsUUID()
  semester_id: string;

  @IsOptional()
  @IsString()
  entity?: string;

  @IsOptional()
  @IsString()
  action?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  version?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

/** Removes a date range (`from` + `to`) OR a version range (`version_from` +
 *  `version_to`), never both. With `dry_run` it only reports how many lines match. */
export class PurgeActivityLogsDto {
  @IsUUID()
  semester_id: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  version_from?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  version_to?: number;

  @IsOptional()
  @IsBoolean()
  dry_run?: boolean;
}
