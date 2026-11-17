import type { ReactNode } from 'react';
import { CircleAlert } from 'lucide-react';
import { Alert } from '../../components/ui/alert';
import { portal, useAuth } from '../../lib/auth';
import type { FeatureRoute, Role } from '../../lib/routes';
import { CheckoutHome } from './invoice-lookup';
import { InvoiceSettle } from './invoice-settle';
import { MyInvoices } from './my-invoices';
import { NotificationLogs } from './notification-logs';
import { Transactions } from './transactions';

// payment-service x-roles for invoices/payments/transactions; notification /logs x-roles.
const CASHIER: readonly Role[] = ['BRANCH_MANAGER', 'RECEPTIONIST'];
const EMAIL_LOG: readonly Role[] = ['SUPER_ADMIN', 'TENANT_OWNER', 'BRANCH_MANAGER'];

/** Branch-scoped payment endpoints need the branch of the signed-in BM/RC. */
function WithBranch({ children }: { children: (branchId: string) => ReactNode }) {
  const { user } = useAuth();
  if (!user?.branchId)
    return (
      <Alert variant="destructive">
        <CircleAlert />
        <span>Tài khoản chưa được gắn với chi nhánh nên chưa thể thu ngân.</span>
      </Alert>
    );
  return <>{children(user.branchId)}</>;
}

export const routes: readonly FeatureRoute[] =
  portal === 'ADMIN'
    ? [
        {
          path: '/checkout',
          roles: CASHIER,
          render: () => (
            <WithBranch>{(branchId) => <CheckoutHome branchId={branchId} />}</WithBranch>
          ),
        },
        {
          path: '/checkout/invoices/:invoiceId',
          roles: CASHIER,
          render: ({ invoiceId }) => (
            <WithBranch>
              {(branchId) => (
                <InvoiceSettle key={invoiceId} branchId={branchId} invoiceId={invoiceId} />
              )}
            </WithBranch>
          ),
        },
        {
          path: '/checkout/transactions',
          roles: CASHIER,
          render: () => (
            <WithBranch>{(branchId) => <Transactions branchId={branchId} />}</WithBranch>
          ),
        },
        { path: '/checkout/notifications', roles: EMAIL_LOG, render: () => <NotificationLogs /> },
      ]
    : [{ path: '/checkout/invoices', roles: ['CUSTOMER'], render: () => <MyInvoices /> }];
