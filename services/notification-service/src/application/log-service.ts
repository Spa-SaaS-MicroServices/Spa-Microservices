import { fail } from '../domain/errors';
import type {
  AccessPort,
  Actor,
  LogScope,
  NotificationStore,
  NotificationView,
  Page,
} from './ports';

/** FR-NOTI-05 / RBAC "Notification logs": SA platform audit, TO tenant, BM own branch. */
export class LogService {
  constructor(
    private readonly store: NotificationStore,
    private readonly access: AccessPort,
  ) {}

  authenticate(authorization: string | undefined, requestId: string): Promise<Actor> {
    return this.access.authenticate(authorization, requestId);
  }

  async logs(
    actor: Actor,
    filter: { branchId?: string; appointmentId?: string },
    page: { page: number; pageSize: number },
  ): Promise<Page<NotificationView>> {
    return this.store.logs(scopeOf(actor, filter.branchId), filter, page);
  }
}

function scopeOf(actor: Actor, branchId: string | undefined): LogScope {
  if (actor.role === 'SUPER_ADMIN') return { role: 'SUPER_ADMIN', tenantId: null, branchId: null };
  if (actor.role === 'TENANT_OWNER' && actor.tenantId)
    return { role: 'TENANT_OWNER', tenantId: actor.tenantId, branchId: null };
  if (actor.role === 'BRANCH_MANAGER' && actor.tenantId && actor.branchId) {
    if (branchId !== undefined && branchId !== actor.branchId)
      fail(403, 'FORBIDDEN', 'Bạn chỉ xem được nhật ký của chi nhánh mình');
    return { role: 'BRANCH_MANAGER', tenantId: actor.tenantId, branchId: actor.branchId };
  }
  return fail(403, 'FORBIDDEN', 'Bạn không có quyền xem nhật ký thông báo');
}
