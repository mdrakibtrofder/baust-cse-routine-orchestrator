import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { resolveSemesterId } from '../../common/semester-scope';
import { Room } from '../../entities/room.entity';
import { CreateRoomDto } from '../../dtos/room.dto';
import { UpdateRoomDto } from '../../dtos/update-dtos/update-room.dto';

@Injectable()
export class RoomsService {
  constructor(
    @InjectRepository(Room)
    private readonly roomRepository: Repository<Room>,
    private readonly dataSource: DataSource,
  ) {}

  async findAll(semesterId?: string) {
    const semester_id = await resolveSemesterId(this.dataSource, semesterId);
    return this.roomRepository.find({ where: { semester_id }, order: { name: 'ASC' } });
  }

  private async assertNameFree(name: string, semester_id: string, ignoreId?: string) {
    const existing = await this.roomRepository.findOne({ where: { name, semester_id } });
    if (existing && existing.id !== ignoreId) {
      throw new ConflictException(`Room "${name}" already exists in this semester`);
    }
  }

  async findById(id: string) {
    const room = await this.roomRepository.findOne({ where: { id } });
    if (!room) throw new NotFoundException(`Room with ID ${id} not found`);
    return room;
  }

  async create(dto: CreateRoomDto) {
    const semester_id = await resolveSemesterId(this.dataSource, dto.semester_id);
    await this.assertNameFree(dto.name, semester_id);
    const room = this.roomRepository.create({ ...dto, semester_id });
    return this.roomRepository.save(room);
  }

  async update(id: string, dto: UpdateRoomDto) {
    const current = await this.findById(id);
    const { semester_id: _ignored, ...changes } = dto as UpdateRoomDto & { semester_id?: string };
    if (changes.name && changes.name !== current.name) await this.assertNameFree(changes.name, current.semester_id, id);
    const res = await this.roomRepository.update(id, changes);
    if (res.affected === 0) throw new NotFoundException(`Room with ID ${id} not found`);
    return this.findById(id);
  }

  async delete(id: string) {
    const room = await this.findById(id);
    await this.roomRepository.remove(room);
    return { success: true };
  }
}
