import { Injectable, BadRequestException } from '@nestjs/common';

import { InjectRepository } from '@nestjs/typeorm';

import { Repository, EntityManager } from 'typeorm';

import { StudentsService } from '../students/students.service';
import { Student } from '../students/student.entity';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';

import { FreeSchedule, FreeScheduleStatus } from './free-schedule.entity';

import {
  getTodayChile,
  validateDate,
  validateHour,
  addDays,
} from '../common/utils/date.util';

@Injectable()
export class FreeScheduleService {
  constructor(
    @InjectRepository(FreeSchedule)
    private readonly repo: Repository<FreeSchedule>,

    private readonly studentsService: StudentsService,
    private readonly subscriptionsService: SubscriptionsService,
  ) {}

  // =====================================================
  // VALIDAR ALUMNO FREE
  // =====================================================

  private validateStudent(student: Student | null) {
    if (!student || !student.active || !student.user?.active) {
      throw new BadRequestException('Alumno no encontrado o inactivo');
    }

    if (student.plan?.type !== 'FREE') {
      throw new BadRequestException(
        'Solo alumnos con plan FREE pueden utilizar esta agenda',
      );
    }

    if (this.subscriptionsService.usesSubscription(student.plan)) this.subscriptionsService.ensureWritesEnabled();
    return student;
  }

  // =====================================================
  // VALIDAR FECHA Y HORARIO
  // =====================================================

  private validateSchedule(student: Student, date: string, hour: string) {
    validateDate(date);
    validateHour(hour);

    if (date < getTodayChile()) {
      throw new BadRequestException('No puedes agendar fechas pasadas');
    }

    const day = new Date(`${date}T00:00:00Z`).getUTCDay();

    if (day === 0) {
      throw new BadRequestException('Domingo no disponible');
    }

    const plan = student.plan;

    if (this.subscriptionsService.usesSubscription(plan)) return;

    const start = day === 6 ? plan.saturdayStartHour : plan.weekdayStartHour;

    const end = day === 6 ? plan.saturdayEndHour : plan.weekdayEndHour;

    if (!start || !end) {
      throw new BadRequestException(
        'No existe horario configurado para este día',
      );
    }

    if (hour < start.slice(0, 5) || hour > end.slice(0, 5)) {
      throw new BadRequestException(
        'Horario fuera del rango permitido por el plan',
      );
    }
  }

  // =====================================================
  // BLOQUEAR ALUMNO DURANTE LA TRANSACCIÓN
  // =====================================================

  private async lockStudent(manager: EntityManager, studentId: number) {
    const student = await manager
      .getRepository(Student)
      .createQueryBuilder('student')
      .setLock('pessimistic_write')
      .where('student.id = :studentId', {
        studentId,
      })
      .getOne();

    if (!student || !student.active) {
      throw new BadRequestException('Alumno no disponible');
    }
    return this.validateStudent(
      await manager.getRepository(Student).findOne({
        where: { id: studentId },
        relations: ['user', 'plan'],
      }),
    );
  }

  // =====================================================
  // GUARDAR DÍA POR USUARIO AUTENTICADO
  // =====================================================

  async saveDayForUser(userId: number, date: string, hour: string) {
    const student = this.validateStudent(
      await this.studentsService.findByUserId(userId),
    );

    return this.saveDay(student.id, date, hour);
  }

  // =====================================================
  // GUARDAR DÍA
  // =====================================================

  async saveDay(studentId: number, date: string, hour: string) {
    return this.repo.manager.transaction(async (manager) => {
      const student = await this.lockStudent(manager, studentId);
      this.validateSchedule(student, date, hour);

      const repository = manager.getRepository(FreeSchedule);

      const existing = await repository
        .createQueryBuilder('schedule')
        .setLock('pessimistic_write')
        .where('schedule.studentId = :studentId', { studentId })
        .andWhere('schedule.date = :date', {
          date,
        })
        .getOne();

      if (existing) {
        if (existing.status !== FreeScheduleStatus.BOOKED) {
          throw new BadRequestException(
            'No puedes modificar una asistencia registrada',
          );
        }

        const subscription =
          await this.subscriptionsService.resolveBookingSubscription(
            manager,
            student,
            date,
            hour,
          );
        if (subscription && existing.subscriptionId !== subscription.id) {
          throw new BadRequestException('Reserva sin mensualidad compatible');
        }
        if (
          subscription &&
          date === getTodayChile() &&
          existing.hour !== hour
        ) {
          throw new BadRequestException(
            'No puedes modificar una reserva del mismo día',
          );
        }
        existing.hour = hour;

        await repository.save(existing);

        return {
          ok: true,
          action: 'update',
        };
      }

      const subscription = await this.subscriptionsService.validateBooking(
        manager,
        student,
        date,
        hour,
      );
      await repository.insert({
        subscriptionId: subscription?.id ?? null,
        studentId,
        date,
        hour,
        status: FreeScheduleStatus.BOOKED,
        attendedAt: null,
      });

      return {
        ok: true,
        action: 'insert',
      };
    });
  }

  // =====================================================
  // REEMPLAZAR SEMANA FREE
  // =====================================================

  async replaceWeek(
    userId: number,
    weekStart: string,
    days: { date: string; hour: string }[],
  ) {
    const student = this.validateStudent(
      await this.studentsService.findByUserId(userId),
    );

    validateDate(weekStart);

    if (!Array.isArray(days)) {
      throw new BadRequestException('days debe ser un arreglo');
    }

    const from = weekStart;
    const to = addDays(from, 6);

    const today = getTodayChile();

    const requested = new Map<string, string>();

    for (const item of days) {
      if (!item) {
        throw new BadRequestException('Registro de agenda inválido');
      }

      validateDate(item.date);
      validateHour(item.hour);

      if (item.date < from || item.date > to) {
        throw new BadRequestException(
          'La fecha no pertenece a la semana seleccionada',
        );
      }

      if (requested.has(item.date)) {
        throw new BadRequestException(
          'No puedes agendar dos horarios el mismo día',
        );
      }

      requested.set(item.date, item.hour);
    }

    return this.repo.manager.transaction(async (manager) => {
      const locked = await this.lockStudent(manager, student.id);
      if (locked.user.id !== userId)
        throw new BadRequestException('Alumno no autorizado');
      const commercial = this.subscriptionsService.usesSubscription(
        locked.plan,
      );

      const repository = manager.getRepository(FreeSchedule);

      const existing = await repository
        .createQueryBuilder('schedule')
        .setLock('pessimistic_write')
        .where('schedule.studentId = :studentId', {
          studentId: student.id,
        })
        .andWhere('schedule.date BETWEEN :from AND :to', { from, to })
        .getMany();

      const existingByDate = new Map(existing.map((item) => [item.date, item]));

      // Proteger registros históricos y asistencias

      for (const item of existing) {
        if (item.date < today || (commercial && item.date === today)) {
          const hour = requested.get(item.date);
          if (hour !== undefined && hour !== item.hour) {
            throw new BadRequestException(
              `No puedes modificar la reserva del ${item.date}`,
            );
          }
          requested.delete(item.date);
          continue;
        }

        if (item.status !== FreeScheduleStatus.BOOKED) {
          const requestedHour = requested.get(item.date);

          if (requestedHour !== undefined && requestedHour !== item.hour) {
            throw new BadRequestException(
              `No puedes modificar la asistencia del ${item.date}`,
            );
          }

          continue;
        }

        // Eliminar únicamente reservas pendientes
        // que ya no fueron seleccionadas

        if (!requested.has(item.date)) {
          await repository.delete({
            id: item.id,
            status: FreeScheduleStatus.BOOKED,
          });
        }
      }

      // Actualizar o crear reservas pendientes

      for (const [date, hour] of requested) {
        this.validateSchedule(locked, date, hour);
        const current = existingByDate.get(date);

        if (current) {
          if (current.status !== FreeScheduleStatus.BOOKED) {
            continue;
          }

          const subscription =
            await this.subscriptionsService.resolveBookingSubscription(
              manager,
              locked,
              date,
              hour,
            );
          if (subscription && current.subscriptionId !== subscription.id) {
            throw new BadRequestException('Reserva sin mensualidad compatible');
          }
          if (current.hour !== hour) {
            await repository.update(
              {
                id: current.id,
                status: FreeScheduleStatus.BOOKED,
              },
              { hour },
            );
          }

          continue;
        }

        const subscription = await this.subscriptionsService.validateBooking(
          manager,
          locked,
          date,
          hour,
        );
        await repository.insert({
          subscriptionId: subscription?.id ?? null,
          studentId: student.id,
          date,
          hour,
          status: FreeScheduleStatus.BOOKED,
          attendedAt: null,
        });
      }

      return {
        ok: true,
        action: days.length === 0 ? 'cleared' : 'replaced',
      };
    });
  }

  // =====================================================
  // AGENDA DIARIA FREE
  // =====================================================

  async getDailyGrouped(date: string) {
    validateDate(date);

    const slots = await this.repo.find({
      where: { date },
      relations: ['student', 'student.plan'],
      order: { hour: 'ASC' },
    });

    const byHour: Record<string, any> = {};

    for (const s of slots) {
      if (!byHour[s.hour]) {
        byHour[s.hour] = {
          hour: s.hour,
          students: [],
        };
      }

      byHour[s.hour].students.push({
        id: s.id,
        studentId: s.student.id,
        firstName: s.student.firstName,
        lastName: s.student.lastName,
        planName: s.student.plan?.name ?? 'PLAN',
        status: s.status,
        free: true,
      });
    }

    return Object.values(byHour);
  }
}
