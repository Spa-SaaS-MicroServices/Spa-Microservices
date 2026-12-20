import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as auth from '../../lib/auth';
import { portal } from '../../lib/auth';
import { ApiError } from '../../lib/session';
import {
  catalogApi,
  publicCatalogApi,
  type Branch,
  type Named,
  type Page,
  type Resource,
  type Service,
} from './api';
import { BranchesPage, validateBranch } from './branches';
import { PlanningPage } from './planning';
import { bulkResourceNames, duplicateNames, ResourcesPage } from './resources';
import { routes } from './routes';
import { requirementShortages, ServicesPage, validateService } from './services';
import { ServiceDetail, SpaPage } from './storefront';

const TENANT = '10000000-0000-4000-8000-000000000001';
const A1 = '20000000-0000-4000-8000-000000000001';
const A2 = '20000000-0000-4000-8000-000000000002';
const branch = (id: string, name: string): Branch => ({
  id,
  tenantId: TENANT,
  name,
  address: 'Quận 1',
  lat: null,
  lng: null,
  openingHours: [{ dayOfWeek: 1, open: '09:00', close: '18:00' }],
  holidays: ['2026-12-31'],
  isActive: true,
});
const service: Service = {
  id: '40000000-0000-4000-8000-000000000001',
  tenantId: TENANT,
  categoryId: null,
  name: 'Massage thư giãn',
  description: 'Toàn thân',
  durationMinutes: 60,
  basePrice: 500000,
  commissionRate: 0.05,
  imageUrl: null,
  isActive: true,
};
const page = <T,>(items: T[]): Page<T> => ({ items, page: 1, pageSize: 20, total: items.length });
type User = NonNullable<ReturnType<typeof auth.useAuth>['user']>;
function signIn(role: User['role'], branchId: string | null = null) {
  vi.spyOn(auth, 'useAuth').mockReturnValue({
    user: {
      id: '90000000-0000-4000-8000-000000000002',
      email: 'x@y.vn',
      role,
      tenantId: TENANT,
      branchId,
      customerId: null,
      tokenVersion: 1,
    },
    loading: false,
    error: '',
  } as ReturnType<typeof auth.useAuth>);
}

beforeEach(() => history.replaceState(null, '', '/'));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('catalog routes', () => {
  it('registers admin pages with docs/03 roles on the admin portal', () => {
    if (portal !== 'ADMIN') return;
    expect(routes.map((r) => [r.path, r.roles])).toEqual([
      ['/catalog/branches', ['TENANT_OWNER', 'BRANCH_MANAGER']],
      ['/catalog/services', ['TENANT_OWNER', 'BRANCH_MANAGER', 'RECEPTIONIST']],
      ['/catalog/resources', ['TENANT_OWNER', 'BRANCH_MANAGER']],
      ['/catalog/planning', ['TENANT_OWNER', 'BRANCH_MANAGER']],
    ]);
  });
  it('registers public storefront pages on the customer portal', () => {
    if (portal !== 'CUSTOMER') return;
    expect(routes.map((r) => [r.path, r.public])).toEqual([
      ['/', true],
      ['/spas/:tenantId', true],
      ['/spas/:tenantId/services/:serviceId', true],
    ]);
  });
});

describe('form validation mirrors BR04/BR05', () => {
  it('rejects closing before opening and half coordinates', () => {
    const days = Array.from({ length: 7 }, () => ({ open: false, from: '09:00', to: '18:00' }));
    days[1] = { open: true, from: '18:00', to: '09:00' };
    const result = validateBranch({
      name: 'A',
      address: 'B',
      lat: '10',
      lng: '',
      days,
      holidays: [],
    });
    expect(result.input).toBeUndefined();
    expect(result.errors['day-1']).toBeTruthy();
    expect(result.errors.lat).toBeTruthy();
  });
  it('builds a full BranchInput with sorted windows', () => {
    const days = Array.from({ length: 7 }, (_, i) => ({
      open: i === 2,
      from: '08:00',
      to: '20:00',
    }));
    expect(
      validateBranch({
        name: ' A ',
        address: 'B',
        lat: '',
        lng: '',
        days,
        holidays: ['2026-12-31'],
      }).input,
    ).toEqual({
      name: 'A',
      address: 'B',
      openingHours: [{ dayOfWeek: 2, open: '08:00', close: '20:00' }],
      holidays: ['2026-12-31'],
    });
  });
  it('converts percent commission and rejects non-integer VND', () => {
    const base = {
      name: 'X',
      categoryId: '',
      description: '',
      durationMinutes: '60',
      basePrice: '500000',
      commissionRate: '12.5',
      imageUrl: '',
    };
    expect(validateService(base).input?.commissionRate).toBe(0.125);
    expect(validateService({ ...base, basePrice: '1000.5' }).errors.basePrice).toBeTruthy();
    expect(
      validateService({ ...base, durationMinutes: '601' }).errors.durationMinutes,
    ).toBeTruthy();
    expect(validateService({ ...base, commissionRate: '' }).input?.commissionRate).toBeNull();
    expect(validateService({ ...base, basePrice: '540.000' }).input?.basePrice).toBe(540000);
  });
});

describe('admin screens', () => {
  it('shows weekly hours in calendar order and keeps dates off and visibility separate', async () => {
    if (portal !== 'ADMIN') return;
    signIn('TENANT_OWNER');
    vi.spyOn(catalogApi, 'listBranches').mockResolvedValue(
      page([
        {
          ...branch(A1, 'An Nhiên Q1'),
          openingHours: [
            { dayOfWeek: 0, open: '10:00', close: '17:00' },
            { dayOfWeek: 1, open: '09:00', close: '18:00' },
          ],
        },
        { ...branch(A2, 'An Nhiên Q3'), openingHours: [], isActive: false },
      ]),
    );
    render(<BranchesPage />);

    const active = within(await screen.findByRole('row', { name: /An Nhiên Q1/ }));
    expect(active.getAllByRole('term').map((day) => day.textContent)).toEqual([
      'Thứ hai',
      'Thứ ba',
      'Thứ tư',
      'Thứ năm',
      'Thứ sáu',
      'Thứ bảy',
      'Chủ nhật',
    ]);
    expect(active.getAllByRole('definition').map((hours) => hours.textContent)).toEqual([
      '09:00–18:00',
      ...Array(5).fill('Đóng cửa'),
      '10:00–17:00',
    ]);
    expect(active.getByText('1 ngày')).toBeTruthy();
    expect(active.getByRole('button', { name: 'Sửa' })).toBeTruthy();
    expect(active.getByRole('button', { name: 'Ẩn' })).toBeTruthy();

    const hidden = within(screen.getByRole('row', { name: /An Nhiên Q3/ }));
    expect(hidden.getByText('Chưa cấu hình')).toBeTruthy();
    expect(hidden.getByRole('button', { name: 'Hiện lại' })).toBeTruthy();
  });

  it('BM sees only edit on own branch, no create/hide buttons', async () => {
    if (portal !== 'ADMIN') return;
    signIn('BRANCH_MANAGER', A1);
    vi.spyOn(catalogApi, 'listBranches').mockResolvedValue(page([branch(A1, 'An Nhiên Q1')]));
    render(<BranchesPage />);
    expect(await screen.findByText('An Nhiên Q1')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Sửa/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Thêm chi nhánh/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Ẩn/ })).toBeNull();
  });

  it('keeps the branch form filled and shows the server 409 message', async () => {
    if (portal !== 'ADMIN') return;
    signIn('TENANT_OWNER');
    vi.spyOn(catalogApi, 'listBranches').mockResolvedValue(page([]));
    const create = vi
      .spyOn(catalogApi, 'createBranch')
      .mockRejectedValue(new ApiError(409, 'CONFLICT', 'Tên đã tồn tại trong spa'));
    render(<BranchesPage />);
    expect(await screen.findByText('Chưa có chi nhánh nào.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Thêm chi nhánh/ }));
    fireEvent.change(screen.getByLabelText(/Tên chi nhánh/), { target: { value: 'Quận 7' } });
    fireEvent.change(screen.getByLabelText(/Địa chỉ/), { target: { value: '1 Nguyễn Văn Linh' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu chi nhánh' }));
    expect(await screen.findByText('Tên đã tồn tại trong spa')).toBeTruthy();
    expect((screen.getByLabelText(/Tên chi nhánh/) as HTMLInputElement).value).toBe('Quận 7');
    // Retrying the unchanged form reuses the same Idempotency-Key.
    fireEvent.click(screen.getByRole('button', { name: 'Lưu chi nhánh' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls[0][1]).toBe(create.mock.calls[1][1]);
  });

  it('RC reads services without edit/requirements actions and without loading categories', async () => {
    if (portal !== 'ADMIN') return;
    signIn('RECEPTIONIST', A1);
    vi.spyOn(catalogApi, 'listServices').mockResolvedValue(page([service]));
    const categories = vi.spyOn(catalogApi, 'listCategories');
    render(<ServicesPage />);
    expect(await screen.findByText('Massage thư giãn')).toBeTruthy();
    expect(screen.getByText('500.000 đ')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Sửa/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Định mức/ })).toBeNull();
    expect(categories).not.toHaveBeenCalled();
  });

  it('shows a retryable 503 error on the services list', async () => {
    if (portal !== 'ADMIN') return;
    signIn('TENANT_OWNER');
    vi.spyOn(catalogApi, 'listCategories').mockResolvedValue(page([]));
    const list = vi
      .spyOn(catalogApi, 'listServices')
      .mockRejectedValueOnce(new ApiError(503, 'DEPENDENCY_UNAVAILABLE', 'x'))
      .mockResolvedValueOnce(page([]));
    render(<ServicesPage />);
    expect(await screen.findByText(/tạm thời gián đoạn/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Tải lại/ }));
    expect(await screen.findByText('Chưa có dịch vụ nào.')).toBeTruthy();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('publishing requires confirmation and reports PLANNING_DAY_PUBLISHED', async () => {
    if (portal !== 'ADMIN') return;
    signIn('BRANCH_MANAGER', A1);
    vi.spyOn(catalogApi, 'listBranches').mockResolvedValue(page([branch(A1, 'Quận 1')]));
    vi.spyOn(catalogApi, 'listPublishedDays').mockResolvedValue(page([]));
    const publish = vi
      .spyOn(catalogApi, 'publishDay')
      .mockRejectedValue(new ApiError(409, 'PLANNING_DAY_PUBLISHED', 'x'));
    render(<PlanningPage today="2026-11-20" />);
    expect(await screen.findByText(/Chưa công bố ngày nào/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Công bố ngày' }));
    expect(await screen.findByText(/Xác nhận rằng snapshot/)).toBeTruthy();
    expect(publish).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Công bố ngày' }));
    expect(await screen.findByText(/đã được công bố trước đó/)).toBeTruthy();
    expect(publish).toHaveBeenCalledWith(A1, '2026-11-21', expect.any(String));
  });
});

describe('bulk resource creation', () => {
  const bedType: Named = {
    id: '61000000-0000-4000-8000-000000000001',
    name: 'Giường massage',
    isActive: true,
  };
  const roomType: Named = {
    id: '61000000-0000-4000-8000-000000000002',
    name: 'Phòng trị liệu',
    isActive: true,
  };
  const hiddenType: Named = {
    id: '61000000-0000-4000-8000-000000000003',
    name: 'Bồn đã ẩn',
    isActive: false,
  };
  /** Fake catalog DB: list trả về những gì create đã tạo (giống server thật). */
  let db: Resource[] = [];
  function setup(branches: Branch[] = [branch(A1, 'Quận 1')]) {
    db = [];
    signIn('TENANT_OWNER');
    vi.spyOn(catalogApi, 'listBranches').mockResolvedValue(page(branches));
    vi.spyOn(catalogApi, 'listResourceTypes').mockResolvedValue(
      page([bedType, roomType, hiddenType]),
    );
    vi.spyOn(catalogApi, 'listResources').mockImplementation(async (query) =>
      page(db.filter((r) => !query?.branchId || r.branchId === query.branchId)),
    );
  }
  const created = (name: string): Resource => {
    const resource: Resource = {
      id: crypto.randomUUID(),
      tenantId: TENANT,
      branchId: A1,
      typeId: bedType.id,
      name,
      status: 'AVAILABLE',
      isActive: true,
    };
    db.push(resource);
    return resource;
  };
  async function openForm() {
    render(<ResourcesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Thêm tài nguyên/ }));
  }
  const byId = (id: string) => document.getElementById(id) as HTMLSelectElement;
  const nameInput = () => screen.getByLabelText(/Tên tài nguyên|Tiền tố tên/) as HTMLInputElement;

  it('names resources with prefix and running number; one keeps the typed name', () => {
    expect(bulkResourceNames(' Giường ', 3, 4)).toEqual(['Giường 4', 'Giường 5', 'Giường 6']);
    expect(bulkResourceNames('Phòng VIP', 1)).toEqual(['Phòng VIP']);
  });

  it('creates N resources, each with its own Idempotency-Key', async () => {
    if (portal !== 'ADMIN') return;
    setup();
    const create = vi
      .spyOn(catalogApi, 'createResource')
      .mockImplementation(async (input) => created(input.name));
    render(<ResourcesPage />);
    expect(await screen.findByText('Chưa có tài nguyên ở chi nhánh này.')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /Thêm tài nguyên/ }));
    fireEvent.change(screen.getByLabelText(/Tên tài nguyên/), { target: { value: 'Giường' } });
    fireEvent.change(screen.getByLabelText('Số lượng'), { target: { value: '3' } });
    expect(screen.getByTestId('bulk-preview').textContent).toContain('Giường 1 … Giường 3');
    fireEvent.click(screen.getByRole('button', { name: 'Tạo 3 tài nguyên' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(3));
    expect(create.mock.calls.map(([input]) => input.name)).toEqual([
      'Giường 1',
      'Giường 2',
      'Giường 3',
    ]);
    expect(new Set(create.mock.calls.map(([, key]) => key)).size).toBe(3);
    expect(create.mock.calls.every(([input]) => input.branchId === A1)).toBe(true);
  });

  it('after a failure mid-way, retry reuses the same keys so nothing is duplicated', async () => {
    if (portal !== 'ADMIN') return;
    setup();
    const create = vi
      .spyOn(catalogApi, 'createResource')
      .mockImplementationOnce(async (input) => created(input.name))
      .mockRejectedValueOnce(new ApiError(503, 'DEPENDENCY_UNAVAILABLE', 'Tạm gián đoạn'))
      .mockImplementation(async (input) => created(input.name));
    render(<ResourcesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Thêm tài nguyên/ }));
    fireEvent.change(screen.getByLabelText(/Tên tài nguyên/), { target: { value: 'Giường' } });
    fireEvent.change(screen.getByLabelText('Số lượng'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo 2 tài nguyên' }));
    expect(await screen.findByText(/Đã tạo 1\/2/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tạo 2 tài nguyên' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(4));
    const keys = create.mock.calls.map(([, key]) => key);
    expect(keys[2]).toBe(keys[0]);
    expect(keys[3]).toBe(keys[1]);
  });

  it('suggests the type name, follows type changes until the user types a name', async () => {
    if (portal !== 'ADMIN') return;
    setup();
    await openForm();
    expect(nameInput().value).toBe('Giường massage');
    fireEvent.change(byId('res-type'), { target: { value: roomType.id } });
    expect(nameInput().value).toBe('Phòng trị liệu');
    fireEvent.change(nameInput(), { target: { value: 'Phòng VIP' } });
    fireEvent.change(byId('res-type'), { target: { value: bedType.id } });
    expect(nameInput().value).toBe('Phòng VIP');
    const hidden = screen.getByRole('option', { name: /Bồn đã ẩn/ }) as HTMLOptionElement;
    expect(hidden.disabled).toBe(true);
  });

  it('hidden branches are listed but cannot be chosen; the first active one is preselected', async () => {
    if (portal !== 'ADMIN') return;
    setup([{ ...branch(A1, 'Quận 1'), isActive: false }, branch(A2, 'Quận 3')]);
    await openForm();
    const select = byId('res-branch');
    expect((select as HTMLSelectElement).value).toBe(A2);
    const hidden = within(select).getByRole('option', { name: /Quận 1 \(đã ẩn\)/ });
    expect((hidden as HTMLOptionElement).disabled).toBe(true);
  });

  it('blocks a bulk create that would clash with existing names (case-insensitive), before any POST', async () => {
    if (portal !== 'ADMIN') return;
    setup();
    created('giường 2');
    const create = vi.spyOn(catalogApi, 'createResource');
    await openForm();
    fireEvent.change(nameInput(), { target: { value: 'Giường' } });
    fireEvent.change(screen.getByLabelText('Số lượng'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo 3 tài nguyên' }));
    expect(await screen.findByText(/Đã có ở chi nhánh này: Giường 2/)).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
    // Đổi số bắt đầu để tránh tên đã có thì tạo được.
    create.mockImplementation(async (input) => created(input.name));
    fireEvent.change(screen.getByLabelText('Đánh số từ'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo 3 tài nguyên' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(3));
    expect(create.mock.calls.map(([input]) => input.name)).toEqual([
      'Giường 3',
      'Giường 4',
      'Giường 5',
    ]);
  });

  it('a server 409 (someone created the same name meanwhile) is shown and stops the batch', async () => {
    if (portal !== 'ADMIN') return;
    setup();
    const create = vi
      .spyOn(catalogApi, 'createResource')
      .mockImplementationOnce(async (input) => created(input.name))
      .mockRejectedValueOnce(
        new ApiError(
          409,
          'CONFLICT',
          'Tên tài nguyên đã có ở chi nhánh này (kể cả tài nguyên đã ẩn)',
        ),
      );
    await openForm();
    fireEvent.change(nameInput(), { target: { value: 'Giường' } });
    fireEvent.change(screen.getByLabelText('Số lượng'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo 3 tài nguyên' }));
    expect(await screen.findByText(/đã có ở chi nhánh này/)).toBeTruthy();
    expect(screen.getByText(/Đã tạo 1\/3/)).toBeTruthy();
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('pure helpers: duplicateNames ignores self and case; shortages count only usable resources', () => {
    expect(
      duplicateNames(
        ['Giường 1', 'Giường 2'],
        [
          { id: 'a', name: ' GIƯỜNG 1 ' },
          { id: 'b', name: 'Giường 2' },
        ],
        'b',
      ),
    ).toEqual(['Giường 1']);
    const active = branch(A1, 'Quận 1');
    const hiddenBranch = { ...branch(A2, 'Quận 3'), isActive: false };
    const res = (status: Resource['status'], isActive = true, typeId = roomType.id) => ({
      branchId: A1,
      typeId,
      status,
      isActive,
    });
    const items = [
      { resourceTypeId: roomType.id, quantity: 2 },
      { resourceTypeId: hiddenType.id, quantity: 1 },
    ];
    const shortages = requirementShortages(
      items,
      [active, hiddenBranch],
      [
        res('AVAILABLE'),
        res('MAINTENANCE'),
        res('AVAILABLE', false),
        res('AVAILABLE', true, hiddenType.id),
      ],
      new Set([hiddenType.id]),
    );
    // Chi nhánh ẩn bị bỏ qua; phòng: 1 sẵn sàng/2 (bảo trì và đã ẩn không tính); loại ẩn → 0.
    expect(shortages).toEqual([
      { branchName: 'Quận 1', resourceTypeId: roomType.id, quantity: 2, available: 1 },
      { branchName: 'Quận 1', resourceTypeId: hiddenType.id, quantity: 1, available: 0 },
    ]);
    expect(
      requirementShortages(
        [{ resourceTypeId: roomType.id, quantity: 1 }],
        [active],
        [res('AVAILABLE')],
      ),
    ).toEqual([]);
  });

  it('rejects a quantity above the limit without calling the API', async () => {
    if (portal !== 'ADMIN') return;
    setup();
    const create = vi.spyOn(catalogApi, 'createResource');
    render(<ResourcesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Thêm tài nguyên/ }));
    fireEvent.change(screen.getByLabelText(/Tên tài nguyên/), { target: { value: 'Giường' } });
    fireEvent.change(screen.getByLabelText('Số lượng'), { target: { value: '51' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu tài nguyên' }));
    expect(await screen.findByText('Số lượng từ 1 đến 50.')).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
  });
});

describe('services validation UI', () => {
  const active: Named = {
    id: '41000000-0000-4000-8000-000000000001',
    name: 'Massage',
    isActive: true,
  };
  const hidden: Named = {
    id: '41000000-0000-4000-8000-000000000002',
    name: 'Nhóm cũ',
    isActive: false,
  };
  async function editForm(categoryId: string | null) {
    signIn('TENANT_OWNER');
    vi.spyOn(catalogApi, 'listCategories').mockResolvedValue(page([active, hidden]));
    vi.spyOn(catalogApi, 'listServices').mockResolvedValue(page([{ ...service, categoryId }]));
    render(<ServicesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Sửa/ }));
    const select = document.getElementById('svc-category') as HTMLSelectElement;
    return within(select).getByRole('option', { name: /Nhóm cũ/ }) as HTMLOptionElement;
  }
  it('cannot move a service into a hidden category', async () => {
    if (portal !== 'ADMIN') return;
    expect((await editForm(null)).disabled).toBe(true);
  });
  it('keeps the current hidden category selectable for a service already in it', async () => {
    if (portal !== 'ADMIN') return;
    expect((await editForm(hidden.id)).disabled).toBe(false);
  });
  it('requirements editor warns per branch when resources are not enough, but still saves', async () => {
    if (portal !== 'ADMIN') return;
    signIn('TENANT_OWNER');
    const room = '61000000-0000-4000-8000-000000000002';
    vi.spyOn(catalogApi, 'listCategories').mockResolvedValue(page([]));
    vi.spyOn(catalogApi, 'listServices').mockResolvedValue(page([service]));
    vi.spyOn(catalogApi, 'getRequirements').mockResolvedValue({
      items: [{ resourceTypeId: room, quantity: 2 }],
    });
    vi.spyOn(catalogApi, 'listResourceTypes').mockResolvedValue(
      page([{ id: room, name: 'Phòng trị liệu', isActive: true }]),
    );
    vi.spyOn(catalogApi, 'listBranches').mockResolvedValue(
      page([branch(A1, 'Quận 1'), branch(A2, 'Quận 3')]),
    );
    const resource = (branchId: string, name: string): Resource => ({
      id: crypto.randomUUID(),
      tenantId: TENANT,
      branchId,
      typeId: room,
      name,
      status: 'AVAILABLE',
      isActive: true,
    });
    vi.spyOn(catalogApi, 'listResources').mockResolvedValue(
      page([resource(A1, 'P1'), resource(A1, 'P2'), resource(A2, 'P3')]),
    );
    const save = vi
      .spyOn(catalogApi, 'setRequirements')
      .mockResolvedValue({ items: [{ resourceTypeId: room, quantity: 2 }] });
    render(<ServicesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Định mức/ }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Quận 3: có 1/2 Phòng trị liệu');
    expect(alert.textContent).not.toContain('Quận 1');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu định mức' }));
    await waitFor(() => expect(save).toHaveBeenCalled());
  });
  it('requirements editor still works when the warning data cannot be loaded', async () => {
    if (portal !== 'ADMIN') return;
    signIn('TENANT_OWNER');
    vi.spyOn(catalogApi, 'listCategories').mockResolvedValue(page([]));
    vi.spyOn(catalogApi, 'listServices').mockResolvedValue(page([service]));
    vi.spyOn(catalogApi, 'getRequirements').mockResolvedValue({ items: [] });
    vi.spyOn(catalogApi, 'listResourceTypes').mockResolvedValue(page([]));
    vi.spyOn(catalogApi, 'listBranches').mockRejectedValue(new ApiError(503, 'X', 'x'));
    vi.spyOn(catalogApi, 'listResources').mockRejectedValue(new ApiError(503, 'X', 'x'));
    render(<ServicesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Định mức/ }));
    expect(await screen.findByText('Dịch vụ chưa cần tài nguyên nào.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('storefront', () => {
  it('lists services of the selected branch and links detail with branchId', async () => {
    vi.spyOn(publicCatalogApi, 'branches').mockResolvedValue(
      page([branch(A1, 'Quận 1'), branch(A2, 'Quận 3')]),
    );
    const services = vi
      .spyOn(publicCatalogApi, 'services')
      .mockResolvedValue(page([{ ...service, commissionRate: undefined } as never]));
    render(<SpaPage tenantId={TENANT} />);
    expect(await screen.findByText('Massage thư giãn')).toBeTruthy();
    expect(services).toHaveBeenCalledWith(TENANT, { branchId: A1, q: '', page: 1 });
    expect(screen.getByRole('link', { name: 'Chi tiết' }).getAttribute('href')).toBe(
      `/spas/${TENANT}/services/${service.id}?branchId=${A1}`,
    );
    fireEvent.change(screen.getByLabelText('Chi nhánh'), { target: { value: A2 } });
    await waitFor(() =>
      expect(services).toHaveBeenLastCalledWith(TENANT, { branchId: A2, q: '', page: 1 }),
    );
  });

  it('shows empty state when the spa has no branch, and 404 as not found', async () => {
    vi.spyOn(publicCatalogApi, 'branches').mockResolvedValue(page([]));
    render(<SpaPage tenantId={TENANT} />);
    expect(await screen.findByText('Spa chưa mở chi nhánh nào.')).toBeTruthy();
    cleanup();
    history.replaceState(null, '', `/spas/${TENANT}/services/${service.id}?branchId=${A1}`);
    vi.spyOn(publicCatalogApi, 'branches').mockResolvedValue(page([branch(A1, 'Quận 1')]));
    vi.spyOn(publicCatalogApi, 'service').mockRejectedValue(new ApiError(404, 'NOT_FOUND', 'x'));
    render(<ServiceDetail tenantId={TENANT} serviceId={service.id} />);
    expect(await screen.findByText(/Không tìm thấy dữ liệu/)).toBeTruthy();
  });

  it('service detail without branchId defaults to the first branch and lets the user switch', async () => {
    history.replaceState(null, '', `/spas/${TENANT}/services/${service.id}`);
    vi.spyOn(publicCatalogApi, 'branches').mockResolvedValue(
      page([branch(A1, 'Quận 1'), branch(A2, 'Quận 3')]),
    );
    const detail = vi
      .spyOn(publicCatalogApi, 'service')
      .mockResolvedValue({ ...service, commissionRate: undefined } as never);
    render(<ServiceDetail tenantId={TENANT} serviceId={service.id} />);
    expect(await screen.findByRole('link', { name: /Đặt lịch/ })).toBeTruthy();
    expect(detail).toHaveBeenCalledWith(TENANT, service.id, A1);
    fireEvent.change(screen.getByLabelText('Chi nhánh'), { target: { value: A2 } });
    await waitFor(() => expect(detail).toHaveBeenLastCalledWith(TENANT, service.id, A2));
    expect(location.search).toBe(`?branchId=${A2}`);
  });

  it('service detail links to booking with tenant, branch and service', async () => {
    history.replaceState(null, '', `/spas/${TENANT}/services/${service.id}?branchId=${A1}`);
    vi.spyOn(publicCatalogApi, 'branches').mockResolvedValue(page([branch(A1, 'Quận 1')]));
    vi.spyOn(publicCatalogApi, 'service').mockResolvedValue({
      ...service,
      commissionRate: undefined,
    } as never);
    render(<ServiceDetail tenantId={TENANT} serviceId={service.id} />);
    expect((await screen.findByRole('link', { name: /Đặt lịch/ })).getAttribute('href')).toBe(
      `/booking/new?tenantId=${TENANT}&branchId=${A1}&serviceId=${service.id}`,
    );
  });
});
