import { Controller, Get, Post, Put, Delete, Param, Body, Query } from '@nestjs/common';
import { AssignmentsService } from './assignments.service';
import { CreateAssignmentDto, SkipClassDto } from '../../dtos/assignment.dto';

@Controller('assignments')
export class AssignmentsController {
  constructor(private readonly assignmentsService: AssignmentsService) {}

  @Get()
  findAll(@Query('semester_id') semesterId: string) {
    return this.assignmentsService.findBySemester(semesterId);
  }

  @Get('course/:courseId/section/:sectionId')
  findOne(
    @Query('semester_id') semesterId: string,
    @Param('courseId') courseId: string,
    @Param('sectionId') sectionId: string,
  ) {
    return this.assignmentsService.getForCourseSection(courseId, sectionId, semesterId);
  }

  @Post()
  createOrUpdate(@Body() dto: CreateAssignmentDto) {
    return this.assignmentsService.createOrUpdate(dto);
  }

  @Put('skip')
  setSkipped(@Body() dto: SkipClassDto) {
    return this.assignmentsService.setSkipped(dto);
  }

  @Get('teacher/:teacherId')
  findByTeacher(
    @Param('teacherId') teacherId: string,
    @Query('semester_id') semesterId: string,
  ) {
    return this.assignmentsService.findByTeacher(teacherId, semesterId);
  }

  @Delete(':id')
  delete(@Param('id') id: string) {
    return this.assignmentsService.delete(id);
  }
}
