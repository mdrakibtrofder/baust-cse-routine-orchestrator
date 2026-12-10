import { Controller, Get, Post, Patch, Delete, Param, Body } from '@nestjs/common';
import { SemestersService } from './semesters.service';
import { CreateSemesterDto } from '../../dtos/semester/create-semester.dto';
import { CopySemesterDataDto } from '../../dtos/semester/copy-semester-data.dto';

@Controller('semesters')
export class SemestersController {
  constructor(private readonly semestersService: SemestersService) {}

  @Get()
  findAll() {
    return this.semestersService.findAll();
  }

  @Get('active')
  findActive() {
    return this.semestersService.findActive();
  }

  @Get(':id')
  findById(@Param('id') id: string) {
    return this.semestersService.findById(id);
  }

  @Post()
  create(@Body() dto: CreateSemesterDto) {
    return this.semestersService.create(dto);
  }

  /** Copy semester-scoped data (assignments, lab sections, routine slots, CT
   *  mappings) from another semester into this existing one. */
  @Post(':id/copy-from')
  copyFrom(@Param('id') id: string, @Body() dto: CopySemesterDataDto) {
    return this.semestersService.copyFrom(id, dto.source_semester_id, dto.options);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: Partial<CreateSemesterDto>) {
    return this.semestersService.update(id, dto);
  }

  @Delete(':id')
  delete(@Param('id') id: string) {
    return this.semestersService.delete(id);
  }
}
