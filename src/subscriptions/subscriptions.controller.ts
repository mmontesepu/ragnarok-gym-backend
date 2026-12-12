import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Req,
  UseGuards,
  ParseIntPipe,
} from '@nestjs/common';

import { SubscriptionsService } from './subscriptions.service';

import { CreateSubscriptionDto } from './dto/create-subscription.dto';
import { RenewSubscriptionDto } from './dto/renew-subscription.dto';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';

import { UserRole } from '../users/user-role.enum';

@Controller('subscriptions')
@UseGuards(JwtAuthGuard, RolesGuard)
export class SubscriptionsController {
  constructor(private readonly subscriptionsService: SubscriptionsService) {}

  // =====================================================
  // CONTRATAR MENSUALIDAD — ADMIN
  // =====================================================

  @Post()
  @Roles(UserRole.ADMIN)
  create(@Body() dto: CreateSubscriptionDto) {
    return this.subscriptionsService.create(dto);
  }

  // =====================================================
  // RENOVAR MENSUALIDAD — ADMIN
  // =====================================================

  @Post('student/:studentId/renew')
  @Roles(UserRole.ADMIN)
  renew(
    @Param('studentId', ParseIntPipe) studentId: number,
    @Body() dto: RenewSubscriptionDto,
  ) {
    return this.subscriptionsService.renew(studentId, dto);
  }

  // =====================================================
  // CONSULTAR MI MENSUALIDAD — ALUMNO
  // =====================================================

  @Get('me')
  @Roles(UserRole.STUDENT)
  getMe(@Req() req) {
    return this.subscriptionsService.getMyBalance(req.user.userId);
  }

  // =====================================================
  // CONSULTAR MI HISTORIAL — ALUMNO
  // =====================================================

  @Get('me/history')
  @Roles(UserRole.STUDENT)
  getMyHistory(@Req() req) {
    return this.subscriptionsService.getMyHistory(req.user.userId);
  }

  // =====================================================
  // CONSULTAR SALDO DE ALUMNO — ADMIN
  // =====================================================

  @Get('student/:studentId/balance')
  @Roles(UserRole.ADMIN)
  getStudentBalance(@Param('studentId', ParseIntPipe) studentId: number) {
    return this.subscriptionsService.getStudentBalance(studentId);
  }

  // =====================================================
  // HISTORIAL DE ALUMNO — ADMIN
  // =====================================================

  @Get('student/:studentId/history')
  @Roles(UserRole.ADMIN)
  getStudentHistory(@Param('studentId', ParseIntPipe) studentId: number) {
    return this.subscriptionsService.findByStudent(studentId);
  }
}
