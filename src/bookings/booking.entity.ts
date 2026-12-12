import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  Unique,
  JoinColumn,
  Index,
} from 'typeorm';

import { Student } from '../students/student.entity';
import { ScheduleSlot } from '../schedule-slots/schedule-slot.entity';
import { StudentSubscription } from '../subscriptions/student-subscription.entity';

export enum BookingStatus {
  BOOKED = 'BOOKED',
  ATTENDED = 'ATTENDED',
  ABSENT = 'ABSENT',
}

@Entity('bookings')
@Unique('uq_booking_student_slot_date', ['student', 'slot', 'date'])
@Index('idx_booking_subscription', ['subscriptionId'])
export class Booking {
  @PrimaryGeneratedColumn()
  id: number;

  @ManyToOne(() => Student)
  student: Student;

  @ManyToOne(() => ScheduleSlot)
  slot: ScheduleSlot;

  @Column({ type: 'date' })
  date: string;

  @Column({
    type: 'enum',
    enum: BookingStatus,
    default: BookingStatus.BOOKED,
  })
  status: BookingStatus;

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
