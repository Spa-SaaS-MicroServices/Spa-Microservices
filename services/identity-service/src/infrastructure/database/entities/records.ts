import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import type { Role, Tenant } from '../../../domain/identity';

abstract class RecordBase {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}
abstract class MutableRecord extends RecordBase {
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
  @VersionColumn() version!: number;
}
@Entity('tenant')
export class TenantRecord extends MutableRecord {
  @Column({ length: 120 }) name!: string;
  @Column({ length: 63 }) subdomain!: string;
  @Column({ type: 'varchar', length: 20 }) status!: Tenant['status'];
  @Column({ name: 'tax_rate', type: 'numeric', precision: 5, scale: 4 }) taxRate!: string;
  @Column({ name: 'cancel_window_hours', type: 'integer' }) cancelWindowHours!: number;
}
@Entity('users')
export class UserRecord extends MutableRecord {
  @Column({ length: 254 }) email!: string;
  @Column({ name: 'password_hash', type: 'text', select: false }) passwordHash!: string;
  @Column({ type: 'varchar', length: 24 }) role!: Role;
  @Column({ name: 'tenant_id', type: 'uuid', nullable: true }) tenantId!: string | null;
  @Column({ name: 'branch_id', type: 'uuid', nullable: true }) branchId!: string | null;
  @Column({ name: 'is_active', type: 'boolean' }) isActive!: boolean;
  @Column({ name: 'token_version', type: 'integer' }) tokenVersion!: number;
}
@Entity('customer_profile')
export class ProfileRecord extends MutableRecord {
  @Column({ name: 'user_id', type: 'uuid', nullable: true }) userId!: string | null;
  @Column({ name: 'full_name', length: 120 }) fullName!: string;
  @Column({ length: 11 }) phone!: string;
  @Column({ name: 'health_notes', type: 'text', nullable: true }) healthNotes!: string | null;
}
@Entity('refresh_token')
export class RefreshRecord extends RecordBase {
  @Column({ name: 'user_id', type: 'uuid' }) userId!: string;
  @Column({ name: 'token_hash', type: 'char', length: 64 }) tokenHash!: string;
  @Column({ name: 'family_id', type: 'uuid' }) familyId!: string;
  @Column({ name: 'expires_at', type: 'timestamptz' }) expiresAt!: Date;
  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true }) revokedAt!: Date | null;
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
  @Column({ name: 'after_data', type: 'jsonb', nullable: true }) afterData!: {
    branchId: string | null;
  } | null;
  @Column({ type: 'text', nullable: true }) reason!: string | null;
  @Column({ name: 'request_id', type: 'uuid' }) requestId!: string;
}
