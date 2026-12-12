import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { InjectRepository } from '@nestjs/typeorm';

import {
  Repository,
  DataSource,
  EntityManager,
  MoreThan,
  LessThanOrEqual,
} from 'typeorm';

import {
  StudentSubscription,
  SubscriptionStatus,
  SubscriptionTimeRange,
} from './student-subscription.entity';

import { Student } from '../students/student.entity';

import {
  Plan,
  PlanType,
  CommercialPlanType,
  PlanFrequencyType,
} from '../plans/plan.entity';

import { Booking, BookingStatus } from '../bookings/booking.entity';

import {
  FreeSchedule,
  FreeScheduleStatus,
} from '../free-schedules/free-schedule.entity';

import { CreateSubscriptionDto } from './dto/create-subscription.dto';
import { RenewSubscriptionDto } from './dto/renew-subscription.dto';

import {
  getTodayChile,
  validateDate,
  validateHour,
  addDays,
} from '../common/utils/date.util';

@Injectable()
export class SubscriptionsService {
  constructor(
    @InjectRepository(StudentSubscription)
    private readonly subscriptionRepo: Repository<StudentSubscription>,

    private readonly dataSource: DataSource,
  ) {}

  // =====================================================
  // PROTECCIÓN TEMPORAL DE ESCRITURA
  // =====================================================

  private ensureWritesEnabled(): void {
    if (process.env.SUBSCRIPTIONS_WRITE_ENABLED !== 'true') {
      throw new ServiceUnavailableException(
        'La contratación de mensualidades aún no está habilitada',
      );
    }
  }

  // =====================================================
  // VALIDAR IDENTIFICADORES
  // =====================================================

  private validateId(id: number): void {
    if (!Number.isInteger(id) || id <= 0) {
      throw new BadRequestException('Identificador inválido');
    }
  }

  // =====================================================
  // CALCULAR VENCIMIENTO: UN MES CALENDARIO
  // =====================================================

  private addOneMonth(date: string): string {
    validateDate(date);

    const parsed = new Date(`${date}T00:00:00Z`);

    const originalDay = parsed.getUTCDate();

    parsed.setUTCDate(1);

    parsed.setUTCMonth(parsed.getUTCMonth() + 1);

    const lastDay = new Date(parsed.getTime());

    lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);

    parsed.setUTCDate(Math.min(originalDay, lastDay.getUTCDate()));

    return parsed.toISOString().slice(0, 10);
  }

  // =====================================================
  // BLOQUEAR ALUMNO DURANTE LA TRANSACCIÓN
  // =====================================================

  private async lockStudent(
    manager: EntityManager,
    studentId: number,
  ): Promise<Student> {
    this.validateId(studentId);

    const repository = manager.getRepository(Student);

    const locked = await repository
      .createQueryBuilder('student')
      .where('student.id = :studentId', { studentId })
      .setLock('pessimistic_write')
      .getOne();

    if (!locked) {
      throw new NotFoundException('Alumno no encontrado');
    }

    const student = await repository.findOne({
      where: { id: studentId },
      relations: ['user', 'plan', 'teacher'],
    });

    if (!student || !student.active || !student.user?.active) {
      throw new BadRequestException('El alumno no se encuentra activo');
    }

    return student;
  }

  // =====================================================
  // VALIDAR PLAN COMERCIAL
  // =====================================================

  private validatePlan(plan: Plan): void {
    if (!plan.active) {
      throw new BadRequestException('El plan se encuentra inactivo');
    }

    if (
      plan.commercialType === CommercialPlanType.PERSONALIZED ||
      plan.commercialType === CommercialPlanType.OPEN_GYM
    ) {
      const expectedType =
        plan.commercialType === CommercialPlanType.PERSONALIZED
          ? PlanType.PERSONALIZED
          : PlanType.FREE;

      if (
        plan.type !== expectedType ||
        plan.frequencyType !== PlanFrequencyType.MONTHLY ||
        !Number.isInteger(plan.classesPerMonth) ||
        Number(plan.classesPerMonth) <= 0
      ) {
        throw new BadRequestException(
          'El plan no tiene una configuración mensual válida',
        );
      }

      return;
    }

    if (plan.commercialType === CommercialPlanType.GYM_RAT) {
      if (
        plan.type !== PlanType.FREE ||
        plan.frequencyType !== PlanFrequencyType.WEEKLY ||
        plan.classesPerWeek !== 5
      ) {
        throw new BadRequestException('Configuración Gym Rat inválida');
      }

      return;
    }

    throw new BadRequestException(
      'El plan no admite mensualidades comerciales',
    );
  }

  // =====================================================
  // VALIDAR FRANJA GYM RAT
  // =====================================================

  private resolveTimeRange(
    plan: Plan,
    timeRange?: SubscriptionTimeRange | null,
  ): SubscriptionTimeRange | null {
    if (plan.commercialType === CommercialPlanType.GYM_RAT) {
      if (
        timeRange !== SubscriptionTimeRange.AM &&
        timeRange !== SubscriptionTimeRange.PM
      ) {
        throw new BadRequestException(
          'Gym Rat requiere seleccionar la franja AM o PM',
        );
      }

      return timeRange;
    }

    if (timeRange !== undefined && timeRange !== null) {
      throw new BadRequestException(
        'Este plan no admite selección de franja AM o PM',
      );
    }

    return null;
  }

  // =====================================================
  // VALIDAR MONTO CONTRATADO
  // =====================================================

  private resolveAmount(plan: Plan, amount?: number): number | null {
    const value = amount === undefined ? plan.price : amount;

    if (value === null || value === undefined) {
      return null;
    }

    if (!Number.isInteger(value) || value < 0 || value > 2147483647) {
      throw new BadRequestException('Monto contratado inválido');
    }

    return value;
  }

  // =====================================================
  // EVITAR MENSUALIDADES SUPERPUESTAS
  // =====================================================

  private async validateOverlap(
    manager: EntityManager,
    studentId: number,
    startDate: string,
    endDate: string,
  ): Promise<void> {
    const existing = await manager
      .getRepository(StudentSubscription)
      .createQueryBuilder('subscription')
      .where('subscription.studentId = :studentId', {
        studentId,
      })
      .andWhere('subscription.status != :cancelled', {
        cancelled: SubscriptionStatus.CANCELLED,
      })
      .andWhere('subscription.startDate < :endDate', {
        endDate,
      })
      .andWhere('subscription.endDate > :startDate', {
        startDate,
      })
      .getOne();

    if (existing) {
      throw new ConflictException(
        'El alumno ya tiene una mensualidad para ese período',
      );
    }
  }

  // =====================================================
  // PROTEGER RESERVAS EXISTENTES SIN MENSUALIDAD
  // =====================================================

  private async validateLegacyBookings(
    manager: EntityManager,
    studentId: number,
    startDate: string,
    endDate: string,
  ): Promise<void> {
    const bookings = await manager
      .getRepository(Booking)
      .createQueryBuilder('booking')
      .where('booking.studentId = :studentId', { studentId })
      .andWhere('booking.subscriptionId IS NULL')
      .andWhere('booking.date >= :startDate', { startDate })
      .andWhere('booking.date < :endDate', { endDate })
      .getCount();

    const freeSchedules = await manager
      .getRepository(FreeSchedule)
      .createQueryBuilder('schedule')
      .where('schedule.studentId = :studentId', { studentId })
      .andWhere('schedule.subscriptionId IS NULL')
      .andWhere('schedule.date >= :startDate', { startDate })
      .andWhere('schedule.date < :endDate', { endDate })
      .getCount();

    if (bookings + freeSchedules > 0) {
      throw new ConflictException(
        'Existen reservas sin mensualidad en el período. ' +
          'Deben regularizarse antes de continuar',
      );
    }
  }

  // =====================================================
  // CREAR MENSUALIDAD INTERNAMENTE
  // =====================================================

  private async createInternal(
    manager: EntityManager,
    student: Student,
    dto: CreateSubscriptionDto,
  ): Promise<StudentSubscription> {
    this.validateId(dto.planId);

    validateDate(dto.startDate);

    if (dto.startDate < getTodayChile()) {
      throw new BadRequestException(
        'No puedes contratar una mensualidad con fecha pasada',
      );
    }

    const plan = await manager.getRepository(Plan).findOne({
      where: { id: dto.planId },
    });

    if (!plan) {
      throw new NotFoundException('Plan no encontrado');
    }

    this.validatePlan(plan);

    // Durante esta etapa no se permiten cambios de plan.
    if (student.plan?.id !== plan.id) {
      throw new BadRequestException(
        'El plan debe coincidir con el asignado al alumno',
      );
    }

    if (plan.requiresTeacher && !student.teacher?.active) {
      throw new BadRequestException(
        'El alumno requiere un profesor activo asignado',
      );
    }

    const startDate = dto.startDate;

    const endDate = this.addOneMonth(startDate);

    const timeRange = this.resolveTimeRange(plan, dto.timeRange);

    const amount = this.resolveAmount(plan, dto.amount);

    await this.validateOverlap(manager, student.id, startDate, endDate);

    await this.validateLegacyBookings(manager, student.id, startDate, endDate);

    const repository = manager.getRepository(StudentSubscription);

    const subscription = repository.create({
      studentId: student.id,

      planId: plan.id,

      startDate,

      endDate,

      contractedClasses:
        plan.frequencyType === PlanFrequencyType.MONTHLY
          ? plan.classesPerMonth
          : null,

      timeRange,

      amount,

      status: SubscriptionStatus.ACTIVE,
    });

    return repository.save(subscription);
  }

  // =====================================================
  // CONTRATAR MENSUALIDAD — ADMIN
  // =====================================================

  async create(dto: CreateSubscriptionDto) {
    this.ensureWritesEnabled();

    if (!dto) {
      throw new BadRequestException('Datos inválidos');
    }

    this.validateId(dto.studentId);

    return this.dataSource.transaction(async (manager) => {
      const student = await this.lockStudent(manager, dto.studentId);

      return this.createInternal(manager, student, dto);
    });
  }

  // =====================================================
  // RENOVAR MENSUALIDAD — ADMIN
  // =====================================================

  async renew(studentId: number, dto: RenewSubscriptionDto) {
    this.ensureWritesEnabled();

    this.validateId(studentId);

    if (!dto) {
      throw new BadRequestException('Datos inválidos');
    }

    return this.dataSource.transaction(async (manager) => {
      const student = await this.lockStudent(manager, studentId);

      const repository = manager.getRepository(StudentSubscription);

      const previous = await repository
        .createQueryBuilder('subscription')
        .where('subscription.studentId = :studentId', {
          studentId,
        })
        .andWhere('subscription.status != :cancelled', {
          cancelled: SubscriptionStatus.CANCELLED,
        })
        .orderBy('subscription.endDate', 'DESC')
        .addOrderBy('subscription.id', 'DESC')
        .getOne();

      if (!previous) {
        throw new BadRequestException(
          'El alumno no tiene una mensualidad para renovar',
        );
      }

      const today = getTodayChile();

      const defaultStart = previous.endDate > today ? previous.endDate : today;

      const startDate = dto.startDate ?? defaultStart;

      validateDate(startDate);

      if (startDate < defaultStart) {
        throw new BadRequestException(
          `La renovación debe comenzar desde ${defaultStart}`,
        );
      }

      return this.createInternal(manager, student, {
        studentId,

        planId: previous.planId,

        startDate,

        timeRange: dto.timeRange ?? previous.timeRange ?? undefined,

        amount: dto.amount,
      });
    });
  }

  // =====================================================
  // OBTENER MENSUALIDAD VIGENTE
  // =====================================================

  async findActive(
    studentId: number,
    date: string = getTodayChile(),
    manager?: EntityManager,
  ): Promise<StudentSubscription | null> {
    this.validateId(studentId);

    validateDate(date);

    const repository = manager
      ? manager.getRepository(StudentSubscription)
      : this.subscriptionRepo;

    return repository.findOne({
      where: {
        studentId,

        status: SubscriptionStatus.ACTIVE,

        startDate: LessThanOrEqual(date),

        endDate: MoreThan(date),
      },

      relations: ['plan'],

      order: {
        startDate: 'DESC',
        id: 'DESC',
      },
    });
  }

  // =====================================================
  // HISTORIAL DE MENSUALIDADES
  // =====================================================

  async findByStudent(studentId: number) {
    this.validateId(studentId);

    const today = getTodayChile();

    const subscriptions = await this.subscriptionRepo.find({
      where: { studentId },

      relations: ['plan'],

      order: {
        startDate: 'DESC',
        id: 'DESC',
      },
    });

    return subscriptions.map((subscription) => ({
      ...subscription,

      effectiveStatus:
        subscription.status === SubscriptionStatus.CANCELLED
          ? SubscriptionStatus.CANCELLED
          : subscription.endDate <= today ||
              subscription.status === SubscriptionStatus.EXPIRED
            ? SubscriptionStatus.EXPIRED
            : subscription.startDate > today
              ? 'SCHEDULED'
              : SubscriptionStatus.ACTIVE,
    }));
  }

  // =====================================================
  // CALCULAR SALDO DE UNA MENSUALIDAD
  // =====================================================

  async getBalance(subscriptionId: number, manager?: EntityManager) {
    this.validateId(subscriptionId);

    const em = manager ?? this.dataSource.manager;

    const subscription = await em.getRepository(StudentSubscription).findOne({
      where: { id: subscriptionId },
      relations: ['plan'],
    });

    if (!subscription) {
      throw new NotFoundException('Mensualidad no encontrada');
    }

    const bookingRepo = em.getRepository(Booking);

    const freeRepo = em.getRepository(FreeSchedule);

    const [booked, attended, absent, freeBooked, freeAttended, freeAbsent] =
      await Promise.all([
        bookingRepo.count({
          where: {
            subscriptionId,
            status: BookingStatus.BOOKED,
          },
        }),

        bookingRepo.count({
          where: {
            subscriptionId,
            status: BookingStatus.ATTENDED,
          },
        }),

        bookingRepo.count({
          where: {
            subscriptionId,
            status: BookingStatus.ABSENT,
          },
        }),

        freeRepo.count({
          where: {
            subscriptionId,
            status: FreeScheduleStatus.BOOKED,
          },
        }),

        freeRepo.count({
          where: {
            subscriptionId,
            status: FreeScheduleStatus.ATTENDED,
          },
        }),

        freeRepo.count({
          where: {
            subscriptionId,
            status: FreeScheduleStatus.ABSENT,
          },
        }),
      ]);

    const reservedClasses = booked + freeBooked;

    const attendedClasses = attended + freeAttended;

    const absentClasses = absent + freeAbsent;

    const consumedClasses = reservedClasses + attendedClasses + absentClasses;

    const contractedClasses = subscription.contractedClasses;

    const remainingClasses =
      contractedClasses === null
        ? null
        : Math.max(0, contractedClasses - consumedClasses);

    const today = getTodayChile();

    const isActive =
      subscription.status === SubscriptionStatus.ACTIVE &&
      subscription.startDate <= today &&
      subscription.endDate > today;

    return {
      subscriptionId: subscription.id,

      studentId: subscription.studentId,

      planId: subscription.planId,

      planName: subscription.plan.name,

      commercialType: subscription.plan.commercialType,

      frequencyType: subscription.plan.frequencyType,

      startDate: subscription.startDate,

      endDate: subscription.endDate,

      status: subscription.status,

      isActive,

      timeRange: subscription.timeRange,

      amount: subscription.amount,

      contractedClasses,

      reservedClasses,

      attendedClasses,

      absentClasses,

      consumedClasses,

      remainingClasses,

      hasMonthlyBalance: contractedClasses !== null,

      overbooked:
        contractedClasses !== null && consumedClasses > contractedClasses,
    };
  }

  // =====================================================
  // OBTENER SALDO VIGENTE POR ALUMNO
  // =====================================================

  async getStudentBalance(studentId: number) {
    this.validateId(studentId);

    const student = await this.dataSource.getRepository(Student).findOne({
      where: { id: studentId },
    });

    if (!student) {
      throw new NotFoundException('Alumno no encontrado');
    }

    const subscription = await this.findActive(studentId);

    if (!subscription) {
      return {
        studentId,
        hasActiveSubscription: false,
        subscription: null,
        balance: null,
      };
    }

    return {
      studentId,

      hasActiveSubscription: true,

      subscription,

      balance: await this.getBalance(subscription.id),
    };
  }

  // =====================================================
  // OBTENER ALUMNO DESDE JWT
  // =====================================================

  private async findStudentByUser(userId: number): Promise<Student> {
    this.validateId(userId);

    const student = await this.dataSource.getRepository(Student).findOne({
      where: {
        user: { id: userId },
      },

      relations: ['user'],
    });

    if (!student || !student.active || !student.user?.active) {
      throw new NotFoundException('Alumno no encontrado o inactivo');
    }

    return student;
  }

  // =====================================================
  // CONSULTAR MI SALDO
  // =====================================================

  async getMyBalance(userId: number) {
    const student = await this.findStudentByUser(userId);

    return this.getStudentBalance(student.id);
  }

  // =====================================================
  // CONSULTAR MI HISTORIAL
  // =====================================================

  async getMyHistory(userId: number) {
    const student = await this.findStudentByUser(userId);

    return this.findByStudent(student.id);
  }

  // =====================================================
  // IDENTIFICAR PLAN CON CONTROL DE MENSUALIDAD
  // =====================================================

  usesSubscription(plan: Plan): boolean {
    if (!plan) {
      return false;
    }

    return (
      plan.frequencyType === PlanFrequencyType.MONTHLY ||
      plan.commercialType === CommercialPlanType.GYM_RAT
    );
  }

  // =====================================================
  // OBTENER DÍA DE LA SEMANA
  // =====================================================

  private getDayOfWeek(date: string): string {
    validateDate(date);

    const days = [
      'SUNDAY',
      'MONDAY',
      'TUESDAY',
      'WEDNESDAY',
      'THURSDAY',
      'FRIDAY',
      'SATURDAY',
    ];

    const parsed = new Date(`${date}T00:00:00Z`);

    return days[parsed.getUTCDay()];
  }

  // =====================================================
  // VALIDAR HORARIO COMERCIAL
  // =====================================================

  validateCommercialSchedule(
    plan: Plan,
    subscription: StudentSubscription,
    date: string,
    hour: string,
  ): void {
    validateDate(date);
    validateHour(hour);

    const dayOfWeek = this.getDayOfWeek(date);

    if (dayOfWeek === 'SUNDAY') {
      throw new BadRequestException(
        'El gimnasio no se encuentra disponible los domingos',
      );
    }

    const ranges = (plan.timeRanges ?? []).filter((range) => {
      if (range.dayOfWeek !== dayOfWeek) {
        return false;
      }

      if (plan.commercialType === CommercialPlanType.GYM_RAT) {
        return (
          range.timeRange === subscription.timeRange ||
          (dayOfWeek === 'SATURDAY' && !range.timeRange)
        );
      }

      return true;
    });

    if (ranges.length === 0) {
      throw new BadRequestException(
        'No existen horarios habilitados para este día',
      );
    }

    const allowed = ranges.some(
      (range) => hour >= range.startHour && hour < range.endHour,
    );

    if (!allowed) {
      throw new BadRequestException(
        'Horario fuera del rango permitido por tu plan',
      );
    }
  }

  // =====================================================
  // OBTENER MENSUALIDAD PARA UNA RESERVA
  // =====================================================

  async resolveBookingSubscription(
    manager: EntityManager,
    student: Student,
    date: string,
    hour: string,
  ): Promise<StudentSubscription | null> {
    validateDate(date);
    validateHour(hour);

    if (!student.active || !student.user?.active) {
      throw new BadRequestException('El alumno se encuentra inactivo');
    }

    if (!student.plan) {
      throw new BadRequestException('El alumno no tiene un plan asignado');
    }

    if (date < getTodayChile()) {
      throw new BadRequestException('No puedes reservar fechas pasadas');
    }

    // Los planes antiguos mantienen su comportamiento.
    if (!this.usesSubscription(student.plan)) {
      return null;
    }

    this.ensureWritesEnabled();

    this.validatePlan(student.plan);

    const subscription = await this.findActive(student.id, date, manager);

    if (!subscription) {
      throw new BadRequestException(
        'No tienes una mensualidad vigente para la fecha seleccionada',
      );
    }

    if (subscription.planId !== student.plan.id) {
      throw new BadRequestException(
        'La mensualidad no corresponde al plan asignado',
      );
    }

    this.validateCommercialSchedule(student.plan, subscription, date, hour);

    return subscription;
  }

  // =====================================================
  // VALIDAR SALDO MENSUAL
  // =====================================================

  async validateMonthlyBalance(
    manager: EntityManager,
    subscriptionId: number,
    requestedClasses: number = 1,
  ): Promise<void> {
    if (!Number.isInteger(requestedClasses) || requestedClasses <= 0) {
      throw new BadRequestException('Cantidad de clases solicitadas inválida');
    }

    const balance = await this.getBalance(subscriptionId, manager);

    if (balance.status !== SubscriptionStatus.ACTIVE) {
      throw new BadRequestException(
        'La mensualidad no se encuentra habilitada',
      );
    }

    if (!balance.hasMonthlyBalance) {
      return;
    }

    const remaining = balance.remainingClasses ?? 0;

    if (remaining < requestedClasses) {
      throw new BadRequestException(
        `Saldo insuficiente. Tienes ${remaining} clases disponibles`,
      );
    }
  }

  // =====================================================
  // OBTENER RANGO SEMANAL LUNES - SÁBADO
  // =====================================================

  private getSubscriptionWeekRange(date: string): {
    from: string;
    to: string;
  } {
    validateDate(date);

    const parsed = new Date(`${date}T00:00:00Z`);

    const day = parsed.getUTCDay();

    const offset = (day + 6) % 7;

    const from = addDays(date, -offset);

    return {
      from,
      to: addDays(from, 5),
    };
  }

  // =====================================================
  // VALIDAR FRECUENCIA SEMANAL GYM RAT
  // =====================================================

  async validateGymRatWeeklyLimit(
    manager: EntityManager,
    studentId: number,
    date: string,
  ): Promise<void> {
    this.validateId(studentId);

    validateDate(date);

    const dayOfWeek = this.getDayOfWeek(date);

    if (dayOfWeek === 'SUNDAY') {
      throw new BadRequestException('Domingo no disponible');
    }

    const { from, to } = this.getSubscriptionWeekRange(date);

    const schedules = await manager
      .getRepository(FreeSchedule)
      .createQueryBuilder('schedule')
      .where('schedule.studentId = :studentId', {
        studentId,
      })
      .andWhere('schedule.date BETWEEN :from AND :to', {
        from,
        to,
      })
      .getMany();

    // Considerar todas las reservas de la semana,
    // incluso si existe una renovación entre semana.

    const weekdayCount = schedules.filter(
      (schedule) => this.getDayOfWeek(schedule.date) !== 'SATURDAY',
    ).length;

    const saturdayCount = schedules.filter(
      (schedule) => this.getDayOfWeek(schedule.date) === 'SATURDAY',
    ).length;

    if (dayOfWeek === 'SATURDAY') {
      if (saturdayCount >= 1) {
        throw new BadRequestException('Ya tienes una reserva para el sábado');
      }

      return;
    }

    if (weekdayCount >= 4) {
      throw new BadRequestException(
        'Gym Rat permite un máximo de 4 entrenamientos de lunes a viernes, más el sábado',
      );
    }
  }

  // =====================================================
  // VALIDACIÓN CENTRAL ANTES DE INSERTAR UNA RESERVA
  // =====================================================

  async validateBooking(
    manager: EntityManager,
    student: Student,
    date: string,
    hour: string,
  ): Promise<StudentSubscription | null> {
    const subscription = await this.resolveBookingSubscription(
      manager,
      student,
      date,
      hour,
    );

    // Compatibilidad con planes anteriores.
    if (!subscription) {
      return null;
    }

    if (student.plan.commercialType === CommercialPlanType.GYM_RAT) {
      await this.validateGymRatWeeklyLimit(manager, student.id, date);
    } else {
      await this.validateMonthlyBalance(manager, subscription.id, 1);
    }

    return subscription;
  }
}
