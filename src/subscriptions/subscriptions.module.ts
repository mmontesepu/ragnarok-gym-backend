import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { StudentSubscription } from './student-subscription.entity';
import { SubscriptionsService } from './subscriptions.service';
import { SubscriptionsController } from './subscriptions.controller';

import { Student } from '../students/student.entity';
import { Plan } from '../plans/plan.entity';
import { Booking } from '../bookings/booking.entity';
import { FreeSchedule } from '../free-schedules/free-schedule.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      StudentSubscription,
      Student,
      Plan,
      Booking,
      FreeSchedule,
    ]),
  ],
  controllers: [SubscriptionsController],
  providers: [SubscriptionsService],
  exports: [SubscriptionsService],
})
export class SubscriptionsModule {}
