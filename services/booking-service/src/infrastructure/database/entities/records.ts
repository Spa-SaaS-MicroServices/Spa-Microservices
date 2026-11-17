import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import type {
  AppointmentStatus,
  CancellationCause,
  ChangeKind,
  ItemStatus,
} from '../../../domain/appointment';
import type { OccupancyKind } from '../../../domain/occupancy';

/**
 * Record TypeORM khớp đúng migration 1794933404773-InitialBooking (kiểm bằng integration test).
 * Chỉ dùng trong infrastructure; không truyền record ra domain/application.
 * Cột numeric trả về string từ pg: chuyển sang number ở adapter, tiền là số nguyên VNĐ.
 */
abstract class RecordBase {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}
abstract class TenantRecord extends RecordBase {
  @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
}
abstract class MutableTenantRecord extends TenantRecord {
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
  @VersionColumn() version!: number;
}

@Entity('planning_snapshot')
export class PlanningSnapshotRecord extends TenantRecord {
  @Column({ name: 'branch_id', type: 'uuid' }) branchId!: string;
  @Column({ name: 'local_date', type: 'date' }) localDate!: string;
  @Column({ name: 'catalog_revision', type: 'integer' }) catalogRevision!: number;
  @Column({ name: 'workforce_revision', type: 'integer' }) workforceRevision!: number;
  @Column({ name: 'catalog_data', type: 'jsonb' }) catalogData!: Record<string, unknown>;
  @Column({ name: 'workforce_data', type: 'jsonb' }) workforceData!: Record<string, unknown>;
}

@Entity('slot_hold')
export class SlotHoldRecord extends MutableTenantRecord {
  @Column({ name: 'customer_id', type: 'uuid' }) customerId!: string;
  @Column({ name: 'branch_id', type: 'uuid' }) branchId!: string;
  @Column({ name: 'local_date', type: 'date' }) localDate!: string;
  @Column({ name: 'start_at', type: 'timestamptz' }) startAt!: Date;
  @Column({ name: 'end_at', type: 'timestamptz' }) endAt!: Date;
  @Column({ name: 'expires_at', type: 'timestamptz' }) expiresAt!: Date;
  @Column({ name: 'consumed_at', type: 'timestamptz', nullable: true }) consumedAt!: Date | null;
  @Column({ name: 'planned_items', type: 'jsonb' }) plannedItems!: unknown[];
  @Column({ name: 'catalog_revision', type: 'integer' }) catalogRevision!: number;
  @Column({ name: 'workforce_revision', type: 'integer' }) workforceRevision!: number;
  @Column({ name: 'tax_rate', type: 'numeric', precision: 5, scale: 4 }) taxRate!: string;
}

@Entity('appointment')
export class AppointmentRecord extends MutableTenantRecord {
  @Column({ name: 'branch_id', type: 'uuid' }) branchId!: string;
  @Column({ name: 'customer_id', type: 'uuid' }) customerId!: string;
  @Column({ name: 'customer_name', type: 'varchar', length: 120 }) customerName!: string;
  @Column({ name: 'customer_phone', type: 'varchar', length: 11 }) customerPhone!: string;
  @Column({ name: 'customer_email', type: 'varchar', length: 254, nullable: true })
  customerEmail!: string | null;
  @Column({ type: 'varchar', length: 40 }) code!: string;
  @Column({ name: 'start_at', type: 'timestamptz' }) startAt!: Date;
  @Column({ name: 'end_at', type: 'timestamptz' }) endAt!: Date;
  @Column({ type: 'varchar', length: 20 }) status!: AppointmentStatus;
  @Column({ name: 'booked_by', type: 'uuid', nullable: true }) bookedBy!: string | null;
  @Column({ type: 'text', nullable: true }) note!: string | null;
  @Column({ name: 'tax_rate', type: 'numeric', precision: 5, scale: 4 }) taxRate!: string;
  @Column({ name: 'deposit_mode', type: 'varchar', length: 8 }) depositMode!: 'NONE';
  @Column({ name: 'deposit_amount', type: 'numeric', precision: 12, scale: 2 })
  depositAmount!: string;
  @Column({ name: 'cancellation_cause', type: 'varchar', length: 8, nullable: true })
  cancellationCause!: CancellationCause | null;
  @Column({ name: 'cancel_reason', type: 'text', nullable: true }) cancelReason!: string | null;
  @Column({ name: 'cancelled_by', type: 'uuid', nullable: true }) cancelledBy!: string | null;
}

@Entity('appointment_item')
export class AppointmentItemRecord extends MutableTenantRecord {
  @Column({ name: 'appointment_id', type: 'uuid' }) appointmentId!: string;
  @Column({ name: 'service_id', type: 'uuid' }) serviceId!: string;
  @Column({ name: 'service_name', type: 'varchar', length: 120 }) serviceName!: string;
  @Column({ name: 'staff_id', type: 'uuid' }) staffId!: string;
  @Column({ name: 'staff_name', type: 'varchar', length: 120 }) staffName!: string;
  @Column({ name: 'unit_price', type: 'numeric', precision: 12, scale: 2 }) unitPrice!: string;
  @Column({
    name: 'service_commission_rate',
    type: 'numeric',
    precision: 5,
    scale: 4,
    nullable: true,
  })
  serviceCommissionRate!: string | null;
  @Column({
    name: 'staff_commission_rate',
    type: 'numeric',
    precision: 5,
    scale: 4,
    nullable: true,
  })
  staffCommissionRate!: string | null;
  @Column({ name: 'start_at', type: 'timestamptz' }) startAt!: Date;
  @Column({ name: 'end_at', type: 'timestamptz' }) endAt!: Date;
  @Column({ type: 'varchar', length: 16 }) status!: ItemStatus;
}

@Entity('appointment_item_resource')
export class AppointmentItemResourceRecord extends TenantRecord {
  @Column({ name: 'appointment_item_id', type: 'uuid' }) appointmentItemId!: string;
  @Column({ name: 'resource_id', type: 'uuid' }) resourceId!: string;
}

@Entity('occupancy')
export class OccupancyRecord extends MutableTenantRecord {
  @Column({ type: 'varchar', length: 8 }) kind!: OccupancyKind;
  @Column({ name: 'subject_id', type: 'uuid' }) subjectId!: string;
  @Column({ name: 'branch_id', type: 'uuid' }) branchId!: string;
  @Column({ name: 'start_at', type: 'timestamptz' }) startAt!: Date;
  @Column({ name: 'end_at', type: 'timestamptz' }) endAt!: Date;
  @Column({ name: 'hold_id', type: 'uuid', nullable: true }) holdId!: string | null;
  @Column({ name: 'item_id', type: 'uuid', nullable: true }) itemId!: string | null;
  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true }) expiresAt!: Date | null;
  @Column({ name: 'released_at', type: 'timestamptz', nullable: true }) releasedAt!: Date | null;
}

@Entity('appointment_status_history')
export class AppointmentStatusHistoryRecord extends TenantRecord {
  @Column({ name: 'appointment_id', type: 'uuid' }) appointmentId!: string;
  @Column({ name: 'from_status', type: 'varchar', length: 20, nullable: true })
  fromStatus!: AppointmentStatus | null;
  @Column({ name: 'to_status', type: 'varchar', length: 20 }) toStatus!: AppointmentStatus;
  @Column({ name: 'change_kind', type: 'varchar', length: 24 }) changeKind!: ChangeKind;
  @Column({ name: 'actor_id', type: 'uuid' }) actorId!: string;
  @Column({ type: 'text', nullable: true }) reason!: string | null;
}

@Entity('idempotency_record')
export class IdempotencyRecord extends RecordBase {
  @Column({ name: 'actor_id', type: 'uuid' }) actorId!: string;
  @Column({ type: 'varchar', length: 160 }) operation!: string;
  @Column({ type: 'varchar', length: 128 }) key!: string;
  @Column({ name: 'request_hash', type: 'char', length: 64 }) requestHash!: string;
  @Column({ type: 'varchar', length: 16 }) state!: 'PENDING' | 'DONE';
  @Column({ name: 'response_status', type: 'smallint', nullable: true }) responseStatus!:
    number | null;
  @Column({ name: 'response_body', type: 'jsonb', nullable: true }) responseBody!: unknown;
  @Column({ name: 'expires_at', type: 'timestamptz' }) expiresAt!: Date;
}

@Entity('audit_log')
export class AuditRecord extends RecordBase {
  @Column({ name: 'tenant_id', type: 'uuid', nullable: true }) tenantId!: string | null;
  @Column({ name: 'actor_id', type: 'uuid' }) actorId!: string;
  @Column({ type: 'varchar', length: 80 }) action!: string;
  @Column({ name: 'entity_type', type: 'varchar', length: 80 }) entityType!: string;
  @Column({ name: 'entity_id', type: 'uuid' }) entityId!: string;
  @Column({ name: 'before_data', type: 'jsonb', nullable: true }) beforeData!: Record<
    string,
    unknown
  > | null;
  @Column({ name: 'after_data', type: 'jsonb', nullable: true }) afterData!: Record<
    string,
    unknown
  > | null;
  @Column({ type: 'text', nullable: true }) reason!: string | null;
  @Column({ name: 'request_id', type: 'uuid' }) requestId!: string;
}

@Entity('outbox_event')
export class OutboxEventRecord extends TenantRecord {
  @Column({ name: 'event_id', type: 'uuid' }) eventId!: string;
  @Column({ name: 'event_type', type: 'varchar', length: 100 }) eventType!: string;
  @Column({ name: 'aggregate_id', type: 'uuid' }) aggregateId!: string;
  @Column({ name: 'aggregate_version', type: 'integer' }) aggregateVersion!: number;
  @Column({ name: 'occurred_at', type: 'timestamptz' }) occurredAt!: Date;
  @Column({ name: 'request_id', type: 'uuid' }) requestId!: string;
  @Column({ type: 'jsonb' }) payload!: Record<string, unknown>;
  @Column({ type: 'jsonb' }) destinations!: string[];
  @Column({ name: 'delivered_destinations', type: 'jsonb' }) deliveredDestinations!: string[];
  @Column({ name: 'next_attempt_at', type: 'timestamptz' }) nextAttemptAt!: Date;
  @Column({ type: 'integer' }) attempts!: number;
}
