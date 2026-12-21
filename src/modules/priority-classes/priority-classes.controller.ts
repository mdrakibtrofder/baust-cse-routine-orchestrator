import { Controller, Get, Post, Patch, Delete, Put, Body, Param, Query } from '@nestjs/common';
import { PriorityClassesService } from './priority-classes.service';
import { CreatePriorityClassBatchDto, CreatePriorityClassDto, SaveCourseRoomsDto } from '../../dtos/priority-class.dto';
import { UpdatePriorityClassDto } from '../../dtos/update-priority-class.dto';

@Controller('priority-classes')
export class PriorityClassesController {
  constructor(private readonly priorityClassesService: PriorityClassesService) {}

  @Get()
  findAll(@Query('semester_id') semesterId?: string) {
    return this.priorityClassesService.findAll(semesterId);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.priorityClassesService.findById(id);
  }

  @Post()
  create(@Body() dto: CreatePriorityClassDto) {
    return this.priorityClassesService.create(dto);
  }

  @Post('batch')
  createBatch(@Body() dto: CreatePriorityClassBatchDto) {
    return this.priorityClassesService.createBatch(dto);
  }

  @Put('room-mappings')
  saveCourseRooms(@Body() dto: SaveCourseRoomsDto) {
    return this.priorityClassesService.saveCourseRooms(dto);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdatePriorityClassDto) {
    return this.priorityClassesService.update(id, dto);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.priorityClassesService.delete(id);
  }
}
