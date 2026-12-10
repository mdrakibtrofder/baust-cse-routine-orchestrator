import { IsString, IsInt, Min, IsOptional, IsUUID, IsIn } from 'class-validator';

export class CreateRoomDto {
  /** Semester this record belongs to. Defaults to the active semester. */
  @IsOptional()
  @IsUUID()
  semester_id?: string;

  @IsString()
  name: string;

  @IsIn(['Theory', 'Sessional', 'Both'])
  room_type: 'Theory' | 'Sessional' | 'Both';

  @IsInt()
  @Min(1)
  capacity: number;

  @IsOptional()
  @IsIn(['Departmental', 'Non-Departmental'])
  departmental_type?: 'Departmental' | 'Non-Departmental';

  @IsOptional()
  @IsUUID()
  department_id?: string;
}
