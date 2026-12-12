import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  Unique,
  Index,
} from 'typeorm';

import { Student } from '../students/student.entity';
import { StudentSubscription } from '../subscriptions/student-subscription.entity';

export enum FreeScheduleStatus {
  BOOKED = 'BOOKED',
  ATTENDED = 'ATTENDED',
  ABSENT = 'ABSENT',
}

@Entity('free_schedules')
@Unique('uq_free_schedule_student_date', ['studentId', 'date'])
@Index('idx_free_schedule_subscription', ['subscriptionId'])
export class FreeSchedule {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'date' })
  date: string;

  @Column({ type: 'varchar', length: 5 })
  hour: string;

  @Column()
  studentId: number;

  @ManyToOne(() => Student, {
    onDelete: 'CASCADE',
    eager: true,
  })
  @JoinColumn({ name: 'studentId' })
  student: Student;

  // =====================================================
  // ESTADO DE ASISTENCIA
  // =====================================================

  @Column({
    type: 'enum',
    enum: FreeScheduleStatus,
    default: FreeScheduleStatus.BOOKED,
  })
  status: FreeScheduleStatus;

  @Column({
    type: 'timestamptz',
    nullable: true,
  })
  attendedAt: Date | null;

  // =====================================================
  // NUEVO: MENSUALIDAD ASOCIADA
  // =====================================================

  @Column({
    type: 'integer',
    nullable: true,
  })
  subscriptionId: number | null;

  @ManyToOne(() => StudentSubscription, {
    nullable: true,
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'subscriptionId' })
  subscription: StudentSubscription | null;
}
