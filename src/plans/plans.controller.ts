import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Delete,
  UseGuards,
  ParseIntPipe,
} from '@nestjs/common';

import { PlansService } from './plans.service';
import type { CreatePlanData } from './plans.service';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../users/user-role.enum';

@Controller('plans')
@UseGuards(JwtAuthGuard, RolesGuard)
export class PlansController {
  constructor(private readonly plansService: PlansService) {}

  // =====================================================
  // CREAR PLAN
  // =====================================================

  @Post()
  @Roles(UserRole.ADMIN)
  create(@Body() body: CreatePlanData) {
    return this.plansService.create(body);
  }

  // =====================================================
  // LISTAR PLANES
  // =====================================================

  @Get()
  @Roles(UserRole.ADMIN, UserRole.TEACHER, UserRole.STUDENT)
  findAll() {
    return this.plansService.findAll();
  }

  // =====================================================
  // DETALLE PLAN
  // =====================================================

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.TEACHER, UserRole.STUDENT)
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.plansService.findOne(id);
  }

  // =====================================================
  // ELIMINAR PLAN
  // =====================================================

  @Delete(':id')
  @Roles(UserRole.ADMIN)
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.plansService.remove(id);
  }
}
