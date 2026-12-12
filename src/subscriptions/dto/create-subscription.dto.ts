import { SubscriptionTimeRange } from '../student-subscription.entity';

export class CreateSubscriptionDto {
  studentId: number;

  planId: number;

  startDate: string;

  timeRange?: SubscriptionTimeRange;

  amount?: number;
}
