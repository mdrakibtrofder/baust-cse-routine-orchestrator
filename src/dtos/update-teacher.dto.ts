import { OmitType, PartialType } from '@nestjs/mapped-types';
import { CreateTeacherDto } from './teacher.dto';

export class UpdateTeacherDto extends PartialType(OmitType(CreateTeacherDto, ['semester_id'] as const)) {}
