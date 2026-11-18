import { IsIn } from 'class-validator';

/** Contract PaymentInput: only the method; the amount is always computed by the server. */
export class SettleDto {
  @IsIn(['CASH', 'CARD'])
  method!: 'CASH' | 'CARD';
}
