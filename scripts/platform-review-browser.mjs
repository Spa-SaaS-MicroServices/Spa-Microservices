// Real UI acceptance for tenant review and legal re-review. Use a disposable MAIL_MODE=log stack.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE));
const admin = process.env.STACK_ADMIN_URL ?? 'http://localhost:13273';
const client = process.env.STACK_CLIENT_URL ?? 'http://localhost:13274';
const output = 'test-results/browser/review';
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const passed = [],
  errors = [],
  pages = [];
const tag = Date.now().toString().slice(-9);
const email = `review-${tag}@example.com`;
async function page() {
  const p = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => errors.push(e.message));
  pages.push(p);
  return p;
}
async function ready(p) {
  await p.waitForLoadState('networkidle');
}
async function login(p, account) {
  await p.goto(`${admin}/login`);
  await p.locator('[name=email]').fill(account);
  await p.locator('[name=password]').fill('Matkhau123');
  await p.locator('form[aria-label="Đăng nhập"] button[type=submit]').click();
  await p.waitForURL((u) => !u.pathname.includes('/login'));
  await ready(p);
}
async function submit(p, form, button, path, method = 'POST', expected = 200) {
  const response = p.waitForResponse(
    (r) => new URL(r.url()).pathname.endsWith(path) && r.request().method() === method,
  );
  await form.getByRole('button', { name: button, exact: true }).click();
  const r = await response;
  const value = await r.json();
  assert.equal(r.status(), expected, JSON.stringify(value));
  await ready(p);
  return value;
}
function review(p) {
  return p.locator('form').filter({ has: p.getByRole('heading', { name: 'Xử lý hồ sơ' }) });
}
async function legal(p, name) {
  await p.goto(`${admin}/platform/legal`);
  await ready(p);
  await p.locator('[name=legalName]').fill(name);
  await p.locator('[name=document]').setInputFiles('apps/web-client/public/images/spa-massage.jpg');
  return submit(p, p.locator('form'), 'Nộp hồ sơ', '/identity/tenant/me/application', 'PUT');
}
try {
  const sa = await page();
  await login(sa, 'superadmin@spasaas.vn');
  await sa.goto(`${admin}/platform/plans`);
  await ready(sa);
  let planForm = sa.locator('form');
  for (const [name, value] of Object.entries({
    name: `Kiểm thử ${tag}`,
    description: 'Gói kiểm thử hồ sơ',
    price: '120000',
    periodDays: '30',
    maxBranches: '1',
    maxStaff: '2',
    reason: 'Kiểm thử trên dữ liệu cô lập',
  }))
    await planForm.locator(`[name=${name}]`).fill(value);
  const plan = await submit(sa, planForm, 'Lưu gói', '/identity/admin/plans', 'POST', 201);
  passed.push('Super Admin creates a plan through the UI');
  const guest = await page();
  await guest.goto(`${client}/register-spa`);
  await ready(guest);
  await guest.locator(`input[name=planId][value="${plan.id}"]`).check();
  const values = {
    name: `Spa duyệt ${tag}`,
    subdomain: `review-${tag}`,
    legalName: 'Doanh nghiệp kiểm thử',
    taxCode: `7${tag}`,
    address: 'Địa chỉ kiểm thử',
    representativeName: 'Đại diện kiểm thử',
    representativeTitle: 'Chủ spa',
    representativePhone: '0901234567',
    email,
    password: 'Matkhau123',
  };
  for (const [name, value] of Object.entries(values))
    await guest.locator(`[name=${name}]`).fill(value);
  await guest
    .locator('[name=document]')
    .setInputFiles('apps/web-client/public/images/spa-massage.jpg');
  await guest.locator('input[type=checkbox]').check();
  const tenant = await submit(
    guest,
    guest.locator('form'),
    'Gửi đăng ký spa',
    '/identity/tenant-applications',
    'POST',
    201,
  );
  assert.equal(tenant.status, 'PENDING');
  assert.equal(tenant.subscription, null);
  assert.equal(
    await guest.getByRole('link', { name: 'Đăng nhập cổng quản trị' }).getAttribute('href'),
    `${admin}/login`,
  );
  passed.push('Registration stays PENDING and links to the matching admin stack');
  await sa.goto(`${admin}/platform/tenants?status=PENDING`);
  await ready(sa);
  const row = sa.getByRole('row').filter({ hasText: values.name });
  await row.getByRole('link', { name: 'Duyệt hồ sơ', exact: true }).click();
  await ready(sa);
  assert.ok((await sa.locator('body').innerText()).includes(plan.name));
  await sa.screenshot({ path: `${output}/01-pending-review.png`, fullPage: true });
  let r = review(sa);
  await r.locator('[name=reason]').fill('Chưa xác nhận đã đối chiếu');
  await submit(
    sa,
    r,
    'Xác nhận xử lý',
    `/identity/admin/tenants/${tenant.id}/actions`,
    'POST',
    400,
  );
  passed.push('Approval is discoverable from Owners and requires explicit legal verification');
  await r.locator('[name=action]').selectOption('reject');
  await r.locator('[name=reason]').fill('Yêu cầu bổ sung thông tin pháp lý');
  const rejected = await submit(
    sa,
    r,
    'Xác nhận xử lý',
    `/identity/admin/tenants/${tenant.id}/actions`,
  );
  assert.equal(rejected.status, 'REJECTED');
  assert.equal(rejected.subscription, null);
  const owner = await page();
  await login(owner, email);
  const resubmitted = await legal(owner, 'Doanh nghiệp đã bổ sung');
  assert.equal(resubmitted.status, 'PENDING');
  await sa.reload();
  await ready(sa);
  r = review(sa);
  await r.locator('[name=verified]').check();
  await r.locator('[name=reason]').fill('Đã đối chiếu hồ sơ bổ sung');
  const active = await submit(
    sa,
    r,
    'Xác nhận xử lý',
    `/identity/admin/tenants/${tenant.id}/actions`,
  );
  assert.equal(active.status, 'ACTIVE');
  assert.equal(active.subscription.planId, plan.id);
  passed.push('Rejected tenant resubmits; approval activates exactly the selected plan');
  await sa.goto(`${admin}/platform/plans`);
  await ready(sa);
  await sa
    .locator('article')
    .filter({ has: sa.getByRole('heading', { name: plan.name, exact: true }) })
    .getByRole('button', { name: 'Chỉnh sửa gói' })
    .click();
  planForm = sa.locator('form');
  await planForm.locator('[name=isActive]').uncheck();
  await planForm.locator('[name=reason]').fill('Ngừng nhận mới, giữ nguyên kỳ đã cấp');
  await submit(sa, planForm, 'Lưu gói', `/identity/admin/plans/${plan.id}`, 'PUT');
  const changed = await legal(owner, 'Doanh nghiệp cập nhật khi gói đã ngừng');
  assert.equal(changed.status, 'ACTIVE');
  assert.equal(changed.subscription.id, active.subscription.id);
  await sa.goto(`${admin}/platform/tenants/${tenant.id}`);
  await ready(sa);
  r = review(sa);
  await r.locator('[name=verified]').check();
  await r.locator('[name=reason]').fill('Đã đối chiếu thay đổi pháp lý');
  const approved = await submit(
    sa,
    r,
    'Xác nhận xử lý',
    `/identity/admin/tenants/${tenant.id}/actions`,
  );
  assert.equal(approved.subscription.id, active.subscription.id);
  assert.equal(approved.subscription.endAt, active.subscription.endAt);
  assert.equal(approved.status, 'ACTIVE');
  passed.push('Retiring a plan preserves legal resubmission/review and never grants another term');
  const again = await legal(owner, 'Doanh nghiệp đề nghị sửa lần nữa');
  assert.equal(again.status, 'ACTIVE');
  await sa.reload();
  await ready(sa);
  r = review(sa);
  await r.locator('[name=action]').selectOption('reject');
  await r.locator('[name=reason]').fill('Từ chối nội dung bổ sung');
  const kept = await submit(
    sa,
    r,
    'Xác nhận xử lý',
    `/identity/admin/tenants/${tenant.id}/actions`,
  );
  assert.equal(kept.status, 'ACTIVE');
  assert.equal(kept.subscription.id, active.subscription.id);
  assert.equal(kept.subscription.endAt, active.subscription.endAt);
  passed.push('Rejecting an active tenant legal revision preserves the existing subscription');
  await sa.setViewportSize({ width: 390, height: 844 });
  await sa.goto(`${admin}/platform/tenants`);
  await ready(sa);
  assert.ok(await sa.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await sa.screenshot({ path: `${output}/02-review-mobile.png`, fullPage: true });
  assert.deepEqual(errors, []);
} catch (e) {
  errors.push(e.stack);
  process.exitCode = 1;
  for (let i = 0; i < pages.length; i++)
    await pages[i]
      .screenshot({ path: `${output}/failure-${i}.png`, fullPage: true })
      .catch(() => {});
} finally {
  const result = { passed, errors };
  writeFileSync(`${output}/result.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  await browser.close();
}
