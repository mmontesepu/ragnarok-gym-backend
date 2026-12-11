import { Entity, PrimaryGeneratedColumn, Column, OneToMany } from 'typeorm';

import { PlanSchedule } from './plan-schedule.entity';

// =====================================================
// TIPO TÉCNICO DEL PLAN
// =====================================================

export enum PlanType {
  PERSONALIZED = 'PERSONALIZED',
  FREE = 'FREE',
  CLASS = 'CLASS',
}

// =====================================================
// TIPO COMERCIAL DEL PLAN
// =====================================================

export enum CommercialPlanType {
  PERSONALIZED = 'PERSONALIZED',
  OPEN_GYM = 'OPEN_GYM',
  GYM_RAT = 'GYM_RAT',
  CLASS = 'CLASS',
}

// =====================================================
// FRECUENCIA DEL PLAN
// =====================================================

export enum PlanFrequencyType {
  WEEKLY = 'WEEKLY',
  MONTHLY = 'MONTHLY',
}

// =====================================================
// FRANJAS HORARIAS
// =====================================================

export interface PlanTimeRange {
  dayOfWeek: string;
  startHour: string;
  endHour: string;
  timeRange?: 'AM' | 'PM';
}

// =====================================================
// ENTIDAD PLAN
// =====================================================

@Entity('plans')
export class Plan {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  name: string;

  // ===================================================
  // COMPATIBILIDAD CON PLANES ACTUALES
  // ===================================================

  @Column()
  classesPerWeek: number;

  // ===================================================
  // NUEVO SALDO MENSUAL
  // ===================================================

  @Column({
    type: 'integer',
    nullable: true,
  })
  classesPerMonth: number | null;

  // ===================================================
  // TIPO TÉCNICO
  // ===================================================

  @Column({
    type: 'enum',
    enum: PlanType,
    enumName: 'plan_type_enum',
    default: PlanType.FREE,
  })
  type: PlanType;

  // ===================================================
  // TIPO COMERCIAL
  // ===================================================

  @Column({
    type: 'varchar',
    length: 30,
    nullable: true,
  })
  commercialType: CommercialPlanType | null;

  // ===================================================
  // FRECUENCIA
  // ===================================================

  @Column({
    type: 'varchar',
    length: 20,
    default: PlanFrequencyType.WEEKLY,
  })
  frequencyType: PlanFrequencyType;

  // ===================================================
  // PRECIO DEL PLAN EN PESOS CHILENOS
  // ===================================================

  @Column({
    type: 'integer',
    nullable: true,
  })
  price: number | null;

  // ===================================================
  // DISPONIBILIDAD COMERCIAL
  // ===================================================

  @Column({
    type: 'boolean',
    default: true,
  })
  active: boolean;

  // ===================================================
  // PROFESOR REQUERIDO
  // ===================================================

  @Column({ default: true })
  requiresTeacher: boolean;

  // ===================================================
  // HORARIOS EXISTENTES - COMPATIBILIDAD
  // ===================================================

  @Column({ nullable: true })
  weekdayStartHour: string;

  @Column({ nullable: true })
  weekdayEndHour: string;

  @Column({ nullable: true })
  saturdayStartHour: string;

  @Column({ nullable: true })
  saturdayEndHour: string;

  // ===================================================
  // NUEVOS RANGOS HORARIOS POR DÍA
  // ===================================================

  @Column({
    type: 'jsonb',
    nullable: true,
  })
  timeRanges: PlanTimeRange[] | null;

  // ===================================================
  // HORARIOS DE CLASES GRUPALES
  // ===================================================

  @OneToMany(() => PlanSchedule, (schedule) => schedule.plan, {
    cascade: true,
    eager: true,
  })
  schedules: PlanSchedule[];
}
