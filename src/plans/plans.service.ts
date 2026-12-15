import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { InjectRepository } from '@nestjs/typeorm';
import { Repository, IsNull } from 'typeorm';

import {
  Plan,
  PlanType,
  CommercialPlanType,
  PlanFrequencyType,
  PlanTimeRange,
} from './plan.entity';

import { PlanSchedule } from './plan-schedule.entity';
import { validateHour } from '../common/utils/date.util';

// =====================================================
// INTERFAZ PARA CREACIÓN DE PLANES
// =====================================================

export interface CreatePlanData {
  name: string;
  type: PlanType;

  classesPerWeek?: number;
  classesPerMonth?: number;

  commercialType?: CommercialPlanType;
  frequencyType?: PlanFrequencyType;

  price?: number;
  active?: boolean;

  weekdayStartHour?: string;
  weekdayEndHour?: string;
  saturdayStartHour?: string;
  saturdayEndHour?: string;

  timeRanges?: PlanTimeRange[];

  schedules?: {
    dayOfWeek: string;
    hour: string;
  }[];
}

@Injectable()
export class PlansService {
  constructor(
    @InjectRepository(Plan)
    private readonly planRepository: Repository<Plan>,
  ) {}

  private readonly allowedDays = [
    'MONDAY',
    'TUESDAY',
    'WEDNESDAY',
    'THURSDAY',
    'FRIDAY',
    'SATURDAY',
  ];

  // =====================================================
  // CREAR PLAN
  // =====================================================

  async create(data: CreatePlanData) {
    // ===================================================
    // VALIDACIONES GENERALES
    // ===================================================

    if (typeof data.name !== 'string' || !data.name.trim()) {
      throw new BadRequestException('El nombre del plan es obligatorio');
    }

    if (!Object.values(PlanType).includes(data.type)) {
      throw new BadRequestException('Tipo de plan inválido');
    }

    const commercialType = data.commercialType ?? null;

    if (
      commercialType !== null &&
      !Object.values(CommercialPlanType).includes(commercialType)
    ) {
      throw new BadRequestException('Tipo comercial de plan inválido');
    }

    const frequencyType =
      data.frequencyType ??
      (commercialType === CommercialPlanType.PERSONALIZED ||
      commercialType === CommercialPlanType.OPEN_GYM
        ? PlanFrequencyType.MONTHLY
        : PlanFrequencyType.WEEKLY);

    if (!Object.values(PlanFrequencyType).includes(frequencyType)) {
      throw new BadRequestException('Tipo de frecuencia inválido');
    }

    const requiresTeacher =
      data.type === PlanType.PERSONALIZED || data.type === PlanType.CLASS;

    const classesPerWeek =
      data.classesPerWeek ??
      (commercialType === CommercialPlanType.GYM_RAT ? 5 : 0);

    const classesPerMonth = data.classesPerMonth ?? null;

    if (data.active !== undefined && typeof data.active !== 'boolean') {
      throw new BadRequestException('El estado activo debe ser booleano');
    }

    const active = data.active ?? true;
    const usesSubscription =
      frequencyType === PlanFrequencyType.MONTHLY ||
      commercialType === CommercialPlanType.GYM_RAT;

    if (
      usesSubscription &&
      active &&
      process.env.SUBSCRIPTIONS_WRITE_ENABLED !== 'true'
    ) {
      throw new ServiceUnavailableException(
        'La activación de planes con mensualidad aún no está habilitada',
      );
    }

    // ===================================================
    // VALIDACIÓN DE FRECUENCIA
    // ===================================================

    if (!Number.isInteger(classesPerWeek) || classesPerWeek < 0) {
      throw new BadRequestException('Cantidad de clases por semana inválida');
    }

    if (frequencyType === PlanFrequencyType.MONTHLY) {
      if (
        classesPerMonth === null ||
        !Number.isInteger(classesPerMonth) ||
        classesPerMonth <= 0
      ) {
        throw new BadRequestException(
          'Debes indicar una cantidad válida de clases mensuales',
        );
      }
    } else {
      if (classesPerMonth !== null) {
        throw new BadRequestException(
          'Un plan semanal no debe tener saldo mensual',
        );
      }

      if (data.type !== PlanType.FREE && classesPerWeek === 0) {
        throw new BadRequestException('Cantidad de clases por semana inválida');
      }
    }

    // ===================================================
    // VALIDACIÓN PERSONALIZADO
    // ===================================================

    if (commercialType === CommercialPlanType.PERSONALIZED) {
      const allowedClasses = [1, 2, 3, 4, 5, 6, 8, 12, 16, 20];

      if (data.type !== PlanType.PERSONALIZED) {
        throw new BadRequestException(
          'Personalizado requiere tipo PERSONALIZED',
        );
      }

      if (frequencyType !== PlanFrequencyType.MONTHLY) {
        throw new BadRequestException(
          'Personalizado debe tener frecuencia mensual',
        );
      }

      if (
        classesPerMonth === null ||
        !allowedClasses.includes(classesPerMonth)
      ) {
        throw new BadRequestException(
          'Cantidad de clases no permitida para Personalizado',
        );
      }
    }

    // ===================================================
    // VALIDACIÓN OPEN GYM
    // ===================================================

    if (commercialType === CommercialPlanType.OPEN_GYM) {
      const allowedClasses = [1, 2, 3, 4, 5, 8, 12, 16, 20];

      if (data.type !== PlanType.FREE) {
        throw new BadRequestException('Open Gym requiere tipo FREE');
      }

      if (frequencyType !== PlanFrequencyType.MONTHLY) {
        throw new BadRequestException('Open Gym debe tener frecuencia mensual');
      }

      if (
        classesPerMonth === null ||
        !allowedClasses.includes(classesPerMonth)
      ) {
        throw new BadRequestException(
          'Cantidad de pases no permitida para Open Gym',
        );
      }
    }

    // ===================================================
    // VALIDACIÓN GYM RAT
    // ===================================================

    if (commercialType === CommercialPlanType.GYM_RAT) {
      if (data.type !== PlanType.FREE) {
        throw new BadRequestException('Gym Rat requiere tipo FREE');
      }

      if (frequencyType !== PlanFrequencyType.WEEKLY) {
        throw new BadRequestException('Gym Rat debe tener frecuencia semanal');
      }

      if (classesPerWeek !== 5) {
        throw new BadRequestException(
          'Gym Rat permite 4 días de semana más sábado',
        );
      }
    }

    // ===================================================
    // VALIDACIÓN CLASS
    // ===================================================

    if (
      commercialType === CommercialPlanType.CLASS &&
      data.type !== PlanType.CLASS
    ) {
      throw new BadRequestException('Las clases grupales requieren tipo CLASS');
    }

    if (
      data.type === PlanType.CLASS &&
      frequencyType !== PlanFrequencyType.WEEKLY
    ) {
      throw new BadRequestException(
        'Las clases grupales mantienen frecuencia semanal',
      );
    }

    // ===================================================
    // VALIDACIÓN NUEVOS RANGOS HORARIOS
    // ===================================================

    const normalizedTimeRanges: PlanTimeRange[] = [];

    if (data.timeRanges !== undefined) {
      if (!Array.isArray(data.timeRanges)) {
        throw new BadRequestException(
          'Los rangos horarios deben ser un listado',
        );
      }

      const seen = new Set<string>();

      for (const range of data.timeRanges) {
        if (typeof range?.dayOfWeek !== 'string') {
          throw new BadRequestException('Día de la semana inválido');
        }

        const day = range.dayOfWeek.toUpperCase();

        if (!this.allowedDays.includes(day)) {
          throw new BadRequestException(`Día inválido: ${day}`);
        }

        if (
          typeof range.startHour !== 'string' ||
          typeof range.endHour !== 'string'
        ) {
          throw new BadRequestException(
            'Debes indicar las horas de inicio y término',
          );
        }

        validateHour(range.startHour);
        validateHour(range.endHour);

        if (range.startHour >= range.endHour) {
          throw new BadRequestException(`Rango horario inválido para ${day}`);
        }

        if (
          range.timeRange !== undefined &&
          range.timeRange !== 'AM' &&
          range.timeRange !== 'PM'
        ) {
          throw new BadRequestException('Franja horaria inválida');
        }

        if (
          commercialType === CommercialPlanType.GYM_RAT &&
          day !== 'SATURDAY' &&
          !range.timeRange
        ) {
          throw new BadRequestException(
            'Gym Rat requiere franja AM o PM entre semana',
          );
        }

        if (
          commercialType !== CommercialPlanType.GYM_RAT &&
          range.timeRange !== undefined
        ) {
          throw new BadRequestException(
            'Las franjas AM y PM son exclusivas de Gym Rat',
          );
        }

        const key = `${day}-${range.timeRange ?? 'GENERAL'}`;

        if (seen.has(key)) {
          throw new BadRequestException(`Rango horario duplicado: ${key}`);
        }

        seen.add(key);

        normalizedTimeRanges.push({
          dayOfWeek: day,
          startHour: range.startHour,
          endHour: range.endHour,
          ...(range.timeRange ? { timeRange: range.timeRange } : {}),
        });
      }
    }

    // ===================================================
    // HORARIOS OBLIGATORIOS PARA NUEVOS PLANES
    // ===================================================

    if (
      commercialType !== null &&
      commercialType !== CommercialPlanType.CLASS &&
      normalizedTimeRanges.length === 0
    ) {
      throw new BadRequestException(
        'Debes configurar los rangos horarios del plan',
      );
    }

    // ===================================================
    // COMPATIBILIDAD CON HORARIOS FREE ANTERIORES
    // ===================================================

    if (data.type === PlanType.FREE && normalizedTimeRanges.length === 0) {
      if (!data.weekdayStartHour || !data.weekdayEndHour) {
        throw new BadRequestException('FREE debe tener rango horario semana');
      }
    }

    if (data.weekdayStartHour || data.weekdayEndHour) {
      if (!data.weekdayStartHour || !data.weekdayEndHour) {
        throw new BadRequestException(
          'Debes configurar ambas horas de la semana',
        );
      }

      validateHour(data.weekdayStartHour);
      validateHour(data.weekdayEndHour);

      if (data.weekdayStartHour >= data.weekdayEndHour) {
        throw new BadRequestException('Rango horario semanal inválido');
      }
    }

    if (data.saturdayStartHour || data.saturdayEndHour) {
      if (!data.saturdayStartHour || !data.saturdayEndHour) {
        throw new BadRequestException(
          'Debes configurar ambas horas del sábado',
        );
      }

      validateHour(data.saturdayStartHour);
      validateHour(data.saturdayEndHour);

      if (data.saturdayStartHour >= data.saturdayEndHour) {
        throw new BadRequestException('Rango horario del sábado inválido');
      }
    }

    // ===================================================
    // HORARIOS DE CLASES GRUPALES
    // ===================================================

    const normalizedSchedules: {
      dayOfWeek: string;
      hour: string;
    }[] = [];

    if (data.type === PlanType.CLASS) {
      if (!Array.isArray(data.schedules) || data.schedules.length === 0) {
        throw new BadRequestException('CLASS debe tener horarios definidos');
      }

      const seen = new Set<string>();

      for (const schedule of data.schedules) {
        if (typeof schedule?.dayOfWeek !== 'string') {
          throw new BadRequestException('Día de la semana inválido');
        }

        const day = schedule.dayOfWeek.toUpperCase();

        if (!this.allowedDays.includes(day)) {
          throw new BadRequestException(`Día inválido: ${day}`);
        }

        validateHour(schedule.hour);

        const key = `${day}-${schedule.hour}`;

        if (seen.has(key)) {
          throw new BadRequestException('Existen horarios duplicados');
        }

        seen.add(key);

        normalizedSchedules.push({
          dayOfWeek: day,
          hour: schedule.hour,
        });
      }
    }

    // ===================================================
    // CREAR PLAN Y HORARIOS EN UNA TRANSACCIÓN
    // ===================================================

    return this.planRepository.manager.transaction(async (manager) => {
      const repository = manager.getRepository(Plan);
      if (usesSubscription && active) {
        await manager.query('SELECT pg_advisory_xact_lock(7419201)');
        const existing = await repository.findOne({ where: {
          commercialType: commercialType ?? IsNull(), frequencyType,
          classesPerMonth: classesPerMonth ?? IsNull(), active: true,
        }});
        if (existing) throw new BadRequestException('Ya existe un plan comercial activo con esta modalidad y saldo');
      }

      const plan = repository.create({
        name: data.name.trim(),
        type: data.type,

        classesPerWeek,
        classesPerMonth,

        commercialType,
        frequencyType,

        price: null,
        active,

        requiresTeacher,

        weekdayStartHour: data.weekdayStartHour,
        weekdayEndHour: data.weekdayEndHour,
        saturdayStartHour: data.saturdayStartHour,
        saturdayEndHour: data.saturdayEndHour,

        timeRanges:
          normalizedTimeRanges.length > 0 ? normalizedTimeRanges : null,
      });

      const savedPlan = await repository.save(plan);

      let scheduleEntities: PlanSchedule[] = [];

      if (data.type === PlanType.CLASS) {
        const scheduleRepository = manager.getRepository(PlanSchedule);

        scheduleEntities = normalizedSchedules.map((s) =>
          scheduleRepository.create({
            dayOfWeek: s.dayOfWeek,
            hour: s.hour,
            plan: savedPlan,
          }),
        );

        await scheduleRepository.save(scheduleEntities);
      }

      // ===============================================
      // RESPONSE SIN REFERENCIAS CIRCULARES
      // ===============================================

      return {
        id: savedPlan.id,
        name: savedPlan.name,
        type: savedPlan.type,

        classesPerWeek: savedPlan.classesPerWeek,
        classesPerMonth: savedPlan.classesPerMonth,

        commercialType: savedPlan.commercialType,
        frequencyType: savedPlan.frequencyType,

        price: savedPlan.price,
        active: savedPlan.active,

        requiresTeacher: savedPlan.requiresTeacher,

        weekdayStartHour: savedPlan.weekdayStartHour,
        weekdayEndHour: savedPlan.weekdayEndHour,
        saturdayStartHour: savedPlan.saturdayStartHour,
        saturdayEndHour: savedPlan.saturdayEndHour,

        timeRanges: savedPlan.timeRanges,

        schedules: scheduleEntities.map((s) => ({
          dayOfWeek: s.dayOfWeek,
          hour: s.hour,
        })),
      };
    });
  }

  // =====================================================
  // LISTAR PLANES
  // =====================================================

  findAll() {
    return this.planRepository.find({
      where: process.env.SUBSCRIPTIONS_WRITE_ENABLED === 'true'
        ? { active: true }
        : { active: true, commercialType: IsNull(), frequencyType: PlanFrequencyType.WEEKLY },
      relations: ['schedules'],
    });
  }

  // =====================================================
  // DETALLE PLAN
  // =====================================================

  findOne(id: number) {
    return this.planRepository.findOne({
      where: { id },
      relations: ['schedules'],
    });
  }

  // =====================================================
  // ELIMINAR PLAN
  // =====================================================

  async findActive(id: number): Promise<Plan> {
    const plan = await this.planRepository.findOne({
      where: { id, active: true },
      relations: ['schedules'],
    });

    if (!plan) {
      throw new BadRequestException('El plan no existe o está inactivo');
    }

    if (
      (plan.frequencyType === PlanFrequencyType.MONTHLY ||
        plan.commercialType === CommercialPlanType.GYM_RAT) &&
      process.env.SUBSCRIPTIONS_WRITE_ENABLED !== 'true'
    ) {
      throw new ServiceUnavailableException(
        'La asignación de planes con mensualidad aún no está habilitada',
      );
    }

    return plan;
  }

  async remove(id: number) {
    const result = await this.planRepository.manager.transaction(async (manager) => {
      const plan = await manager.getRepository(Plan).findOne({ where: { id } });
      if (!plan) throw new NotFoundException('Plan no encontrado');
      if (plan.commercialType !== null && process.env.SUBSCRIPTIONS_WRITE_ENABLED !== 'true') {
        throw new ServiceUnavailableException('Planes comerciales no habilitados');
      }
      const assigned = await manager.query('SELECT 1 FROM students WHERE "planId" = $1 LIMIT 1', [id]);
      if (assigned.length) throw new BadRequestException('El plan tiene alumnos asociados');
      return manager.getRepository(Plan).update(id, { active: false });
    });

    if (!result.affected) {
      throw new NotFoundException('Plan no encontrado');
    }

    return result;
  }
}
