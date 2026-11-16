import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import type { CatalogPlanning, OpeningWindow, ResourceStatus } from '../../../domain/catalog';

// Persistence records only; never returned to application/presentation directly.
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
@Entity('branch')
export class BranchRecord extends MutableTenantRecord {
  @Column({ length: 120 }) name!: string;
  @Column({ length: 255 }) address!: string;
  @Column({ type: 'numeric', nullable: true }) lat!: string | null;
  @Column({ type: 'numeric', nullable: true }) lng!: string | null;
  @Column({ name: 'opening_hours', type: 'jsonb' }) openingHours!: OpeningWindow[];
  @Column({ type: 'jsonb' }) holidays!: string[];
  @Column({ name: 'is_active', type: 'boolean' }) isActive!: boolean;
}
@Entity('service_category')
export class CategoryRecord extends MutableTenantRecord {
  @Column({ length: 120 }) name!: string;
  @Column({ name: 'is_active', type: 'boolean' }) isActive!: boolean;
}
@Entity('service')
export class ServiceRecord extends MutableTenantRecord {
  @Column({ name: 'category_id', type: 'uuid', nullable: true }) categoryId!: string | null;
  @Column({ length: 120 }) name!: string;
  @Column({ type: 'varchar', length: 2000, nullable: true }) description!: string | null;
  @Column({ name: 'image_url', type: 'varchar', length: 255, nullable: true }) imageUrl!:
    string | null;
  @Column({ name: 'duration_minutes', type: 'integer' }) durationMinutes!: number;
  @Column({ name: 'commission_rate', type: 'numeric', precision: 5, scale: 4, nullable: true })
  commissionRate!: string | null;
  @Column({ name: 'is_active', type: 'boolean' }) isActive!: boolean;
}
@Entity('service_price')
export class ServicePriceRecord extends TenantRecord {
  @Column({ name: 'service_id', type: 'uuid' }) serviceId!: string;
  @Column({ type: 'numeric', precision: 12, scale: 2 }) amount!: string;
  @Column({ name: 'effective_from', type: 'timestamptz' }) effectiveFrom!: Date;
  @Column({ name: 'effective_to', type: 'timestamptz', nullable: true }) effectiveTo!: Date | null;
  @Column({ name: 'changed_by', type: 'uuid' }) changedBy!: string;
}
@Entity('resource_type')
export class ResourceTypeRecord extends MutableTenantRecord {
  @Column({ length: 120 }) name!: string;
  @Column({ name: 'is_active', type: 'boolean' }) isActive!: boolean;
}
@Entity('resource')
export class ResourceRecord extends MutableTenantRecord {
  @Column({ name: 'branch_id', type: 'uuid' }) branchId!: string;
  @Column({ name: 'type_id', type: 'uuid' }) typeId!: string;
  @Column({ length: 120 }) name!: string;
  @Column({ type: 'varchar', length: 16 }) status!: ResourceStatus;
  @Column({ name: 'is_active', type: 'boolean' }) isActive!: boolean;
}
@Entity('service_resource_requirement')
export class RequirementRecord extends MutableTenantRecord {
  @Column({ name: 'service_id', type: 'uuid' }) serviceId!: string;
  @Column({ name: 'resource_type_id', type: 'uuid' }) resourceTypeId!: string;
  @Column({ type: 'integer' }) quantity!: number;
}
@Entity('catalog_planning_day')
export class PlanningDayRecord extends TenantRecord {
  @Column({ name: 'branch_id', type: 'uuid' }) branchId!: string;
  @Column({ name: 'local_date', type: 'date' }) localDate!: string;
  @Column({ type: 'integer' }) revision!: number;
  @Column({ type: 'jsonb' }) snapshot!: CatalogPlanning;
  @Column({ name: 'published_at', type: 'timestamptz' }) publishedAt!: Date;
}
@Entity('idempotency_record')
export class IdempotencyRecord extends RecordBase {
  @Column({ name: 'actor_id', type: 'uuid' }) actorId!: string;
  @Column({ length: 160 }) operation!: string;
  @Column({ length: 128 }) key!: string;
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
  @Column({ length: 80 }) action!: string;
  @Column({ name: 'entity_type', length: 80 }) entityType!: string;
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
