import { SubscriptionTimeRange } from '../student-subscription.entity';

export class RenewSubscriptionDto {
  startDate?: string;

  timeRange?: SubscriptionTimeRange;

  amount?: number;
}
