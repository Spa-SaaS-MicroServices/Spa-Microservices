import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE));
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const admin = process.env.STACK_ADMIN_URL ?? 'http://localhost:5173';
const client = process.env.STACK_CLIENT_URL ?? 'http://localhost:5174';
const tag = Date.now().toString().slice(-9),
  email = `thanhbinhnkd+spasaas-${tag}@gmail.com`;
const output = 'test-results/browser/platform';
mkdirSync(output, { recursive: true });
const errors = [],
  passed = [];
async function page() {
  const p = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  p.on('pageerror', (e) => errors.push(e.message));
  return p;
}
async function ready(p) {
  await p.waitForLoadState('networkidle');
}
async function shot(p, name) {
  await p.screenshot({ path: `${output}/${name}.png`, fullPage: true });
}
async function login(p, email) {
  await p.goto(`${admin}/login`);
  await p.locator('input[name=email]').fill(email);
  await p.locator('input[name=password]').fill('Matkhau123');
  await p.locator('form[aria-label="Đăng nhập"] button[type=submit]').click();
  await p.waitForURL((u) => !u.pathname.includes('login'));
  await ready(p);
}
async function submit(p, form, button, path, method = 'POST') {
  const wait = p.waitForResponse((r) => r.url().includes(path) && r.request().method() === method);
  await form.getByRole('button', { name: button, exact: true }).click();
  const r = await wait;
  const body = await r.json();
  assert.ok(r.ok(), `${r.status()} ${JSON.stringify(body)}`);
  await ready(p);
  return body;
}
try {
  const guest = await page();
  await guest.goto(`${client}/register-spa`);
  await ready(guest);
  await guest.locator('input[name=planId]').first().waitFor();
  assert.ok((await guest.locator('input[name=planId]').count()) >= 2);
  const values = {
    name: `Spa UI ${tag}`,
    subdomain: `ui-${tag}`,
    legalName: `Doanh nghiệp kiểm thử ${tag}`,
    taxCode: `9${tag}`,
    address: 'Đà Nẵng - hồ sơ kiểm thử',
    representativeName: 'Người đại diện kiểm thử',
    representativeTitle: 'Chủ spa',
    representativePhone: '0901234567',
    email,
    password: 'Matkhau123',
  };
  for (const [name, value] of Object.entries(values))
    await guest.locator(`input[name=${name}]`).fill(value);
  await guest
    .locator('input[name=document]')
    .setInputFiles(
      process.env.PLATFORM_LEGAL_FIXTURE ?? 'apps/web-client/public/images/spa-massage.jpg',
    );
  await guest.locator('input[type=checkbox]').check();
  await shot(guest, '01-application-filled');
  const tenant = await submit(
    guest,
    guest.locator('form'),
    'Gửi đăng ký spa',
    '/identity/tenant-applications',
  );
  assert.equal(tenant.status, 'PENDING');
  await guest.getByRole('heading', { name: 'Hồ sơ đã được tiếp nhận' }).waitFor();
  passed.push('Public UI registers tenant with the provided private legal document');
  const owner = await page();
  await login(owner, email);
  await owner.getByText('Chờ duyệt', { exact: true }).waitFor();
  await shot(owner, '02-pending-owner');
  await owner.goto(`${admin}/catalog/branches`);
  await ready(owner);
  await owner.getByRole('button', { name: 'Thêm chi nhánh', exact: true }).click();
  await owner.getByLabel('Tên chi nhánh', { exact: false }).fill('Chưa được duyệt');
  await owner.locator('#branch-address').fill('Đà Nẵng');
  const blocked = owner.waitForResponse(
    (r) => r.url().endsWith('/catalog/branches') && r.request().method() === 'POST',
  );
  await owner.getByRole('button', { name: 'Lưu chi nhánh', exact: true }).click();
  assert.equal((await blocked).status(), 403);
  passed.push('Pending tenant cannot create a branch');
  const sa = await page();
  await login(sa, 'superadmin@spasaas.vn');
  await sa.getByRole('heading', { name: 'Tổng quan nền tảng' }).waitFor();
  await shot(sa, '03-overview');
  await sa.goto(`${admin}/platform/tenants/${tenant.id}`);
  await ready(sa);
  await sa.getByAltText('Giấy phép pháp lý do chủ spa cung cấp').waitFor();
  assert.ok(
    await sa.locator('.legal-preview img').evaluate((i) => i.complete && i.naturalWidth > 0),
  );
  await shot(sa, '04-legal-review');
  const review = sa
    .locator('form')
    .filter({ has: sa.getByRole('heading', { name: 'Xử lý hồ sơ' }) });
  await review.locator('input[name=verified]').check();
  await review
    .locator('textarea[name=reason]')
    .fill('Đã đối chiếu giấy phép kiểm thử do chủ dự án cung cấp');
  await submit(sa, review, 'Xác nhận xử lý', `/admin/tenants/${tenant.id}/actions`);
  await sa.getByText('Hoạt động', { exact: true }).waitFor();
  passed.push('Super Admin previews private legal image and activates the tenant without payment');
  await owner.goto(`${admin}/platform/workspace`);
  await ready(owner);
  await owner.getByText('Hoạt động', { exact: true }).waitFor();
  await shot(owner, '05-active-owner');
  await owner.goto(`${admin}/catalog/branches`);
  await ready(owner);
  await owner.getByRole('button', { name: 'Thêm chi nhánh', exact: true }).click();
  await owner.getByLabel('Tên chi nhánh', { exact: false }).fill('Chi nhánh UI');
  await owner.locator('#branch-address').fill('Đà Nẵng');
  await submit(owner, owner, 'Lưu chi nhánh', '/catalog/branches');
  await owner.getByRole('button', { name: 'Thêm chi nhánh', exact: true }).click();
  await owner.getByLabel('Tên chi nhánh', { exact: false }).fill('Vượt hạn mức');
  await owner.locator('#branch-address').fill('Đà Nẵng');
  const quota = owner.waitForResponse(
    (r) => r.url().endsWith('/catalog/branches') && r.request().method() === 'POST',
  );
  await owner.getByRole('button', { name: 'Lưu chi nhánh', exact: true }).click();
  assert.equal((await quota).status(), 409);
  passed.push('Catalog creates the first branch and enforces the plan branch quota');
  await shot(owner, '06-branch-quota');
  await owner.goto(`${admin}/platform/staff`);
  await ready(owner);
  const staffForm = owner.locator('form');
  await staffForm.locator('[name=email]').fill(`thanhbinhnkd+staff-${tag}@gmail.com`);
  await staffForm.locator('[name=password]').fill('Matkhau123');
  await staffForm.locator('[name=role]').selectOption('STAFF');
  const staff = await submit(owner, staffForm, 'Tạo tài khoản nhân sự', '/tenant/staff-accounts');
  assert.equal(staff.role, 'STAFF');
  await owner.getByRole('link', { name: 'Quản lý', exact: true }).click();
  await ready(owner);
  const profile = owner
    .locator('form')
    .filter({ has: owner.getByRole('heading', { name: 'Tạo hồ sơ làm việc' }) });
  await profile.locator('[name=fullName]').fill('KTV kiểm thử');
  await profile.locator('[name=phone]').fill('0901234568');
  await submit(owner, profile, 'Tạo hồ sơ làm việc', '/workforce/staff');
  passed.push('Identity staff account links to Workforce profile through real service HTTP');
  await shot(owner, '07-staff-account');
  await sa.reload();
  await ready(sa);
  const suspend = sa
    .locator('form')
    .filter({ has: sa.getByRole('heading', { name: 'Xử lý hồ sơ' }) });
  await suspend.locator('[name=action]').selectOption('suspend');
  await suspend.locator('[name=reason]').fill('Kiểm thử đình chỉ và mở lại');
  await submit(sa, suspend, 'Xác nhận xử lý', `/admin/tenants/${tenant.id}/actions`);
  await sa.getByText('Đình chỉ', { exact: true }).waitFor();
  await suspend.locator('[name=action]').selectOption('resume');
  await submit(sa, suspend, 'Xác nhận xử lý', `/admin/tenants/${tenant.id}/actions`);
  await sa.getByText('Hoạt động', { exact: true }).waitFor();
  const renewal = sa
    .locator('form')
    .filter({ has: sa.getByRole('heading', { name: 'Gia hạn thủ công' }) });
  await renewal
    .locator('[name=reason]')
    .fill('Kiểm thử gia hạn thủ công, không xác nhận thanh toán');
  await submit(sa, renewal, 'Gia hạn gói', `/admin/tenants/${tenant.id}/renewals`);
  passed.push('Admin suspension, resumption and manual renewal work through real microservices');
  await sa.goto(`${admin}/platform/owners`);
  await ready(sa);
  await sa.getByPlaceholder('Email hoặc tên spa').fill(email);
  await ready(sa);
  await sa.getByRole('row').filter({ hasText: email }).getByRole('button').click();
  const manage = sa
    .locator('form')
    .filter({ has: sa.getByRole('heading', { name: email, exact: true }) });
  await manage.locator('[name=action]').selectOption('sessions');
  await manage.locator('[name=reason]').fill('Kiểm thử thu hồi phiên đăng nhập');
  await submit(sa, manage, 'Xác nhận', '/sessions');
  await owner.goto(`${admin}/platform/workspace`);
  await owner.waitForURL(/login/);
  passed.push('Revoking owner sessions invalidates active browser sessions');
  await sa.goto(`${admin}/platform/tenants`);
  await ready(sa);
  await sa.setViewportSize({ width: 390, height: 844 });
  await shot(sa, '09-mobile-admin');
  assert.ok(await sa.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  assert.deepEqual(errors, []);
  writeFileSync(
    `${output}/report.json`,
    JSON.stringify({ passed, tenantId: tenant.id, email, errors }, null, 2),
  );
  console.log(JSON.stringify({ passed, tenantId: tenant.id, email }, null, 2));
} finally {
  await browser.close();
}
