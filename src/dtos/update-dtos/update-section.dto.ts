import { OmitType, PartialType } from '@nestjs/mapped-types';
import { CreateSectionDto } from '../section.dto';

export class UpdateSectionDto extends PartialType(OmitType(CreateSectionDto, ['semester_id'] as const)) {}
