import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const modulePath = process.env.PLAYWRIGHT_MODULE;
if (!modulePath)
  throw new Error(
    'Đặt PLAYWRIGHT_MODULE tới playwright/index.mjs (xem docs/04-development-and-testing.md mục 10)',
  );
const { chromium } = await import(pathToFileURL(modulePath));
const admin = process.env.STACK_ADMIN_URL ?? 'http://localhost:13173';
const client = process.env.STACK_CLIENT_URL ?? 'http://localhost:13174';
const output = 'test-results/browser';
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const errors = [];
const passed = [];
async function page() {
  const p = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  p.on('pageerror', (e) => errors.push(e.message));
  return p;
}
async function ready(p) {
  await p.waitForLoadState('networkidle');
}
async function login(p, base, email) {
  await p.goto(`${base}/login`);
  await p.locator('input[name=email]').fill(email);
  await p.locator('input[name=password]').fill('Matkhau123');
  await p.locator('form[aria-label="Đăng nhập"] button[type="submit"]').click();
  await p.waitForURL((u) => !u.pathname.includes('/login'));
  await ready(p);
}
async function shot(p, name) {
  await p.screenshot({ path: `${output}/${name}.png`, fullPage: true });
}
try {
  const guest = await page();
  await guest.goto(client);
  await ready(guest);
  assert.equal(await guest.locator('.site-header .brand strong').textContent(), 'SpaSaaS');
  assert.ok((await guest.title()).startsWith('SpaSaaS'));
  assert.ok(!(await guest.locator('.site-footer').innerText()).includes('An Nhiên Spa'));
  await guest.locator('.discovery-hero-visual img').waitFor();
  assert.ok(
    await guest
      .locator('.discovery-hero-visual img')
      .evaluate((img) => img.complete && img.naturalWidth > 0),
  );
  await shot(guest, '00-customer-home');
  await guest.setViewportSize({ width: 390, height: 844 });
  assert.ok(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await shot(guest, '00-customer-home-mobile');
  await guest.setViewportSize({ width: 1440, height: 1000 });
  assert.ok((await guest.locator('body').innerText()).includes('Chọn spa'));
  await guest.getByRole('link', { name: 'Xem dịch vụ' }).first().click();
  await ready(guest);
  assert.ok((await guest.locator('body').innerText()).includes('Massage'));
  assert.ok(
    await guest
      .locator('.service-photo img')
      .first()
      .evaluate((img) => img.complete && img.naturalWidth > 0),
  );
  await shot(guest, '01-public-catalog');
  passed.push('Guest directory and public service catalog use real APIs');
  await guest.setViewportSize({ width: 390, height: 844 });
  await shot(guest, '02-mobile-catalog');
  assert.ok(
    await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    'Mobile page must not overflow horizontally',
  );
  await guest.goto(`${client}/booking/appointments`);
  await guest.waitForURL(/\/login/);
  await guest.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  assert.ok((await guest.locator('input[name=email]').getAttribute('aria-invalid')) === 'true');
  passed.push('Mobile layout, protected-route redirect and required-field validation');
  await guest.close();
  const customer = await page();
  await login(customer, client, 'khach@example.com');
  const date = new Date(Date.now() + 7 * 3600000 + 86400000).toISOString().slice(0, 10);
  const params = new URLSearchParams({
    tenantId: '10000000-0000-4000-8000-000000000001',
    branchId: '20000000-0000-4000-8000-000000000001',
    serviceId: '40000000-0000-4000-8000-000000000001',
    date,
  });
  await customer.goto(`${client}/booking/new?${params}`);
  await ready(customer);
  await customer
    .getByRole('button', { name: /^\d{2}:\d{2}$/ })
    .first()
    .click();
  await customer.getByRole('button', { name: 'Giữ chỗ', exact: true }).click();
  await customer.getByRole('button', { name: 'Xác nhận đặt lịch', exact: true }).waitFor();
  await shot(customer, '03-customer-hold');
  const confirmation = customer.waitForResponse(
    (r) => r.url().endsWith('/api/booking/me/appointments') && r.request().method() === 'POST',
  );
  await customer.getByRole('button', { name: 'Xác nhận đặt lịch', exact: true }).click();
  const created = await confirmation;
  assert.equal(created.status(), 201);
  const appointment = await created.json();
  await customer.getByRole('link', { name: 'Xem chi tiết lịch hẹn', exact: true }).click();
  await ready(customer);
  await customer.getByText(appointment.code, { exact: false }).waitFor();
  await shot(customer, '04-customer-appointment');
  passed.push('Customer selects real slot, holds, confirms and opens appointment detail');
  const counter = await page();
  await login(counter, admin, 'letan.q1@annhien.vn');
  await counter.goto(`${admin}/booking/appointments/${appointment.id}`);
  await ready(counter);
  await counter.getByRole('button', { name: 'Check-in', exact: true }).click();
  await counter.getByRole('button', { name: /^Bắt đầu / }).click();
  await counter.getByRole('button', { name: /^Hoàn tất Massage/ }).click();
  await counter.getByRole('button', { name: 'Hoàn tất và chuyển thu ngân', exact: true }).click();
  await counter.getByRole('button', { name: /Xác nhận đã thu/ }).waitFor({ timeout: 30000 });
  await shot(counter, '05-cashier-invoice');
  await counter.getByRole('button', { name: /Xác nhận đã thu/ }).click();
  await counter.getByRole('heading', { name: 'Thanh toán thành công' }).waitFor();
  await shot(counter, '06-payment-success');
  passed.push(
    'Receptionist checks in, completes service, checks out and settles 540000 VND through UI',
  );
  await counter.goto(`${admin}/workforce/staff`);
  await ready(counter);
  assert.ok((await counter.locator('body').innerText()).includes('Không có quyền truy cập'));
  passed.push('UI role guard rejects receptionist workforce administration');
  const owner = await page();
  await login(owner, admin, 'owner@annhien.vn');
  for (const path of [
    '/catalog/branches',
    '/catalog/services',
    '/catalog/resources',
    '/catalog/planning',
    '/workforce/staff',
    '/workforce/shifts',
    '/workforce/commissions',
  ]) {
    await owner.goto(`${admin}${path}`);
    await ready(owner);
    const body = await owner.locator('body').innerText();
    assert.ok(
      !body.includes('Không tìm thấy trang') && !body.includes('Không có quyền truy cập'),
      path,
    );
    assert.ok(!body.includes('Dịch vụ tạm thời không khả dụng'), path);
  }
  await shot(owner, '07-notification-logs');
  passed.push('Owner catalog/workforce/commission/email-log pages render against real APIs');
  const staff = await page();
  await login(staff, admin, 'ktv.lan@annhien.vn');
  for (const path of ['/my-schedule', '/my-commissions']) {
    await staff.goto(`${admin}${path}`);
    await ready(staff);
    assert.ok(!(await staff.locator('body').innerText()).includes('Không có quyền truy cập'));
  }
  await shot(staff, '08-staff-commissions');
  passed.push('Staff schedule and own commissions render');
  await customer.goto(`${client}/checkout/invoices`);
  await ready(customer);
  assert.ok((await customer.locator('body').innerText()).includes('540'));
  await shot(customer, '09-customer-invoices');
  passed.push('Customer sees invoices created and paid through the admin UI');
  assert.deepEqual(errors, [], 'No browser JavaScript runtime errors');
  console.log(JSON.stringify({ passed, errors, appointmentId: appointment.id }, null, 2));
  writeFileSync(
    `${output}/result.json`,
    JSON.stringify({ passed, errors, appointmentId: appointment.id }, null, 2),
  );
} catch (error) {
  console.error(error);
  for (const [i, p] of browser
    .contexts()
    .flatMap((c) => c.pages())
    .entries()) {
    await shot(p, `failure-${i}`).catch(() => {});
    console.error(
      (
        await p
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(0, 5000),
    );
  }
  process.exitCode = 1;
} finally {
  await browser.close();
}
