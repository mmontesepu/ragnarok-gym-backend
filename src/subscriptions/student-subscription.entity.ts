import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  Check,
} from 'typeorm';

import { Student } from '../students/student.entity';
import { Plan } from '../plans/plan.entity';

export enum SubscriptionStatus {
  ACTIVE = 'ACTIVE',
  EXPIRED = 'EXPIRED',
  CANCELLED = 'CANCELLED',
}

export enum SubscriptionTimeRange {
  AM = 'AM',
  PM = 'PM',
}

@Entity('student_subscriptions')
@Index('idx_subscription_student_dates', ['studentId', 'startDate', 'endDate'])
@Check('chk_subscription_dates', '"endDate" > "startDate"')
@Check(
  'chk_subscription_classes',
  '"contractedClasses" IS NULL OR "contractedClasses" > 0',
)
export class StudentSubscription {
  @PrimaryGeneratedColumn()
  id: number;

  // =====================================================
  // ALUMNO
  // =====================================================

  @Column()
  studentId: number;

  @ManyToOne(() => Student, {
    nullable: false,
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'studentId' })
  student: Student;

  // =====================================================
  // PLAN CONTRATADO
  // =====================================================

  @Column()
  planId: number;

  @ManyToOne(() => Plan, {
    nullable: false,
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'planId' })
  plan: Plan;

  // =====================================================
  // VIGENCIA DE LA MENSUALIDAD
  // =====================================================

  @Column({ type: 'date' })
  startDate: string;

  @Column({ type: 'date' })
  endDate: string;

  // =====================================================
  // CLASES CONTRATADAS
  // NULL PARA PLANES SIN SALDO MENSUAL
  // =====================================================

  @Column({
    type: 'integer',
    nullable: true,
  })
  contractedClasses: number | null;

  // =====================================================
  // FRANJA HORARIA GYM RAT
  // =====================================================

  @Column({
    type: 'enum',
    enum: SubscriptionTimeRange,
    enumName: 'subscription_time_range_enum',
    nullable: true,
  })
  timeRange: SubscriptionTimeRange | null;

  // =====================================================
  // ESTADO DE LA MENSUALIDAD
  // =====================================================

  @Column({
    type: 'enum',
    enum: SubscriptionStatus,
    enumName: 'subscription_status_enum',
    default: SubscriptionStatus.ACTIVE,
  })
  status: SubscriptionStatus;

  // =====================================================
  // MONTO CONTRATADO EN PESOS CHILENOS
  // =====================================================

  @Column({
    type: 'integer',
    nullable: true,
  })
  amount: number | null;

  // =====================================================
  // AUDITORÍA
  // =====================================================

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
